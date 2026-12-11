"""Open Private App: forward a port on this computer to localhost:PORT on a server, over the SSH login ShellMan already has.

The server needs no public port. ShellMan listens on 127.0.0.1 only (random free port) and sends every connection
through an SSH "direct-tcpip" channel to 127.0.0.1:PORT on the server. Only loopback targets are allowed on purpose, so
this cannot be used to reach other machines in the server's network.
"""
import logging
import secrets
import socket
import threading
import time

from services.ssh_manager import ssh_manager

logger = logging.getLogger('shellman.privateapp')

MAX_TOTAL = 20
MAX_PER_USER = 8
TTL_CHOICES = (1, 4, 12, 24)          # hours
_tunnels = {}
_lock = threading.Lock()
_watch = None


class Tunnel:
    def __init__(self, server, user, remote_port, local_port, label, hours):
        self.id = secrets.token_urlsafe(8)
        self.server = server
        self.server_id = server.id
        self.server_name = server.name
        self.user_id = user.id if user else None
        self.username = user.username if user else ''
        self.remote_port = remote_port
        self.label = (label or '').strip()[:60]
        self.created = time.time()
        self.expires = self.created + hours * 3600
        self.alive = True
        self.error = ''
        self.conns = 0
        self.total_conns = 0
        self.bytes_in = 0
        self.bytes_out = 0
        self._pairs = []
        self._plock = threading.Lock()
        self._client = None
        self._tlock = threading.Lock()
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(('127.0.0.1', local_port or 0))
        self.sock.listen(32)
        self.local_port = self.sock.getsockname()[1]

    # -- ssh
    def _transport(self):
        with self._tlock:
            tr = self._client.get_transport() if self._client else None
            if tr is None or not tr.is_active():
                if self._client:
                    try:
                        self._client.close()
                    except Exception:
                        pass
                self._client = ssh_manager._create_client(self.server)
                tr = self._client.get_transport()
                tr.set_keepalive(30)
            return tr

    def connect(self):
        self._transport()                       # fail now, while the person is looking, not at the first request

    # -- accepting
    def serve(self):
        while self.alive:
            try:
                conn, addr = self.sock.accept()
            except OSError:
                break
            threading.Thread(target=self._handle, args=(conn, addr), daemon=True).start()

    def _handle(self, conn, addr):
        chan = None
        try:
            chan = self._transport().open_channel('direct-tcpip', ('127.0.0.1', self.remote_port), addr)
            chan.settimeout(None)
        except Exception as e:
            self.error = f'Nothing answered on port {self.remote_port} of {self.server_name}.' if 'Connect failed' in str(e) or 'refused' in str(e).lower() else str(e)[:160]
            try:
                conn.close()
            except OSError:
                pass
            return
        self.error = ''
        with self._plock:
            self._pairs.append((conn, chan))
            self.conns += 1
            self.total_conns += 1
        done = threading.Event()

        def pump(src, dst, key):
            try:
                while self.alive:
                    data = src.recv(32768)
                    if not data:
                        break
                    dst.sendall(data)
                    setattr(self, key, getattr(self, key) + len(data))
            except Exception:
                pass
            finally:
                done.set()
        threading.Thread(target=pump, args=(conn, chan, 'bytes_out'), daemon=True).start()
        threading.Thread(target=pump, args=(chan, conn, 'bytes_in'), daemon=True).start()
        done.wait()
        for s in (conn, chan):
            try:
                s.close()
            except Exception:
                pass
        with self._plock:
            self.conns = max(0, self.conns - 1)
            if (conn, chan) in self._pairs:
                self._pairs.remove((conn, chan))

    def close(self):
        if not self.alive:
            return
        self.alive = False
        try:
            self.sock.close()
        except OSError:
            pass
        with self._plock:
            pairs, self._pairs = self._pairs, []
        for conn, chan in pairs:
            for s in (conn, chan):
                try:
                    s.close()
                except Exception:
                    pass
        try:
            if self._client:
                self._client.close()
        except Exception:
            pass

    def to_dict(self):
        return {'id': self.id, 'server_id': self.server_id, 'server': self.server_name, 'user': self.username,
                'remote_port': self.remote_port, 'local_port': self.local_port, 'label': self.label,
                'url': f'http://127.0.0.1:{self.local_port}/', 'created': self.created, 'expires': self.expires,
                'connections': self.conns, 'total': self.total_conns, 'bytes_in': self.bytes_in, 'bytes_out': self.bytes_out,
                'error': self.error, 'alive': self.alive}


def _ensure_watch():
    global _watch
    if _watch is None or not _watch.is_alive():
        _watch = threading.Thread(target=_loop, daemon=True, name='privateapp-expiry')
        _watch.start()


def _loop():
    while True:
        time.sleep(20)
        now = time.time()
        with _lock:
            items = list(_tunnels.values())
        for t in items:
            if t.alive and t.expires <= now:
                t.close()
        with _lock:
            for tid in [k for k, t in _tunnels.items() if not t.alive]:
                _tunnels.pop(tid, None)


def open_tunnel(server, user, remote_port, local_port=None, label='', hours=4):
    """Returns (tunnel, error text)."""
    if hours not in TTL_CHOICES:
        hours = 4
    with _lock:
        live = [t for t in _tunnels.values() if t.alive]
        for t in live:
            if t.server_id == server.id and t.remote_port == remote_port and t.user_id == (user.id if user else None):
                return t, ''                               # already open: reuse it
        if len(live) >= MAX_TOTAL:
            return None, f'At most {MAX_TOTAL} tunnels can be open at the same time. Close one first.'
        if user and sum(1 for t in live if t.user_id == user.id) >= MAX_PER_USER:
            return None, f'You already have {MAX_PER_USER} tunnels open. Close one first.'
    try:
        t = Tunnel(server, user, remote_port, local_port, label, hours)
    except OSError as e:
        return None, f'This computer cannot listen on that local port ({e.strerror or e}).'
    try:
        t.connect()
    except Exception as e:
        t.close()
        return None, f'SSH login to {server.name} failed: {str(e)[:160]}'
    with _lock:
        _tunnels[t.id] = t
    threading.Thread(target=t.serve, daemon=True, name='privateapp-accept').start()
    _ensure_watch()
    return t, ''


def list_tunnels(user=None, everyone=False):
    with _lock:
        items = [t for t in _tunnels.values() if t.alive]
    if not everyone and user is not None:
        items = [t for t in items if t.user_id == user.id]
    return sorted(items, key=lambda t: t.created)


def get(tid):
    with _lock:
        return _tunnels.get(tid)


def close_tunnel(tid):
    t = get(tid)
    if not t:
        return False
    t.close()
    with _lock:
        _tunnels.pop(tid, None)
    return True


def close_for_server(server_id):
    for t in [t for t in list_tunnels(everyone=True) if t.server_id == server_id]:
        close_tunnel(t.id)
