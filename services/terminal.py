import json
import logging
import threading
import time
from services.ssh_manager import ssh_manager
from services.recorder import LineRecorder
from services.audit import audit, get_config as audit_config
from services import terminal_share, termlog
import secrets

logger = logging.getLogger('shellman.terminal')

# servers whose interactive shell the host closes at once: id -> time seen; they start in command mode for a while
_NO_SHELL = {}
_NO_SHELL_TTL = 300

class TerminalSession:
    """
    Bridges an interactive WebSocket client with a remote Paramiko SSH pseudo-terminal (PTY).
    Handles duplex communication, terminal resizing, and thread lifecycle.
    """

    def __init__(self, ws, server, cols=80, rows=24, term='xterm-256color', cwd=None, username='', user_id=None):
        self.ws = ws
        self.server = server
        try:
            c = int(cols or 80)
            self.cols = max(10, min(500, c)) if c > 0 else 80
        except (ValueError, TypeError):
            self.cols = 80
        try:
            r = int(rows or 24)
            self.rows = max(4, min(200, r)) if r > 0 else 24
        except (ValueError, TypeError):
            self.rows = 24
        self.term = term
        self.cwd = cwd
        self.username = username or ''
        self.user_id = user_id
        self.session_id = secrets.token_urlsafe(12)
        self.recorder = None
        self.tlog = None
        self.notice = ''
        self._closed_logged = False
        try:
            cfg = audit_config()
            if cfg.get('record_terminal', 1):
                self.recorder = LineRecorder(self._record_line)
                ip = ''
                try:
                    from security import client_ip
                    ip = client_ip()
                except Exception:
                    pass
                self.tlog = termlog.SessionLog(self.session_id, user_id, self.username, server, ip, cfg.get('record_output', 0))
                if self.tlog.log_id is None:
                    self.tlog = None
                else:
                    try:
                        from models import db
                        from models.user import User
                        u = db.session.get(User, user_id) if user_id else None
                        if u is not None and not u.is_admin:
                            what = 'commands and their output' if cfg.get('record_output', 0) else 'commands'
                            self.notice = f'\x1b[2m[This session is recorded: the administrator can see the {what}.]\x1b[0m\r\n'
                    except Exception:
                        pass
        except Exception:
            self.recorder = None
        self.client = None
        self.channel = None
        self.alive = True
        self._send_lock = threading.Lock()
        self.thread = None
        self.cmd = None             # CommandMode, set when the host closes the interactive shell
        self.started = 0.0
        self.typed = False
        self.last_rx = time.time()
        self.first_input = 0.0
        self.tail = ''
        self.probe_seen = False

    def _record_line(self, text):
        audit('terminal.command', target=self.server.name, detail=text, username=self.username)
        if self.tlog:
            self.tlog.on_line(text)

    def _send(self, payload):
        with self._send_lock:
            self.ws.send(payload)
        sharing = terminal_share.sharing(self.session_id)
        if (sharing or self.tlog) and payload.startswith('{"type": "data"'):
            try:
                msg = json.loads(payload)
                if msg.get('type') == 'data':
                    if sharing:
                        terminal_share.feed(self.session_id, msg.get('data', ''))
                    if self.tlog:
                        self.tlog.output(msg.get('data', ''))
            except Exception:
                pass

    def start(self):
        try:
            self.started = time.time()
            terminal_share.register(self.session_id, self.user_id, f'{self.server.name}', self.cols, self.rows)
            self._send(json.dumps({'type': 'session', 'id': self.session_id}))
            if self.notice:
                self._send(json.dumps({'type': 'data', 'data': self.notice}))
            if time.time() - _NO_SHELL.get(self.server.id, 0) < _NO_SHELL_TTL:
                self.client = ssh_manager._create_client(self.server)
                self._start_command_mode(announce=False)
                return
            self.client, self.channel = ssh_manager.open_shell(
                self.server,
                term=self.term,
                width=self.cols,
                height=self.rows
            )
            # If a working directory is specified, navigate to it automatically
            if self.cwd and str(self.cwd).strip():
                def _send_cd():
                    import time, shlex
                    # Short delay to allow remote shell process to complete initial startup, motd, and readline init
                    time.sleep(0.3)
                    if self.alive and self.channel and not self.channel.closed:
                        target = str(self.cwd).strip()
                        if target.startswith('~/'):
                            rel = target[2:]
                            cmd = f'if [ -d "$HOME/{rel}" ]; then cd "$HOME/{rel}"; else cd "$(dirname "$HOME/{rel}")"; fi && clear\n'
                        elif target == '~':
                            cmd = 'cd "$HOME" && clear\n'
                        else:
                            quoted = shlex.quote(target)
                            cmd = f'if [ -d {quoted} ]; then cd {quoted}; else cd "$(dirname {quoted})"; fi && clear\n'
                        try:
                            self.channel.send(cmd.encode('utf-8'))
                        except Exception as err:
                            logger.debug(f"Failed to send initial cd command: {err}")

                threading.Thread(target=_send_cd, daemon=True).start()

            # Channel is non-blocking
            self.thread = threading.Thread(target=self._read_ssh_loop, daemon=True)
            self.thread.start()
            threading.Thread(target=self._watch_dead_shell, daemon=True).start()
        except Exception as e:
            logger.error(f"Failed to open PTY shell: {e}")
            # Host refused the pty / shell request but may still run single commands
            try:
                if self.alive and self.cmd is None and self._shell_blocked():
                    self._start_command_mode(announce=True)
                    return
            except Exception:
                pass
            try:
                self._send(json.dumps({'type': 'error', 'data': f"SSH connection failed: {str(e)}\r\n"}))
            except Exception:
                pass
            self.close()

    def _read_ssh_loop(self):
        """
        Reads raw bytes from Paramiko channel and pushes to WebSocket.

        FIX: Paramiko Channels are not reliably selectable via select.select().
        Use recv_ready() polling with a short sleep instead. This avoids
        spurious wakeups and CPU spin while preserving low latency (~20ms).
        """
        try:
            while self.alive and self.channel and not self.channel.closed:
                if self.channel.recv_ready():
                    data = self.channel.recv(4096)
                    if not data:
                        break
                    try:
                        text_out = data.decode('utf-8', errors='replace')
                        self.last_rx = time.time()
                        self.tail = (self.tail + text_out)[-300:]
                        if '__SM_42__' in self.tail:
                            self.probe_seen = True
                        if self.recorder:
                            self.recorder.note_output(text_out)
                        payload = json.dumps({'type': 'data', 'data': text_out})
                        self._send(payload)
                    except Exception as e:
                        logger.debug(f"WS send error: {e}")
                        break
                elif self.channel.exit_status_ready():
                    # Drain any final bytes before exiting
                    if not self.channel.recv_ready():
                        break
                else:
                    time.sleep(0.02)
        except Exception as e:
            logger.debug(f"SSH read loop terminated: {e}")
        finally:
            if self.cmd is not None:
                return  # command mode took over; keep the session open
            # The host closed the shell at once and nothing was typed: use command mode instead of giving up.
            if self.alive and time.time() - self.started < 20 and self.client is not None \
                    and self.cmd is None and self._shell_blocked():
                self._start_command_mode(announce=True)
                return
            if self.alive:
                try:
                    self._send(json.dumps({'type': 'closed', 'data': '\r\n[ShellMan session terminated]\r\n'}))
                except Exception:
                    pass
            self.close()

    def _watch_dead_shell(self):
        """Some hosts keep the channel open but never start a shell (no prompt, no echo).
        Detect that in the first minute and switch to command mode when single commands still work."""
        probed = False
        end = time.time() + 60
        while self.alive and self.cmd is None and time.time() < end:
            time.sleep(1)
            now = time.time()
            if self.cmd is not None or not self.alive or not self.channel or self.channel.closed:
                return
            silent_after_input = bool(self.first_input) and self.last_rx < self.first_input and now - self.first_input >= 6
            idle_no_prompt = (not self.typed) and now - self.last_rx >= 5 and now - self.started >= 6 \
                and self.tail.rstrip(' \t').endswith('\n')
            if silent_after_input:
                dead = True
            elif idle_no_prompt and not probed:
                probed = True
                # a prompt leaves the cursor on its line; a banner that ends in a newline might be a dead shell: ask it
                try:
                    self.channel.send(b'echo __SM_$((6*7))__\n')
                except Exception:
                    return
                t0 = time.time()
                while time.time() - t0 < 5 and not self.probe_seen and self.alive:
                    time.sleep(0.2)
                dead = not self.probe_seen
            else:
                continue
            if dead and self.cmd is None and self.alive and self._shell_blocked():
                self._start_command_mode(announce=True)
                return
            if dead:
                return

    def _shell_blocked(self):
        """True if single commands still run on this host although its interactive shell closes at once."""
        try:
            tr = self.client.get_transport()
            if tr is None or not tr.is_active():
                # the host dropped the whole connection together with the shell: reconnect for the check
                try:
                    self.client.close()
                except Exception:
                    pass
                self.client = ssh_manager._create_client(self.server)
                tr = self.client.get_transport()
            chan = tr.open_session()
            chan.settimeout(8)
            chan.exec_command('echo shellman_ok')
            data = b''
            while True:
                d = chan.recv(1024)
                if not d:
                    break
                data += d
            chan.close()
            return b'shellman_ok' in data
        except Exception:
            return False

    def _start_command_mode(self, announce=True):
        from services.cmdmode import CommandMode
        _NO_SHELL[self.server.id] = time.time()
        if self.channel is not None:
            try:
                self.channel.close()
            except Exception:
                pass
            self.channel = None
        self.cmd = CommandMode(self)
        if announce:
            logger.info('server %s closes interactive shells; using command mode', self.server.name)
        self.cmd.start()

    def handle_client_message(self, message: str):
        """Processes message from WebSocket client (keystrokes, resize, ping)."""
        try:
            msg = json.loads(message)
            mtype = msg.get('type')

            if mtype == 'input':
                data = msg.get('data', '')
                if data:
                    self.typed = True
                    if not self.first_input:
                        self.first_input = time.time()
                if data and self.cmd is not None:
                    self.cmd.feed(data)
                elif data and self.channel and not self.channel.closed:
                    if self.recorder:
                        self.recorder.feed(data)
                    self.channel.send(data.encode('utf-8'))

            elif mtype == 'resize':
                try:
                    c = int(msg.get('cols', 80) or 80)
                    r = int(msg.get('rows', 24) or 24)
                    cols = max(10, min(500, c)) if c > 0 else 80
                    rows = max(4, min(200, r)) if r > 0 else 24
                except (ValueError, TypeError):
                    cols, rows = 80, 24
                if self.channel and not self.channel.closed:
                    try:
                        self.channel.resize_pty(width=cols, height=rows)
                        self.cols = cols
                        self.rows = rows
                        terminal_share.resized(self.session_id, cols, rows)
                    except Exception as err:
                        logger.debug(f"Failed to resize PTY: {err}")

            elif mtype == 'ping':
                self._send(json.dumps({'type': 'pong'}))

        except json.JSONDecodeError:
            # Fallback if raw text sent
            if self.channel and not self.channel.closed:
                self.channel.send(message.encode('utf-8'))
        except Exception as e:
            logger.error(f"Error handling WS message: {e}")

    def close(self):
        self.alive = False
        terminal_share.unregister(self.session_id)
        if self.cmd is not None:
            self.cmd.close()
        if self.tlog:
            self.tlog.close()
        if self.recorder and not self._closed_logged:
            self._closed_logged = True
            audit('terminal.close', target=self.server.name,
                  detail=f'{self.recorder.count} command(s), {int(time.time() - self.recorder.started)} s',
                  username=self.username)
        if self.channel:
            try:
                self.channel.close()
            except Exception:
                pass
            self.channel = None
        if self.client:
            try:
                self.client.close()
            except Exception:
                pass
            self.client = None