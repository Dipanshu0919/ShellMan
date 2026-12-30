"""Helpers shared by the server-administration apps (Package Updates, SSL Manager, SSH Users, Security,
Disk Usage, Log Search): run a script on a server, run it as root when possible, and stream a long command
as a background job that the browser polls."""
import base64
import re
import shlex
import threading
import time
import uuid

from flask import jsonify

from routes.auth_helpers import get_current_user
from services.ssh_manager import ssh_manager


def run_script(server, script, timeout=30, use_lock=False):
    """Run a shell script (sent base64 encoded, so quoting never matters). Returns (code, stdout, stderr)."""
    b64 = base64.b64encode(script.encode()).decode()
    cmd = f"echo {b64} | base64 -d | sh"
    return ssh_manager.execute(server, cmd, timeout=timeout, use_lock=use_lock)


def as_root(cmd):
    """Shell snippet that runs `cmd` as root: directly when the SSH user is root, otherwise through passwordless sudo."""
    q = shlex.quote(cmd)
    return f'if [ "$(id -u)" = 0 ]; then sh -c {q}; else sudo -n sh -c {q}; fi'


# Put this at the top of a script that needs root: stops with a clear message when sudo needs a password.
NEED_ROOT = ('if [ "$(id -u)" != 0 ] && ! sudo -n true 2>/dev/null; then '
             'echo "This needs root. Connect ShellMan as root or give this user passwordless sudo." >&2; exit 77; fi\n')


def can_root(server):
    code, _o, _e = run_script(server, 'if [ "$(id -u)" = 0 ]; then exit 0; fi; sudo -n true 2>/dev/null', timeout=15)
    return code == 0


def sections(text, names):
    """Split script output on lines like "@@NAME" (only the given names) into {name: body}."""
    pat = re.compile(r'^@@(%s)[ \t]*$' % '|'.join(map(re.escape, names)), re.M)
    out, marks = {}, list(pat.finditer(text))
    for i, m in enumerate(marks):
        end = marks[i + 1].start() if i + 1 < len(marks) else len(text)
        out[m.group(1)] = text[m.end():end].strip('\n')
    return out


def err(msg, code=400):
    return jsonify({'success': False, 'error': msg}), code


# ---------------------------------------------------------------------------------------------------------
# Streaming jobs: the command runs in a background thread, the browser polls for new output.
# ---------------------------------------------------------------------------------------------------------
_JOBS = {}
_LOCK = threading.Lock()
_CAP = 2 * 1024 * 1024
_KEEP = 3600


class StreamJob:
    def __init__(self, user_id, server_id, kind, label=''):
        self.id = uuid.uuid4().hex
        self.user_id, self.server_id, self.kind, self.label = user_id, server_id, kind, label
        self.lock = threading.Lock()
        self.log = bytearray()
        self.dropped = 0
        self.done = False
        self.code = None
        self.error = None
        self.cancelled = threading.Event()
        self.started = time.time()
        self.finished = None

    def feed(self, chunk: bytes):
        with self.lock:
            self.log += chunk.replace(b'\r\n', b'\n').replace(b'\r', b'\n')
            if len(self.log) > _CAP:
                cut = len(self.log) - _CAP // 2
                del self.log[:cut]
                self.dropped += cut

    def finish(self, code, error=None):
        with self.lock:
            self.code, self.error, self.done, self.finished = code, error, True, time.time()

    def snapshot(self, offset):
        with self.lock:
            start = max(offset, self.dropped)
            data = bytes(self.log[start - self.dropped:]).decode('utf-8', errors='replace')
            return {'success': True, 'output': data, 'offset': self.dropped + len(self.log), 'done': self.done,
                    'exit_code': self.code, 'error': self.error, 'cancelled': self.cancelled.is_set(),
                    'elapsed': int((self.finished or time.time()) - self.started)}


def _prune():
    now = time.time()
    for k in [k for k, j in _JOBS.items() if j.done and j.finished and now - j.finished > _KEEP]:
        _JOBS.pop(k, None)


def running_job(server_id, kind):
    with _LOCK:
        for j in _JOBS.values():
            if j.server_id == server_id and j.kind == kind and not j.done:
                return j
    return None


def start_job(server, command, kind, label='', timeout=6 * 3600, header=''):
    """Run `command` on `server` in the background. Returns the job."""
    me = get_current_user()
    job = StreamJob(me.id if me else None, server.id, kind, label)
    if header:
        job.feed(header.encode())
    with _LOCK:
        _prune()
        _JOBS[job.id] = job
    marked = ssh_manager.mark_command(command, job.id)
    kill = ssh_manager.kill_script(job.id)

    def work():
        try:
            code, _o, e = ssh_manager.execute(
                server, marked, timeout=timeout, use_lock=False,
                cancel_check=job.cancelled.is_set,
                on_cancel=lambda client: client.exec_command(kill),
                on_output=lambda chunk, is_err: job.feed(chunk))
            if code in (-1, -2) and e:
                job.feed(('\n' + e + '\n').encode())
            job.finish(code, 'Cancelled' if code == -2 else None)
        except Exception as ex:      # noqa: BLE001
            job.feed(('\n' + str(ex) + '\n').encode())
            job.finish(-1, str(ex))

    threading.Thread(target=work, daemon=True).start()
    return job


def get_job(job_id, server_id=None):
    me = get_current_user()
    with _LOCK:
        job = _JOBS.get(job_id)
    if job and me and job.user_id == me.id and (server_id is None or job.server_id == server_id):
        return job
    return None


def register_job_routes(bp, prefix):
    """Adds GET .../<prefix>/job/<id> and POST .../<prefix>/job/<id>/cancel to a blueprint."""
    from routes.auth_helpers import login_required
    from flask import request

    @bp.route(f'/api/servers/<int:server_id>/{prefix}/job/<job_id>', methods=['GET'], endpoint=f'{prefix}_job_status')
    @login_required
    def _status(server_id, job_id):
        job = get_job(job_id, server_id)
        if not job:
            return err('This job was not found (it may have expired).', 404)
        try:
            off = max(0, int(request.args.get('offset', 0)))
        except ValueError:
            off = 0
        return jsonify(job.snapshot(off))

    @bp.route(f'/api/servers/<int:server_id>/{prefix}/job/<job_id>/cancel', methods=['POST'], endpoint=f'{prefix}_job_cancel')
    @login_required
    def _cancel(server_id, job_id):
        job = get_job(job_id, server_id)
        if not job:
            return err('This job was not found.', 404)
        job.cancelled.set()
        return jsonify({'success': True})
