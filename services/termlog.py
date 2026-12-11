"""Terminal session recording for the administrator: who ran which command, on which server, and what it printed.

Every terminal session gets one TerminalLog row. Every line the person submits with Enter gets one entry; the text
the screen showed until the next Enter is that entry's output. Output is only stored when the administrator turns
"record_output" on (Settings > Terminal Recordings). Passwords are never stored: a prompt that asks for one
makes the entry "[hidden input]" (see recorder.py), and a hidden password is not echoed, so it is not in the output.
What a command prints is stored as it appeared, so a command that prints a secret leaves that secret in the record.
"""
import logging
import re
import threading
import time
from datetime import datetime, timedelta, timezone

from models import db
from services.audit import _DT
from services.recorder import redact

logger = logging.getLogger('shellman.termlog')

MAX_RAW_PER_COMMAND = 200_000      # raw characters kept per command before cleaning
MAX_OUT_PER_COMMAND = 40_000       # cleaned characters stored per command
MAX_RAW_PER_SESSION = 3_000_000    # after this a session keeps recording commands but stops storing output
MAX_ENTRIES = 3000
FLUSH_EVERY = 2.0

_ANSI = re.compile(r'\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[()][0-9A-Za-z]|[=>78MDEHc])')
_CTRL = re.compile(r'[\x00-\x08\x0b-\x1f\x7f]')
_ALT = re.compile(r'\x1b\[\?(?:1049|1047|47)([hl])')
_PROMPT_END = re.compile(r'[$#%>]\s*$')


def now():
    return _DT.to_db(datetime.now(timezone.utc))


def clean(raw):
    """Screen text without colour codes: carriage-return overwrites and backspaces are applied."""
    text = _ANSI.sub('', raw).replace('\r\n', '\n')
    out = []
    for line in text.split('\n'):
        if '\r' in line:
            line = line.rstrip('\r').rsplit('\r', 1)[-1]
        if '\b' in line:
            buf = []
            for ch in line:
                if ch == '\b':
                    if buf:
                        buf.pop()
                else:
                    buf.append(ch)
            line = ''.join(buf)
        out.append(_CTRL.sub('', line))
    return '\n'.join(out)


def _alt_split(chunk, state):
    """Cut out what a full-screen program (vim, top...) draws. Returns (state, visible text, touched a full-screen program)."""
    visible, pos, touched = [], 0, state
    for m in _ALT.finditer(chunk):
        if not state:
            visible.append(chunk[pos:m.start()])
        state, touched, pos = (m.group(1) == 'h'), True, m.end()
    if not state:
        visible.append(chunk[pos:])
    return state, ''.join(visible), touched


_MARKS = re.compile(r'( \[Tab\])?( \[history recall\])?$')


class SessionLog:
    def __init__(self, session_id, user_id, username, server, ip, with_output):
        self.with_output = bool(with_output)
        self.lock = threading.Lock()
        self.cur = None            # the entry that is collecting output: dict(id, raw, rawlen, fullscreen, cut, dirty)
        self.pre_raw = ''          # output before the first Enter (the first prompt)
        self.entries = 0
        self.raw_total = 0
        self.out_bytes = 0
        self.truncated = False
        self.alt = False
        self.closed = False
        self.log_id = None
        try:
            stamp = now()
            cur = db.isolated(
                'INSERT INTO terminal_logs (session_id, user_id, username, server_id, server_name, ip, started_at, last_at, commands, out_bytes, with_output, truncated) '
                'VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 0)',
                (session_id, user_id, (username or '')[:80], getattr(server, 'id', None), (getattr(server, 'name', '') or '')[:120],
                 (ip or '')[:64], stamp, stamp, 1 if self.with_output else 0))
            self.log_id = cur.lastrowid
        except Exception as e:
            logger.warning('terminal recording could not start: %s', e)
            return
        _track(self)

    # -- the person pressed Enter on a line (text is already cleaned of secrets by LineRecorder)
    def on_line(self, text):
        if self.log_id is None or self.closed:
            return
        with self.lock:
            echo = self._finish(closing=False)
            if echo is None:
                echo = clean(self.pre_raw).split('\n')[-1]
            self.pre_raw = ''
            if self.entries >= MAX_ENTRIES:
                self.cur = None
                return
            hidden = text.startswith('[hidden input]')
            echo = '' if hidden else redact(echo)[:600]
            try:
                c = db.isolated(
                    'INSERT INTO terminal_log_entries (log_id, seq, ts, command, echo, output, fullscreen, cut) VALUES (?, ?, ?, ?, ?, \'\', 0, 0)',
                    (self.log_id, self.entries + 1, now(), text[:2000], echo))
                self.entries += 1
                self.cur = {'id': c.lastrowid, 'raw': [], 'rawlen': 0, 'fullscreen': False, 'cut': False, 'dirty': False, 'store': self.with_output,
                            'cmd': _MARKS.sub('', text).strip(), 'echo': echo}
                db.isolated('UPDATE terminal_logs SET commands = ?, last_at = ? WHERE id = ?', (self.entries, now(), self.log_id))
            except Exception as e:
                logger.debug('terminal entry write failed: %s', e)
                self.cur = None

    # -- the screen printed text
    def output(self, text):
        if self.log_id is None or self.closed or not text:
            return
        with self.lock:
            if self.cur is None:
                self.pre_raw = (self.pre_raw + text)[-1500:]
                return
            if not self.cur['store']:
                # keep only the last screen line: it is the next entry's "echo"
                self.cur['raw'] = [(''.join(self.cur['raw']) + text)[-1500:]]
                return
            self.alt, visible, touched = _alt_split(text, self.alt)
            if touched:
                self.cur['fullscreen'] = True
                self.cur['dirty'] = True
            if not visible:
                return
            self.raw_total += len(visible)
            if self.raw_total > MAX_RAW_PER_SESSION:
                self.truncated = True
                self.with_output = False
                self.cur['cut'] = True
                self.cur['dirty'] = True
                return
            if self.cur['rawlen'] >= MAX_RAW_PER_COMMAND:
                self.cur['cut'] = True
                self.cur['dirty'] = True
                return
            self.cur['raw'].append(visible)
            self.cur['rawlen'] += len(visible)
            self.cur['dirty'] = True

    def _body(self, closing):
        """(output text, last unfinished screen line) of the current entry."""
        text = clean(''.join(self.cur['raw']))
        if text.startswith('\n'):
            text = text[1:]                      # the Enter the person pressed is echoed first
        lines = text.split('\n')
        tail = lines[-1]
        body = '\n'.join(lines[:-1])
        if closing and tail and not _PROMPT_END.search(tail):
            body = (body + '\n' + tail) if body else tail
            tail = ''
        return body, tail

    def _write(self, closing, final):
        c = self.cur
        body, tail = self._body(closing)
        if not c['store']:
            body = ''
        cut = c['cut'] or len(body) > MAX_OUT_PER_COMMAND
        body = body[:MAX_OUT_PER_COMMAND]
        # text pasted together with its Enter is echoed after it: that first line is the typed command, not output
        first = body.split('\n', 1)[0]
        if c['store'] and c['cmd'] and first.strip() and redact(first).rstrip().endswith(c['cmd']):
            body = body.split('\n', 1)[1] if '\n' in body else ''
            if not c.get('fixed'):
                c['fixed'] = True
                c['echo'] = redact((c['echo'] or '') + first)[:600]
                try:
                    db.isolated('UPDATE terminal_log_entries SET echo = ? WHERE id = ?', (c['echo'], c['id']))
                except Exception:
                    pass
        try:
            db.isolated('UPDATE terminal_log_entries SET output = ?, fullscreen = ?, cut = ? WHERE id = ?',
                        (body, 1 if c['fullscreen'] else 0, 1 if cut else 0, c['id']))
            self.out_bytes = max(self.out_bytes, self.raw_total)
            db.isolated('UPDATE terminal_logs SET out_bytes = ?, last_at = ?, truncated = ? WHERE id = ?',
                        (self.out_bytes, now(), 1 if self.truncated else 0, self.log_id))
        except Exception as e:
            logger.debug('terminal output write failed: %s', e)
        c['dirty'] = False
        return tail

    def _finish(self, closing):
        """Write the current entry for the last time. Returns its unfinished last line, which is the next entry's echo."""
        if self.cur is None:
            return None
        tail = self._write(closing, True)
        self.cur = None
        return tail

    def flush(self):
        with self.lock:
            if self.cur is not None and self.cur['dirty'] and not self.closed:
                self._write(False, False)

    def close(self):
        if self.closed or self.log_id is None:
            return
        with self.lock:
            self.closed = True
            self._finish(closing=True)
            try:
                db.isolated('UPDATE terminal_logs SET ended_at = ?, last_at = ?, commands = ?, truncated = ? WHERE id = ?',
                            (now(), now(), self.entries, 1 if self.truncated else 0, self.log_id))
            except Exception as e:
                logger.debug('terminal log close failed: %s', e)
        _untrack(self)


# -- one background thread writes output of commands that are still running (a long tail -f, a build...)
_active = set()
_active_lock = threading.Lock()
_thread = None


def _track(s):
    global _thread
    with _active_lock:
        _active.add(s)
        if _thread is None or not _thread.is_alive():
            _thread = threading.Thread(target=_loop, daemon=True, name='termlog-flush')
            _thread.start()


def _untrack(s):
    with _active_lock:
        _active.discard(s)


def _loop():
    while True:
        time.sleep(FLUSH_EVERY)
        with _active_lock:
            items = list(_active)
        for s in items:
            try:
                s.flush()
            except Exception:
                pass


def close_orphans():
    """After a restart no session is open any more."""
    try:
        db.isolated('UPDATE terminal_logs SET ended_at = last_at WHERE ended_at IS NULL')
    except Exception as e:
        logger.debug('orphan close failed: %s', e)


def prune(days):
    """Delete finished sessions older than `days` (0 = keep)."""
    if not days or days <= 0:
        return 0
    cutoff = _DT.to_db(datetime.now(timezone.utc) - timedelta(days=days))
    try:
        ids = [r[0] for r in db.isolated('SELECT id FROM terminal_logs WHERE ended_at IS NOT NULL AND started_at < ?', (cutoff,)).fetchall()]
        for i in ids:
            db.isolated('DELETE FROM terminal_log_entries WHERE log_id = ?', (i,))
            db.isolated('DELETE FROM terminal_logs WHERE id = ?', (i,))
        return len(ids)
    except Exception as e:
        logger.debug('terminal log prune failed: %s', e)
        return 0
