import os
import re
import shlex
import signal
import time
import uuid
import threading
import tempfile
import subprocess
from flask import Blueprint, request, jsonify
from models.server import Server
import json
from datetime import datetime, timezone
from models import db
from models.sync_setup import SyncSetup
from routes.auth_helpers import login_required, get_current_user
from services.ssh_manager import ssh_manager

sync_bp = Blueprint('sync', __name__)

SAFE_PATH_REGEX = re.compile(r'^[a-zA-Z0-9_\-./~* ]+$')

def sanitize_path(path: str) -> str:
    path = (path or '').strip()
    if not path:
        return ''
    # Prevent dangerous shell command injection
    for bad in [';', '&&', '||', '`', '$', '|', '>', '<', '\n', '\r']:
        if bad in path:
            return ''
    return path

_MAX_HEAD = 4 * 1024 * 1024
_MAX_TAIL = 256 * 1024


def _read_bounded(f) -> str:
    """Read a temp file but keep memory small: first 4 MB plus the last 256 KB (where rsync prints its stats)."""
    size = f.seek(0, os.SEEK_END)
    f.seek(0)
    if size <= _MAX_HEAD + _MAX_TAIL:
        return f.read().decode('utf-8', errors='replace')
    head = f.read(_MAX_HEAD)
    f.seek(size - _MAX_TAIL)
    tail = f.read(_MAX_TAIL)
    return head.decode('utf-8', errors='replace') + '\n[... %d MB of file list omitted ...]\n' % ((size - _MAX_HEAD - _MAX_TAIL) // 1048576) + tail.decode('utf-8', errors='replace')


def _kill_group(proc):
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except Exception:
        try: proc.kill()
        except Exception: pass


def execute_rsync_operation(server, src: str, dst: str, is_local_remote: bool, is_dry_run: bool, opts: dict, excludes: list,
                            on_output=None, on_proc=None, cancel_check=None):
    """on_output(chunk: bytes) streams live output (used by background jobs); without it the call blocks and returns everything."""
    live = on_output is not None
    delete_flag = '--delete' if opts.get('delete') else ''
    archive_flag = '-a' if opts.get('archive', True) else '-r'
    compress_flag = '-z' if opts.get('compress', True) else ''
    dry_flag = '-n' if is_dry_run else ''
    use_gitignore = bool(opts.get('gitignore', False))

    exclude_items = list(excludes) if isinstance(excludes, list) else ['.git', 'node_modules', '__pycache__', '*.tmp']
    if use_gitignore and '.git' not in [ex.strip() for ex in exclude_items if ex]:
        exclude_items.append('.git')

    if not is_local_remote:
        # Server-to-Server Sync: Executed remotely via persistent SSH tunnel on remote host
        parts = ['rsync', archive_flag, '-v', compress_flag, dry_flag, '--stats', '--info=progress2' if live else '', delete_flag]
        if use_gitignore:
            parts.append(shlex.quote('--filter=:- .gitignore'))
        for ex in exclude_items:
            if ex.strip():
                parts.append(f"--exclude={shlex.quote(ex.strip())}")
        parts.extend([shlex.quote(src), shlex.quote(dst)])
        rsync_cmd = " ".join([p for p in parts if p])
        if live:
            code, stdout, stderr = ssh_manager.execute(
                server, rsync_cmd, timeout=6 * 3600, cancel_check=cancel_check,
                on_output=lambda chunk, is_err: on_output(chunk))
            if code in (-1, -2) and stderr:
                on_output(('\n' + stderr + '\n').encode())
            return code, '', '', rsync_cmd
        code, stdout, stderr = ssh_manager.execute(server, rsync_cmd, timeout=120 if not is_dry_run else 30)
        return code, stdout or '', stderr or '', rsync_cmd

    # Local-to-Remote / Remote-to-Local: Executed on the host running ShellMan, tunneling to remote server
    if getattr(server, 'is_codespace', False):
        return -1, '', ('Local <-> Remote sync is not available for GitHub Codespaces yet. '
                        'Use a Git deployment, the file manager upload, or sync between folders on the Codespace.'), 'rsync'
    temp_files_to_clean = []
    proc = None
    env = os.environ.copy()
    ssh_opts = f"ssh -p {server.port} -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=15"

    try:
        if server.auth_type == 'key' and server.private_key:
            key_file = tempfile.NamedTemporaryFile(mode='w', delete=False)
            key_file.write(server.private_key)
            if not server.private_key.endswith('\n'):
                key_file.write('\n')
            key_file.flush()
            key_file.close()
            os.chmod(key_file.name, 0o600)
            temp_files_to_clean.append(key_file.name)
            ssh_opts += f" -i {shlex.quote(key_file.name)}"
        elif server.password:
            askpass_file = tempfile.NamedTemporaryFile(mode='w', delete=False)
            askpass_file.write(f"#!/bin/sh\ncat << 'EOF_PASS'\n{server.password}\nEOF_PASS\n")
            askpass_file.flush()
            askpass_file.close()
            os.chmod(askpass_file.name, 0o700)
            temp_files_to_clean.append(askpass_file.name)
            env['SSH_ASKPASS'] = askpass_file.name
            env['SSH_ASKPASS_REQUIRE'] = 'force'
            env['DISPLAY'] = ':0'

        cmd_tokens = ['rsync']
        if archive_flag: cmd_tokens.append(archive_flag)
        cmd_tokens.append('-v')
        if compress_flag: cmd_tokens.append(compress_flag)
        if dry_flag: cmd_tokens.append(dry_flag)
        cmd_tokens.append('--stats')
        if live: cmd_tokens.append('--info=progress2')
        if delete_flag: cmd_tokens.append(delete_flag)
        if use_gitignore:
            cmd_tokens.append('--filter=:- .gitignore')
        for ex in exclude_items:
            if ex.strip():
                cmd_tokens.append(f"--exclude={ex.strip()}")
        cmd_tokens.extend(['-e', ssh_opts, src, dst])

        if live:
            # Live job: read the merged output as it arrives and hand it to on_output.
            proc = subprocess.Popen(cmd_tokens, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                    env=env, start_new_session=True, bufsize=0)
            if on_proc:
                on_proc(proc)
            fd = proc.stdout.fileno()
            killer = threading.Timer(6 * 3600, lambda: _kill_group(proc))
            killer.daemon = True
            killer.start()
            try:
                while True:
                    chunk = os.read(fd, 65536)
                    if not chunk:
                        break
                    on_output(chunk)
                proc.wait()
            finally:
                killer.cancel()
                try: proc.stdout.close()
                except Exception: pass
            code = proc.returncode
            stdout = stderr = ''
        else:
            # Output goes to temp files (not pipes) so a transfer of millions of files cannot fill RAM;
            # only the first part plus the final --stats block are read back.
            with tempfile.TemporaryFile() as out_f, tempfile.TemporaryFile() as err_f:
                proc = subprocess.Popen(
                    cmd_tokens,
                    stdout=out_f,
                    stderr=err_f,
                    env=env,
                    start_new_session=True
                )
                proc.wait(timeout=120 if not is_dry_run else 30)
                code = proc.returncode
                stdout = _read_bounded(out_f)
                stderr = _read_bounded(err_f)

        disp_parts = ['rsync', archive_flag, '-v', compress_flag, dry_flag, '--stats', delete_flag]
        if use_gitignore:
            disp_parts.append(shlex.quote('--filter=:- .gitignore'))
        for ex in exclude_items:
            if ex.strip():
                disp_parts.append(f"--exclude={shlex.quote(ex.strip())}")
        disp_parts.extend([f"-e 'ssh -p {server.port}'", src, dst])
        display_cmd = " ".join([p for p in disp_parts if p])
        return code, stdout or '', stderr or '', display_cmd

    except subprocess.TimeoutExpired:
        if proc:
            proc.kill()
        return -1, '', 'Transfer timed out after sustained operation.', 'rsync'
    except Exception as e:
        return -1, '', str(e), 'rsync'
    finally:
        for fpath in temp_files_to_clean:
            try:
                if os.path.exists(fpath):
                    os.remove(fpath)
            except Exception:
                pass

# ---------------------------------------------------------------------------
# Live sync jobs: the transfer runs in a background thread, the browser polls for new output.
# ---------------------------------------------------------------------------
_JOBS = {}
_JOBS_LOCK = threading.Lock()
_LOG_CAP = 2 * 1024 * 1024
_JOB_KEEP_SECONDS = 3600


class _SyncJob:
    def __init__(self, user_id, server_id):
        self.id = uuid.uuid4().hex
        self.user_id = user_id
        self.server_id = server_id
        self.lock = threading.Lock()
        self.log = bytearray()
        self.dropped = 0          # bytes already trimmed off the front of the log
        self.pending = b''        # incomplete line
        self.last_sep = b''
        self.progress = ''        # latest rsync "--info=progress2" line
        self.done = False
        self.code = None
        self.command = ''
        self.error = None
        self.cancelled = threading.Event()
        self.proc = None
        self.started = time.time()
        self.finished = None

    def feed(self, chunk: bytes):
        with self.lock:
            self.pending += chunk
            while True:
                idx = -1
                for i, b in enumerate(self.pending):
                    if b in (10, 13):
                        idx = i
                        break
                if idx < 0:
                    break
                seg = self.pending[:idx]
                sep = self.pending[idx:idx + 1]
                self.pending = self.pending[idx + 1:]
                text = seg.decode('utf-8', errors='replace')
                if sep == b'\r':
                    if text.strip():
                        self.progress = text.strip()
                else:
                    if not text and self.last_sep == b'\r':
                        self.last_sep = sep
                        continue
                    if text.strip() and 'to-chk=' in text and '%' in text:
                        self.progress = text.strip()   # final progress line: show in the bar, not the log
                    else:
                        self.log += (text + '\n').encode('utf-8')
                self.last_sep = sep
            if len(self.pending) > 65536:     # a "line" this long is not text; flush it
                self.log += self.pending + b'\n'
                self.pending = b''
            if len(self.log) > _LOG_CAP:
                cut = len(self.log) - _LOG_CAP // 2
                del self.log[:cut]
                self.dropped += cut

    def finish(self, code, command, error=None):
        with self.lock:
            if self.pending:
                self.log += self.pending + b'\n'
                self.pending = b''
            self.code = code
            self.command = command
            self.error = error
            self.done = True
            self.finished = time.time()

    def cancel(self):
        self.cancelled.set()
        if self.proc is not None:
            _kill_group(self.proc)

    def snapshot(self, offset):
        with self.lock:
            start = max(offset, self.dropped)
            data = bytes(self.log[start - self.dropped:]).decode('utf-8', errors='replace')
            return {
                'success': True,
                'output': data,
                'offset': self.dropped + len(self.log),
                'progress': self.progress,
                'done': self.done,
                'exit_code': self.code,
                'command': self.command,
                'error': self.error,
                'cancelled': self.cancelled.is_set(),
                'elapsed': int((self.finished or time.time()) - self.started),
            }


def _get_job(job_id):
    me = get_current_user()
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
    if job and me and job.user_id == me.id:
        return job
    return None


def _prune_jobs():
    now = time.time()
    for jid in [k for k, j in _JOBS.items() if j.done and j.finished and now - j.finished > _JOB_KEEP_SECONDS]:
        _JOBS.pop(jid, None)


def _run_job(job, server, src, dst, is_local_remote, opts, excludes):
    try:
        code, _o, _e, cmd = execute_rsync_operation(
            server=server, src=src, dst=dst, is_local_remote=is_local_remote, is_dry_run=False,
            opts=opts, excludes=excludes,
            on_output=job.feed,
            on_proc=lambda p: setattr(job, 'proc', p),
            cancel_check=job.cancelled.is_set,
        )
        if job.cancelled.is_set():
            code = -2
        job.finish(code, cmd, 'Cancelled' if code == -2 else (None if code == 0 else 'rsync exited with code %s' % code))
    except Exception as e:
        job.finish(-1, 'rsync', str(e))


def parse_rsync_stats(stdout: str):
    files_to_sync = []
    lines = (stdout or '').splitlines()
    in_file_list = False
    stats_started = False
    stats_data = {}

    for line in lines:
        line_s = line.strip()
        if not line_s:
            continue
        if 'sending incremental file list' in line_s or 'receiving incremental file list' in line_s:
            in_file_list = True
            continue
        if line_s.startswith('Number of files:'):
            in_file_list = False
            stats_started = True

        if in_file_list:
            if not line_s.endswith('/'):
                files_to_sync.append(line_s)
        elif stats_started:
            if ':' in line_s:
                k, v = line_s.split(':', 1)
                stats_data[k.strip().lower().replace(' ', '_')] = v.strip()

    return files_to_sync, stats_data

_SETUP_FIELDS = {'mode': str, 'direction': str, 'local_path': str, 'remote_path': str, 'src_path': str, 'dst_path': str,
                 'archive': bool, 'compress': bool, 'gitignore': bool, 'delete': bool, 'excludes': str}


def _clean_setup(raw):
    """Keep only the known form fields, with the right types and sane sizes."""
    if not isinstance(raw, dict):
        return None
    out = {}
    for key, typ in _SETUP_FIELDS.items():
        if key not in raw:
            continue
        v = raw[key]
        if typ is bool:
            out[key] = bool(v)
        elif isinstance(v, str):
            out[key] = v[:4000]
    return out


def _setup_rows(server_id):
    me = get_current_user()
    return SyncSetup.query.filter_by(user_id=me.id, server_id=server_id), me


@sync_bp.route('/api/servers/<int:server_id>/sync/setups', methods=['GET'])
@login_required
def sync_setups_get(server_id):
    Server.query.get_or_404(server_id)
    q, _ = _setup_rows(server_id)
    last, named = None, {}
    for row in q.all():
        try:
            val = json.loads(row.data)
        except ValueError:
            continue
        if row.name == '':
            last = val
        else:
            named[row.name] = val
    return jsonify({'success': True, 'last': last, 'named': named})


@sync_bp.route('/api/servers/<int:server_id>/sync/setups', methods=['PUT'])
@login_required
def sync_setups_put(server_id):
    """Save the last-used setup (no name) or a named one."""
    Server.query.get_or_404(server_id)
    body = request.json or {}
    name = (body.get('name') or '').strip()[:80]
    state = _clean_setup(body.get('state'))
    if state is None:
        return jsonify({'success': False, 'error': 'Setup data is missing.'}), 400
    q, me = _setup_rows(server_id)
    row = q.filter_by(name=name).first()
    if not row:
        row = SyncSetup(user_id=me.id, server_id=server_id, name=name, data='{}')
        db.session.add(row)
    row.data = json.dumps(state)
    row.updated_at = datetime.now(timezone.utc)
    db.session.commit()
    return jsonify({'success': True})


@sync_bp.route('/api/servers/<int:server_id>/sync/setups', methods=['DELETE'])
@login_required
def sync_setups_delete(server_id):
    Server.query.get_or_404(server_id)
    name = (request.args.get('name') or '').strip()
    if not name:
        return jsonify({'success': False, 'error': 'Name is required.'}), 400
    q, _ = _setup_rows(server_id)
    q.filter_by(name=name).delete()
    db.session.commit()
    return jsonify({'success': True})


@sync_bp.route('/api/servers/<int:server_id>/sync/preview', methods=['POST'])
@login_required
def rsync_preview(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.json or {}
    sync_mode = data.get('sync_mode', 'server_server')

    if sync_mode == 'local_remote':
        direction = data.get('direction', 'push')
        local_path = sanitize_path(data.get('local_path', ''))
        remote_path = sanitize_path(data.get('remote_path', ''))
        if not local_path or not remote_path:
            return jsonify({'success': False, 'error': 'Both local and remote paths are required.'}), 400
        
        local_path = os.path.expanduser(local_path)
        if direction == 'push':
            src = local_path
            dst = f"{server.username}@{server.host}:{remote_path}"
        else:
            src = f"{server.username}@{server.host}:{remote_path}"
            dst = local_path
        is_local_remote = True
    else:
        src = sanitize_path(data.get('src_path', ''))
        dst = sanitize_path(data.get('dst_path', ''))
        if not src or not dst:
            return jsonify({'success': False, 'error': 'Both source and destination server paths are required.'}), 400
        is_local_remote = False

    code, stdout, stderr, cmd = execute_rsync_operation(
        server=server,
        src=src,
        dst=dst,
        is_local_remote=is_local_remote,
        is_dry_run=True,
        opts=data.get('options', {}),
        excludes=data.get('excludes', [])
    )

    files_to_sync, stats_data = parse_rsync_stats(stdout)
    output = (stdout + "\n" + stderr).strip()

    return jsonify({
        'success': code == 0,
        'command': cmd,
        'files': files_to_sync[:200],
        'total_files_count': len(files_to_sync),
        'stats': stats_data,
        'raw_output': output,
        'exit_code': code,
        'error': stderr if code != 0 else None
    })

@sync_bp.route('/api/servers/<int:server_id>/sync/execute', methods=['POST'])
@login_required
def rsync_execute(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.json or {}
    sync_mode = data.get('sync_mode', 'server_server')

    if sync_mode == 'local_remote':
        direction = data.get('direction', 'push')
        local_path = sanitize_path(data.get('local_path', ''))
        remote_path = sanitize_path(data.get('remote_path', ''))
        if not local_path or not remote_path:
            return jsonify({'success': False, 'error': 'Both local and remote paths are required.'}), 400
        
        local_path = os.path.expanduser(local_path)
        if direction == 'push':
            src = local_path
            dst = f"{server.username}@{server.host}:{remote_path}"
        else:
            src = f"{server.username}@{server.host}:{remote_path}"
            dst = local_path
        is_local_remote = True
    else:
        src = sanitize_path(data.get('src_path', ''))
        dst = sanitize_path(data.get('dst_path', ''))
        if not src or not dst:
            return jsonify({'success': False, 'error': 'Both source and destination server paths are required.'}), 400
        is_local_remote = False

    me = get_current_user()
    job = _SyncJob(me.id if me else None, server_id)
    with _JOBS_LOCK:
        _prune_jobs()
        _JOBS[job.id] = job
    threading.Thread(
        target=_run_job,
        args=(job, server, src, dst, is_local_remote, data.get('options', {}), data.get('excludes', [])),
        daemon=True,
    ).start()
    return jsonify({'success': True, 'job_id': job.id})


@sync_bp.route('/api/sync/jobs/<job_id>', methods=['GET'])
@login_required
def rsync_job_status(job_id):
    job = _get_job(job_id)
    if not job:
        return jsonify({'success': False, 'error': 'Sync job not found (it may have expired).'}), 404
    try:
        offset = max(0, int(request.args.get('offset', 0)))
    except ValueError:
        offset = 0
    return jsonify(job.snapshot(offset))


@sync_bp.route('/api/sync/jobs/<job_id>/cancel', methods=['POST'])
@login_required
def rsync_job_cancel(job_id):
    job = _get_job(job_id)
    if not job:
        return jsonify({'success': False, 'error': 'Sync job not found.'}), 404
    job.cancel()
    return jsonify({'success': True})


@sync_bp.route('/api/sync/local-dirs', methods=['GET'])
@login_required
def list_local_dirs():
    req_path = request.args.get('path', '~').strip()
    if not req_path:
        req_path = '~'
    expanded = os.path.expanduser(req_path)
    full_path = os.path.abspath(expanded)
    if not os.path.exists(full_path):
        full_path = os.path.expanduser('~')
    if not os.path.isdir(full_path):
        full_path = os.path.dirname(full_path)

    try:
        items = []
        with os.scandir(full_path) as entries:
            for entry in entries:
                try:
                    if entry.is_dir(follow_symlinks=False):
                        items.append({
                            'name': entry.name,
                            'path': entry.path,
                            'is_dir': True
                        })
                except (PermissionError, OSError):
                    continue
        
        # Sort folders alphabetically, regular folders first then dot folders
        items.sort(key=lambda x: (x['name'].startswith('.'), x['name'].lower()))
        parent_path = os.path.dirname(full_path)
        return jsonify({
            'success': True,
            'data': {
                'current_path': full_path,
                'parent_path': parent_path if parent_path != full_path else None,
                'items': items
            }
        })
    except PermissionError as e:
        return jsonify({'success': False, 'error': f'Permission denied: {e}'}), 403
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500

@sync_bp.route('/api/sync/local-dirs/create', methods=['POST'])
@login_required
def create_local_dir():
    data = request.json or {}
    path = data.get('path', '').strip()
    if not path:
        return jsonify({'success': False, 'error': 'Path required'}), 400
    expanded = os.path.expanduser(path)
    full_path = os.path.abspath(expanded)
    try:
        os.makedirs(full_path, exist_ok=True)
        return jsonify({'success': True, 'path': full_path})
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 400
