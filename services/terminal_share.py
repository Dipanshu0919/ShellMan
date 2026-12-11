"""Live terminal sharing: a temporary, view-only link to a running terminal session.

The owner of a terminal tab creates a share. Anyone who opens the link sees the same output live, but the
server never reads keystrokes from a viewer, so a viewer cannot type. A share ends when the owner stops it,
when its timer runs out, or when the terminal session itself closes.

Shares live in memory only (ShellMan runs as one process), so a restart ends every share.
"""
import json
import secrets
import threading
import time
from collections import deque

MIN_MINUTES = 5
MAX_MINUTES = 8 * 60
DEFAULT_MINUTES = 30
MAX_VIEWERS = 10
MAX_SHARES_PER_SESSION = 3
BUFFER_CHARS = 200_000          # output since sharing began, replayed to a viewer who joins late

_lock = threading.RLock()
_sessions = {}                  # session_id -> LiveSession (a terminal that can be shared)
_shares = {}                    # token -> Share


class _Viewer:
    def __init__(self, ws, ip=''):
        self.ws = ws
        self.ip = ip
        self.joined = time.time()
        self._send_lock = threading.Lock()

    def send(self, msg):
        with self._send_lock:
            self.ws.send(json.dumps(msg))

    def close(self):
        try:
            self.ws.close()
        except Exception:
            pass


class Share:
    def __init__(self, session_id, owner_id, owner_name, minutes, label):
        self.token = secrets.token_urlsafe(32)
        self.session_id = session_id
        self.owner_id = owner_id
        self.owner_name = owner_name
        self.label = label
        self.created = time.time()
        self.expires = self.created + minutes * 60
        self.viewers = []
        self.timer = None
        self.ended = False

    def public(self):
        return {'token': self.token, 'expires_at': int(self.expires), 'viewers': len(self.viewers),
                'created_at': int(self.created), 'label': self.label}


class LiveSession:
    """What a running TerminalSession tells this module about itself."""
    def __init__(self, session_id, owner_id, label, cols, rows):
        self.session_id = session_id
        self.owner_id = owner_id
        self.label = label
        self.cols = cols
        self.rows = rows
        self.buffer = deque()
        self.buffer_len = 0
        self.tokens = set()


def register(session_id, owner_id, label, cols, rows):
    with _lock:
        _sessions[session_id] = LiveSession(session_id, owner_id, label, cols, rows)


def unregister(session_id):
    """The terminal session closed: end every share of it."""
    with _lock:
        live = _sessions.pop(session_id, None)
        tokens = list(live.tokens) if live else []
    for t in tokens:
        end(t, 'The shared terminal session was closed.')


def sharing(session_id):
    with _lock:
        live = _sessions.get(session_id)
        return bool(live and live.tokens)


def create(session_id, owner_id, owner_name, minutes):
    """Start a share of a session owned by owner_id. Returns a Share, or raises ValueError."""
    try:
        minutes = int(minutes)
    except (TypeError, ValueError):
        minutes = DEFAULT_MINUTES
    minutes = max(MIN_MINUTES, min(MAX_MINUTES, minutes))
    with _lock:
        live = _sessions.get(session_id)
        if live is None or live.owner_id != owner_id:
            raise ValueError('Terminal session not found. Open or reconnect the terminal tab first.')
        if len(live.tokens) >= MAX_SHARES_PER_SESSION:
            raise ValueError(f'At most {MAX_SHARES_PER_SESSION} links can be active for one terminal. Stop one first.')
        if not live.tokens:
            live.buffer.clear()          # viewers only ever see output from the moment sharing starts
            live.buffer_len = 0
        share = Share(session_id, owner_id, owner_name, minutes, live.label)
        _shares[share.token] = share
        live.tokens.add(share.token)
        share.timer = threading.Timer(minutes * 60, end, args=(share.token, 'The share link expired.'))
        share.timer.daemon = True
        share.timer.start()
        return share


def get(token):
    """A live share by token, or None (unknown, revoked or expired)."""
    if not token or len(token) > 80:
        return None
    with _lock:
        share = _shares.get(token)
    if share is None or share.ended:
        return None
    if time.time() >= share.expires:
        end(token, 'The share link expired.')
        return None
    return share


def list_for(session_id, owner_id):
    with _lock:
        live = _sessions.get(session_id)
        if live is None or live.owner_id != owner_id:
            return []
        return [_shares[t].public() for t in live.tokens if t in _shares]


def end(token, reason='The share was stopped.'):
    """Stop a share: tell the viewers, close their sockets, forget the token."""
    with _lock:
        share = _shares.pop(token, None)
        if share is None or share.ended:
            return False
        share.ended = True
        live = _sessions.get(share.session_id)
        if live:
            live.tokens.discard(token)
        viewers, share.viewers = list(share.viewers), []
    if share.timer:
        share.timer.cancel()
    for v in viewers:
        try:
            v.send({'type': 'ended', 'reason': reason})
        except Exception:
            pass
        v.close()
    return True


def add_viewer(share, ws, ip=''):
    """Attach a viewer socket and send it the current screen. Returns the viewer, or None if the share is full."""
    with _lock:
        if share.ended or len(share.viewers) >= MAX_VIEWERS:
            return None
        viewer = _Viewer(ws, ip)
        live = _sessions.get(share.session_id)
        history = ''.join(live.buffer) if live else ''
        cols, rows = (live.cols, live.rows) if live else (80, 24)
        share.viewers.append(viewer)
    viewer.send({'type': 'hello', 'label': share.label, 'cols': cols, 'rows': rows,
                 'expires_at': int(share.expires), 'owner': share.owner_name})
    if history:
        viewer.send({'type': 'data', 'data': history})
    return viewer


def remove_viewer(share, viewer):
    with _lock:
        if viewer in share.viewers:
            share.viewers.remove(viewer)


def feed(session_id, text):
    """Terminal output from the shared session: keep it for late joiners and push it to every viewer."""
    with _lock:
        live = _sessions.get(session_id)
        if live is None or not live.tokens:
            return
        live.buffer.append(text)
        live.buffer_len += len(text)
        while live.buffer_len > BUFFER_CHARS and len(live.buffer) > 1:
            live.buffer_len -= len(live.buffer.popleft())
        viewers = [v for t in live.tokens if t in _shares for v in _shares[t].viewers]
    _fan_out(viewers, {'type': 'data', 'data': text})


def resized(session_id, cols, rows):
    with _lock:
        live = _sessions.get(session_id)
        if live is None:
            return
        live.cols, live.rows = cols, rows
        viewers = [v for t in live.tokens if t in _shares for v in _shares[t].viewers]
    _fan_out(viewers, {'type': 'resize', 'cols': cols, 'rows': rows})


def _fan_out(viewers, msg):
    for v in viewers:
        try:
            v.send(msg)
        except Exception:
            v.close()


def active_count():
    """Number of live share links (used to close an idle public tunnel)."""
    now = time.time()
    with _lock:
        return sum(1 for sh in _shares.values() if not sh.ended and sh.expires > now)
