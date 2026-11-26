"""Command mode: a terminal for hosts whose interactive shell is closed or blocked.

Some shared hosts accept SSH logins and single commands (`ssh host 'cmd'`) and SFTP, but close
the interactive shell at once. Command mode keeps the line editor in ShellMan and runs every line
as its own command, remembering the current folder between lines. Full-screen programs (nano, vim,
top) do not work in it, because there is no real terminal behind it.
"""
import json
import logging
import shlex
import threading
import time

logger = logging.getLogger('shellman.cmdmode')

MARK = '__SM_CWD__'
MAX_HISTORY = 200


class CommandMode:
    def __init__(self, session):
        self.s = session
        self.line = []
        self.cursor = 0
        self.history = []
        self.hist_pos = None
        self.cwd = None            # None until known; '' means home
        self.chan = None
        self.busy = False
        self.lock = threading.Lock()
        self.pending_cd = session.cwd

    # ------------------------------------------------------------ output
    def _out(self, text):
        try:
            self.s._send(json.dumps({'type': 'data', 'data': text}))
        except Exception:
            pass

    def prompt(self):
        where = self.cwd if self.cwd is not None else '~'
        home_short = where
        self._out(f'\r\n\x1b[1;32mcmd\x1b[0m:\x1b[1;34m{home_short}\x1b[0m$ ')

    def start(self):
        self._out('\r\n\x1b[33m[Command mode: this host gives no working interactive shell, so each line runs as its own command.\r\n'
                  ' Folder is remembered. nano, vim, top and other full-screen programs do not work here.]\x1b[0m')
        threading.Thread(target=self._init_cwd, daemon=True).start()

    def _init_cwd(self):
        # learn the real home / start folder
        start = (self.pending_cd or '').strip()
        pre = ''
        if start.startswith('~/'):
            pre = 'cd "$HOME"/' + shlex.quote(start[2:]) + ' 2>/dev/null; '
        elif start.startswith('/'):
            pre = 'cd ' + shlex.quote(start) + ' 2>/dev/null; '
        out = self._run_capture(pre + 'pwd')
        self.cwd = (out or '~').strip() or '~'
        self.prompt()

    def _run_capture(self, cmd, timeout=15):
        try:
            chan = self.s.client.get_transport().open_session()
            chan.settimeout(timeout)
            chan.exec_command(cmd)
            data = b''
            while True:
                d = chan.recv(65536)
                if not d:
                    break
                data += d
            chan.close()
            return data.decode('utf-8', 'replace')
        except Exception as e:
            logger.debug('capture failed: %s', e)
            return ''

    # ------------------------------------------------------------ input
    def feed(self, data: str):
        i = 0
        while i < len(data):
            ch = data[i]
            if ch == '\x1b':                      # escape sequence (arrows, delete, home, end)
                seq = data[i:i + 3]
                if seq == '\x1b[A':
                    self._history(-1)
                elif seq == '\x1b[B':
                    self._history(1)
                elif seq == '\x1b[C':
                    if self.cursor < len(self.line):
                        self.cursor += 1
                        self._out('\x1b[C')
                elif seq == '\x1b[D':
                    if self.cursor > 0:
                        self.cursor -= 1
                        self._out('\x1b[D')
                i += 3 if data[i:i + 2] == '\x1b[' else 1
                if data[i - 3:i] in ('\x1b[3', '\x1b[1', '\x1b[4') and i < len(data) and data[i] == '~':
                    i += 1
                continue
            i += 1
            if ch in ('\r', '\n'):
                self._submit()
            elif ch in ('\x7f', '\b'):
                if self.cursor > 0 and not self.busy:
                    del self.line[self.cursor - 1]
                    self.cursor -= 1
                    self._redraw()
            elif ch == '\x03':                    # Ctrl+C
                if self.busy and self.chan is not None:
                    try:
                        self.chan.close()
                    except Exception:
                        pass
                else:
                    self.line, self.cursor = [], 0
                    self._out('^C')
                    self.prompt()
            elif ch == '\x15':                    # Ctrl+U
                if not self.busy:
                    self.line, self.cursor = [], 0
                    self._redraw()
            elif ch == '\x0c':                    # Ctrl+L
                if not self.busy:
                    self._out('\x1b[2J\x1b[H')
                    self.prompt()
                    self._redraw()
            elif ch == '\x04':                    # Ctrl+D on empty line closes the session
                if not self.line and not self.busy:
                    self.s.close()
            elif ch >= ' ' and not self.busy:
                self.line.insert(self.cursor, ch)
                self.cursor += 1
                if self.cursor == len(self.line):
                    self._out(ch)
                else:
                    self._redraw()

    def _redraw(self):
        text = ''.join(self.line)
        self._out('\r\x1b[K' + self._prompt_text() + text + ('\x1b[%dD' % (len(text) - self.cursor) if self.cursor < len(text) else ''))

    def _prompt_text(self):
        where = self.cwd if self.cwd is not None else '~'
        return f'\x1b[1;32mcmd\x1b[0m:\x1b[1;34m{where}\x1b[0m$ '

    def _history(self, step):
        if self.busy or not self.history:
            return
        if self.hist_pos is None:
            self.hist_pos = len(self.history)
        self.hist_pos = max(0, min(len(self.history), self.hist_pos + step))
        self.line = list(self.history[self.hist_pos]) if self.hist_pos < len(self.history) else []
        self.cursor = len(self.line)
        self._redraw()

    def _submit(self):
        if self.busy:
            return
        cmd = ''.join(self.line).strip()
        self.line, self.cursor, self.hist_pos = [], 0, None
        self._out('\r\n')
        if not cmd:
            self.prompt_inline()
            return
        if not self.history or self.history[-1] != cmd:
            self.history.append(cmd)
            del self.history[:-MAX_HISTORY]
        if self.s.recorder:
            self.s.recorder.feed(cmd + '\r')
        if cmd in ('exit', 'logout', 'quit'):
            self._out('logout\r\n')
            self.s.close()
            return
        if cmd == 'clear':
            self._out('\x1b[2J\x1b[H')
            self.prompt_inline()
            return
        edit = self._editor_target(cmd)
        if edit:
            self.s._send(json.dumps({'type': 'open_file', 'path': edit}))
            self._out(f'Opened {edit} in the ShellMan editor.\r\n')
            self.prompt_inline()
            return
        self.busy = True
        threading.Thread(target=self._run, args=(cmd,), daemon=True).start()

    def _editor_target(self, cmd):
        """nano/vim/vi/pico/micro/edit <file> cannot run here: open the file in the editor window instead."""
        try:
            parts = shlex.split(cmd)
        except ValueError:
            return None
        if len(parts) < 2 or parts[0] not in ('nano', 'vi', 'vim', 'nvim', 'pico', 'micro', 'edit', 'view'):
            return None
        files = [x for x in parts[1:] if not x.startswith('-') and not x.startswith('+')]
        if len(files) != 1:
            return None
        import posixpath
        f = files[0]
        if f.startswith('~/'):
            f = posixpath.join('~', f[2:])
        elif not f.startswith('/') and f != '~':
            f = posixpath.join(self.cwd or '~', f)
        return posixpath.normpath(f) if not f.startswith('~') else f

    def prompt_inline(self):
        self._out(self._prompt_text())

    # ------------------------------------------------------------ run
    def _run(self, cmd):
        try:
            cwd = self.cwd if self.cwd not in (None, '~') else '$HOME'
            cd = f'cd {shlex.quote(cwd)}' if cwd != '$HOME' else 'cd "$HOME"'
            script = f'{cd} 2>/dev/null; {cmd}\n__sm_rc=$?; printf "\\n{MARK}%s\\n" "$PWD"; exit $__sm_rc'
            chan = self.s.client.get_transport().open_session()
            self.chan = chan
            chan.set_combine_stderr(True)
            chan.exec_command('bash -lc ' + shlex.quote(script) if self._has_bash() else 'sh -c ' + shlex.quote(script))
            tail = ''
            exit_seen = None
            while True:
                if chan.recv_ready():
                    d = chan.recv(8192)
                    if not d:
                        break
                    tail += d.decode('utf-8', 'replace')
                    keep = len(MARK) + 400
                    if len(tail) > keep:
                        send, tail = tail[:-keep], tail[-keep:]
                        self._out(send.replace('\r\n', '\n').replace('\n', '\r\n'))
                elif chan.exit_status_ready():
                    # stderr can still arrive after the exit status: wait for the end of the stream (bounded)
                    if exit_seen is None:
                        exit_seen = time.time()
                    if chan.closed or time.time() - exit_seen > 1.5:
                        if not chan.recv_ready():
                            break
                    else:
                        time.sleep(0.02)
                else:
                    time.sleep(0.02)
            idx = tail.rfind(MARK)
            if idx >= 0:
                before = tail[:idx].rstrip('\n')
                rest = tail[idx + len(MARK):]
                new_cwd, _, after = rest.partition('\n')
                if new_cwd.strip():
                    self.cwd = new_cwd.strip()
                # stderr can arrive after the marker line: keep it
                tail = before + (('\n' + after.rstrip('\n')) if after.strip('\n') else '')
            self._out(tail.replace('\r\n', '\n').replace('\n', '\r\n'))
        except Exception as e:
            self._out(f'\r\n[Command failed: {e}]')
        finally:
            self.chan = None
            self.busy = False
            self._out('\r\n' + self._prompt_text())

    def _has_bash(self):
        if not hasattr(self, '_bash'):
            self._bash = 'bash' in self._run_capture('command -v bash')
        return self._bash

    def close(self):
        if self.chan is not None:
            try:
                self.chan.close()
            except Exception:
                pass
