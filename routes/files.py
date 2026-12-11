from services.ssh_manager import SSHReadBusy
from flask import Blueprint, request, jsonify, Response, redirect, url_for, stream_with_context, session
from models.server import Server
from routes.auth_helpers import login_required
from services.audit import audit
from services.sftp import SFTPService
from services import archive_jobs, fastdl, file_preferences
from services.progress_tracker import ProgressTracker
import time
import json
import os
import mimetypes

files_bp = Blueprint('files', __name__)

@files_bp.route('/files')
@login_required
def index():
    server_id = request.args.get('server_id', type=int)
    path = request.args.get('path', '')
    return redirect(url_for('dashboard.index', server_id=server_id, app='files', path=path))

_PREFERENCES = '/api/servers/<int:server_id>/files/preferences'


def _preference_path(value, *, home_allowed=True):
    return (isinstance(value, str) and 0 < len(value) <= 4096 and '\0' not in value
            and (value.startswith('/') or (home_allowed and (value == '~' or value.startswith('~/')))))


@files_bp.get(_PREFERENCES)
@login_required
def get_file_preferences(server_id):
    Server.query.get_or_404(server_id)
    return jsonify(file_preferences.get(session['user_id'], server_id))


@files_bp.post(_PREFERENCES + '/import')
@login_required
def import_file_preferences(server_id):
    Server.query.get_or_404(server_id)
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or not isinstance(data.get('favorites'), list):
        return jsonify(error='Invalid File Manager preferences.'), 400
    favorites = []
    for item in data['favorites']:
        if not isinstance(item, dict) or not _preference_path(item.get('path')):
            continue
        name = item.get('name')
        if isinstance(name, str) and name.strip():
            favorites.append((item['path'], name.strip()[:120]))
    last = data.get('last_directory')
    uid = session['user_id']
    file_preferences.import_browser_preferences(uid, server_id,
        last if _preference_path(last, home_allowed=False) else None, favorites)
    return jsonify(file_preferences.get(uid, server_id))


@files_bp.put(_PREFERENCES + '/last-directory')
@login_required
def save_last_directory(server_id):
    Server.query.get_or_404(server_id)
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or not _preference_path(data.get('path'), home_allowed=False):
        return jsonify(error='Invalid directory path.'), 400
    uid = session['user_id']
    file_preferences.set_last(uid, server_id, data['path'], only_if_missing=data.get('only_if_missing') is True)
    return jsonify(last_directory=file_preferences.get(uid, server_id)['last_directory'])


@files_bp.route(_PREFERENCES + '/favorites', methods=['POST', 'DELETE'])
@login_required
def change_file_favorite(server_id):
    Server.query.get_or_404(server_id)
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or not _preference_path(data.get('path')):
        return jsonify(error='Invalid favorite path.'), 400
    uid = session['user_id']
    if request.method == 'DELETE':
        file_preferences.remove_favorite(uid, server_id, data['path'])
    else:
        name = data.get('name')
        if not isinstance(name, str) or not name.strip():
            return jsonify(error='Enter a favorite label.'), 400
        if not file_preferences.add_favorite(uid, server_id, data['path'], name.strip()[:120]):
            return jsonify(error='That location is already in Favorites.'), 409
    return jsonify(favorites=file_preferences.get(uid, server_id)['favorites'])


@files_bp.route('/api/servers/<int:server_id>/files/list')
@login_required
def list_files(server_id):
    server = Server.query.get_or_404(server_id)
    path = request.args.get('path', '/')
    ok, res = SFTPService.list_dir(server, path)
    if isinstance(res, SSHReadBusy):
        return jsonify({'success': False, 'busy': True, 'error': str(res)}), 503, {'Retry-After': '1'}
    if not ok:
        return jsonify({'success': False, 'error': res}), 400
    return jsonify({'success': True, 'data': res})

@files_bp.route('/api/servers/<int:server_id>/files/stat')
@login_required
def stat_file(server_id):
    server = Server.query.get_or_404(server_id)
    path = request.args.get('path')
    if not path:
        return jsonify({'success': False, 'error': 'Path required'}), 400
    ok, res = SFTPService.stat_item(server, path)
    if not ok:
        return jsonify({'success': False, 'error': res}), 400
    return jsonify({'success': True, 'data': res})

@files_bp.route('/api/servers/<int:server_id>/files/search')
@login_required
def search_files(server_id):
    server = Server.query.get_or_404(server_id)
    path = request.args.get('path', '/')
    query = request.args.get('q', '').strip()
    if not query:
        return jsonify({'success': False, 'error': 'Query required'}), 400
    ok, res = SFTPService.search_files(server, path, query)
    if not ok:
        return jsonify({'success': False, 'error': res}), 400
    return jsonify({'success': True, 'results': res})

@files_bp.route('/api/servers/<int:server_id>/files/read')
@login_required
def read_file(server_id):
    server = Server.query.get_or_404(server_id)
    path = request.args.get('path')
    if not path:
        return jsonify({'success': False, 'error': 'Path required'}), 400
    ok, res = SFTPService.read_file(server, path)
    if not ok:
        return jsonify({'success': False, 'error': res}), 400
    return jsonify({'success': True, 'data': res})

@files_bp.route('/api/servers/<int:server_id>/files/save', methods=['POST'])
@login_required
def save_file(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.json or {}
    path = data.get('path')
    content = data.get('content', '')
    if not path:
        return jsonify({'success': False, 'error': 'Path required'}), 400
    ok, msg = SFTPService.write_file(server, path, content)
    if not ok:
        return jsonify({'success': False, 'error': msg}), 400
    return jsonify({'success': True, 'message': msg})

@files_bp.route('/api/servers/<int:server_id>/files/create', methods=['POST'])
@login_required
def create_item(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.json or {}
    path = data.get('path')
    item_type = data.get('type', 'file')
    if not path:
        return jsonify({'success': False, 'error': 'Path required'}), 400
    if item_type == 'dir':
        ok, msg = SFTPService.create_dir(server, path)
    else:
        ok, msg = SFTPService.create_file(server, path)
    if not ok:
        return jsonify({'success': False, 'error': msg}), 400
    return jsonify({'success': True, 'message': msg})

@files_bp.route('/api/servers/<int:server_id>/files/rename', methods=['POST'])
@login_required
def rename_item(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.json or {}
    old_path = data.get('old_path')
    new_path = data.get('new_path')
    if not old_path or not new_path:
        return jsonify({'success': False, 'error': 'Old and new paths required'}), 400
    ok, msg = SFTPService.rename(server, old_path, new_path)
    if not ok:
        return jsonify({'success': False, 'error': msg}), 400
    return jsonify({'success': True, 'message': msg})

@files_bp.route('/api/servers/<int:server_id>/files/delete', methods=['POST'])
@login_required
def delete_item(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.json or {}
    path = data.get('path')
    is_dir = data.get('is_dir', False)
    if not path:
        return jsonify({'success': False, 'error': 'Path required'}), 400
    ok, msg = SFTPService.delete(server, path, is_dir=is_dir)
    audit('file.delete', target=f"{server.name}:{path}", detail='' if ok else msg, ok=ok)
    if not ok:
        return jsonify({'success': False, 'error': msg}), 400
    return jsonify({'success': True, 'message': msg})

@files_bp.route('/api/servers/<int:server_id>/files/batch-delete', methods=['POST'])
@login_required
def batch_delete(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.json or {}
    paths = data.get('paths', [])
    if not paths or not isinstance(paths, list):
        return jsonify({'success': False, 'error': 'No items specified for deletion'}), 400
    ok, msg = SFTPService.delete_multiple(server, paths)
    audit('file.delete', target=f"{server.name}: {len(paths)} item(s)", detail=', '.join(str(x) for x in paths[:10]) + (' ...' if len(paths) > 10 else ''), ok=ok)
    if not ok:
        return jsonify({'success': False, 'error': msg}), 400
    return jsonify({'success': True, 'message': msg})

@files_bp.route('/api/servers/<int:server_id>/files/batch-move', methods=['POST'])
@login_required
def batch_move(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.json or {}
    paths = data.get('paths', [])
    dest_dir = data.get('dest_dir')
    task_id = data.get('task_id')
    if not paths or not dest_dir:
        return jsonify({'success': False, 'error': 'Paths and destination directory are required'}), 400
    ok, msg = SFTPService.move_multiple(server, paths, dest_dir, task_id=task_id)
    if not ok:
        return jsonify({'success': False, 'error': msg}), 400
    return jsonify({'success': True, 'message': msg})

@files_bp.route('/api/servers/<int:server_id>/files/batch-copy', methods=['POST'])
@login_required
def batch_copy(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.json or {}
    paths = data.get('paths', [])
    dest_dir = data.get('dest_dir')
    task_id = data.get('task_id')
    if not paths or not dest_dir:
        return jsonify({'success': False, 'error': 'Paths and destination directory are required'}), 400
    ok, msg = SFTPService.copy_multiple(server, paths, dest_dir, task_id=task_id)
    if not ok:
        return jsonify({'success': False, 'error': msg}), 400
    return jsonify({'success': True, 'message': msg})

@files_bp.route('/api/servers/<int:server_id>/files/batch-chmod', methods=['POST'])
@login_required
def batch_chmod(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.json or {}
    paths = data.get('paths', [])
    mode = data.get('mode')
    recursive = data.get('recursive', False)
    if not paths or not mode:
        return jsonify({'success': False, 'error': 'Paths and permission mode are required'}), 400
    ok, msg = SFTPService.chmod_multiple(server, paths, mode, recursive=recursive)
    if not ok:
        return jsonify({'success': False, 'error': msg}), 400
    return jsonify({'success': True, 'message': msg})

def _enqueue_archive(server_id, kind, label, destination, args, **kwargs):
    task_id = archive_jobs.enqueue(server_id, kind, label, destination, args, kwargs)
    if not task_id:
        return jsonify(success=False, error='The archive queue is full. Wait for a job to finish or cancel a queued job.'), 429
    return jsonify(success=True, task_id=task_id), 202


@files_bp.route('/api/servers/<int:server_id>/files/batch-archive', methods=['POST'])
@login_required
def batch_archive(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.json or {}
    paths = data.get('paths', [])
    dest_dir = data.get('dest_dir')
    archive_name = data.get('archive_name')
    task_id = data.get('task_id')
    exclude = data.get('exclude') or []
    use_gitignore = bool(data.get('use_gitignore'))
    if not isinstance(exclude, list):
        return jsonify({'success': False, 'error': 'exclude must be a list'}), 400
    if (not isinstance(paths, list) or not paths
            or not all(isinstance(path, str) and path.strip() and '\0' not in path for path in paths)
            or not isinstance(dest_dir, str) or not dest_dir.strip() or '\0' in dest_dir):
        return jsonify(success=False, error='Paths and destination directory are required'), 400
    if data.get('background') is True:
        if (not isinstance(archive_name, str) or archive_name.strip() in ('', '.', '..')
                or '/' in archive_name or '\0' in archive_name):
            return jsonify(success=False, error='Enter a filename without a folder path.'), 400
        return _enqueue_archive(server_id, 'compress', f'Compressing {archive_name}', dest_dir,
                                (paths, dest_dir, archive_name), exclude=exclude, use_gitignore=use_gitignore)
    ok, msg = SFTPService.archive_multiple(server, paths, dest_dir, archive_name, task_id=task_id,
                                           exclude=exclude, use_gitignore=use_gitignore)
    if not ok:
        return jsonify({'success': False, 'error': msg}), 400
    return jsonify({'success': True, 'message': msg})

@files_bp.route('/api/servers/<int:server_id>/files/archive-options', methods=['POST'])
@login_required
def archive_options(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.json or {}
    paths = data.get('paths', [])
    ok, res = SFTPService.archive_options(server, paths, cancel_id=request.headers.get('X-Request-Id') or data.get('request_id'))
    if not ok:
        return jsonify({'success': False, 'error': res}), 400
    return jsonify({'success': True, **res})

@files_bp.route('/api/servers/<int:server_id>/files/archive-gitignore', methods=['POST'])
@login_required
def archive_gitignore(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.json or {}
    ok, res = SFTPService.archive_gitignore(server, data.get('paths', []), data.get('rels', []),
                                            cancel_id=request.headers.get('X-Request-Id') or data.get('request_id'))
    if not ok:
        return jsonify({'success': False, 'error': res}), 400
    return jsonify({'success': True, **res})

@files_bp.route('/api/servers/<int:server_id>/files/extract', methods=['POST'])
@login_required
def extract_archive(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.json or {}
    archive_path = data.get('archive_path')
    dest_dir = data.get('dest_dir')
    if (not isinstance(archive_path, str) or not archive_path.strip() or '\0' in archive_path
            or (dest_dir is not None and (not isinstance(dest_dir, str) or '\0' in dest_dir))):
        return jsonify(success=False, error='Archive path and destination must be valid'), 400
    if data.get('background') is True:
        return _enqueue_archive(server_id, 'extract', f'Extracting {os.path.basename(archive_path)}',
                                dest_dir or os.path.dirname(archive_path) or '/',
                                (archive_path, dest_dir))
    ok, msg = SFTPService.extract_archive(server, archive_path, dest_dir, task_id=data.get('task_id'))
    if not ok:
        return jsonify({'success': False, 'error': msg}), 400
    return jsonify({'success': True, 'message': msg})

# ─────────────────────────────────────────────────────────────
# ★ REAL PROGRESS: SSE endpoint used by all frontend operations
# ─────────────────────────────────────────────────────────────
@files_bp.route('/api/tasks/<task_id>/cancel', methods=['POST'])
@login_required
def cancel_task(task_id):
    ProgressTracker.request_cancel(task_id)
    return jsonify({'success': True})

@files_bp.route('/api/tasks/<task_id>/progress')
@login_required
def stream_task_progress(task_id):
    """
    Real-time SSE endpoint streaming byte-accurate progress for
    uploads, copies, moves, archives, and any other tracked task.
    """
    if request.args.get('snapshot') == '1':
        task = ProgressTracker.get(task_id)
        if task and not task.get('background') and task['status'] in ('done', 'error', 'cancelled'):
            ProgressTracker.cleanup(task_id)
        return jsonify(task or {'status': 'waiting'})

    def event_generator():
        last_payload = None
        start_time = time.time()

        while True:
            # Safety: hard 10 minute timeout per stream
            if time.time() - start_time > 600:
                break

            task = ProgressTracker.get(task_id)
            if task:
                current_payload = json.dumps(task)
                if current_payload != last_payload:
                    yield f"data: {current_payload}\n\n"
                    last_payload = current_payload

                if task['status'] in ('done', 'error', 'cancelled'):
                    if not task.get('background'):
                        ProgressTracker.cleanup(task_id)
                    break
            else:
                yield f"data: {json.dumps({'status': 'waiting', 'transferred': 0, 'total': 0})}\n\n"

            time.sleep(0.15)

    return Response(event_generator(), mimetype='text/event-stream')

@files_bp.route('/api/servers/<int:server_id>/files/transfer', methods=['POST'])
@login_required
def transfer_to_server(server_id):
    """Copy files/folders from this server straight to another server (relayed, multi-connection). Returns at once;
    progress is on /api/tasks/<task_id>/progress."""
    from services import s2s
    src = Server.query.get_or_404(server_id)
    data = request.get_json(silent=True) or {}
    dst_id = data.get('dest_server_id')
    paths = [p for p in (data.get('paths') or []) if isinstance(p, str) and p.strip()]
    dest_dir = (data.get('dest_dir') or '~').strip() or '~'
    overwrite = bool(data.get('overwrite', True))
    if not dst_id or not paths:
        return jsonify({'success': False, 'error': 'Destination server and at least one path required'}), 400
    dst = Server.query.get(int(dst_id))
    if not dst:
        return jsonify({'success': False, 'error': 'Destination server not found'}), 404
    from services import access
    from routes.auth_helpers import get_current_user
    if not access.can(get_current_user(), dst.id, 'files'):
        return jsonify({'success': False, 'error': 'You do not have File Manager access on the destination server.'}), 403
    task_id = data.get('task_id') or ProgressTracker.generate_id()
    s2s.start(src, dst, paths, dest_dir, task_id, overwrite)
    audit('file.transfer', f'{src.name} -> {dst.name}:{dest_dir}', f'{len(paths)} item(s): ' + ', '.join(paths[:5]))
    return jsonify({'success': True, 'task_id': task_id})

@files_bp.route('/api/servers/<int:server_id>/files/upload/init', methods=['POST'])
@login_required
def upload_init(server_id):
    """Start a parallel chunked upload of one big file (see services/chunk_upload.py)."""
    from services import chunk_upload
    server = Server.query.get_or_404(server_id)
    d = request.get_json(silent=True) or {}
    try:
        uid, count = chunk_upload.init(server, d.get('dest_dir') or '~', d.get('path') or '', d.get('size', 0),
                                       d.get('chunk_size', 8 * 1024 * 1024), bool(d.get('overwrite', True)))
    except chunk_upload.UploadError as e:
        return jsonify({'success': False, 'error': str(e)}), 400
    except Exception as e:
        return jsonify({'success': False, 'error': f'Cannot start upload: {e}'}), 500
    return jsonify({'success': True, 'upload_id': uid, 'chunks': count})

@files_bp.route('/api/servers/<int:server_id>/files/upload/chunk', methods=['POST'])
@login_required
def upload_chunk(server_id):
    from services import chunk_upload
    try:
        chunk_upload.write_chunk(request.args.get('upload_id', ''), request.args.get('index', -1, type=int), request.get_data())
    except chunk_upload.UploadError as e:
        return jsonify({'success': False, 'error': str(e)}), 400
    except Exception as e:
        return jsonify({'success': False, 'error': f'Chunk failed: {e}'}), 500
    return jsonify({'success': True})

@files_bp.route('/api/servers/<int:server_id>/files/upload/finish', methods=['POST'])
@login_required
def upload_finish(server_id):
    from services import chunk_upload
    server = Server.query.get_or_404(server_id)
    d = request.get_json(silent=True) or {}
    try:
        path, size = chunk_upload.finish(d.get('upload_id', ''))
    except chunk_upload.UploadError as e:
        return jsonify({'success': False, 'error': str(e)}), 400
    except Exception as e:
        return jsonify({'success': False, 'error': f'Finish failed: {e}'}), 500
    audit('file.upload', f'{server.name}:{path}', f'{size} bytes (parallel)')
    return jsonify({'success': True, 'path': path, 'size': size})

@files_bp.route('/api/servers/<int:server_id>/files/upload/abort', methods=['POST'])
@login_required
def upload_abort(server_id):
    from services import chunk_upload
    d = request.get_json(silent=True) or {}
    chunk_upload.abort(d.get('upload_id', ''))
    return jsonify({'success': True})

@files_bp.route('/api/servers/<int:server_id>/files/upload', methods=['POST'])
@login_required
def upload_file(server_id):
    server = Server.query.get_or_404(server_id)
    dest_dir = request.form.get('dest_dir', '/')
    overwrite = request.form.get('overwrite', 'true').lower() in ('true', '1', 'yes')
    task_id = request.form.get('task_id')

    uploaded_files = request.files.getlist('files')
    if not uploaded_files and 'file' in request.files:
        uploaded_files = [request.files['file']]

    uploaded_files = [f for f in uploaded_files if f and f.filename]
    if not uploaded_files:
        return jsonify({'success': False, 'error': 'No files selected for upload'}), 400

    relative_paths = request.form.getlist('relative_paths')
    files_data = []
    for index, file in enumerate(uploaded_files):
        rel = relative_paths[index] if (relative_paths and index < len(relative_paths) and relative_paths[index]) else file.filename
        files_data.append((rel, file.stream))

    ok, uploaded_count, errors = SFTPService.upload_batch(
        server,
        dest_dir,
        files_data,
        overwrite=overwrite,
        task_id=task_id
    )

    if not ok and uploaded_count == 0:
        return jsonify({
            'success': False,
            'error': f"Upload failed: {'; '.join(errors[:5])}"
        }), 400

    return jsonify({
        'success': True,
        'message': f"Successfully uploaded {uploaded_count}/{len(files_data)} file(s)",
        'uploaded_count': uploaded_count,
        'errors': errors[:5] if errors else []
    })

# Types Python's mimetypes may not know (or maps wrongly) on a minimal host.
_EXTRA_MIME = {
    '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
    '.ogv': 'video/ogg', '.avi': 'video/x-msvideo', '.3gp': 'video/3gpp',
    '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.wav': 'audio/wav',
    '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.weba': 'audio/webm',
    '.avif': 'image/avif', '.webp': 'image/webp', '.heic': 'image/heic', '.heif': 'image/heif',
    '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.bmp': 'image/bmp', '.tif': 'image/tiff', '.tiff': 'image/tiff',
    '.apng': 'image/apng', '.jfif': 'image/jpeg', '.jxl': 'image/jxl',
}

# Everything served by /view runs in a sandbox with no scripts: an SVG or HTML file that sits on a
# managed server must never execute in ShellMan's origin when opened directly.
_VIEW_CSP = "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox"


def _parse_range(header, size):
    """Parse a single 'bytes=a-b' range. Returns (start, end) inclusive, None for no range, False if unsatisfiable."""
    if not header or not header.startswith('bytes=') or size <= 0:
        return None
    spec = header[6:].split(',')[0].strip()
    if '-' not in spec:
        return None
    a, b = spec.split('-', 1)
    try:
        if a == '':                       # suffix range: last N bytes
            n = int(b)
            if n <= 0:
                return False
            return (max(0, size - n), size - 1)
        start = int(a)
        end = int(b) if b != '' else size - 1
    except ValueError:
        return None
    if start >= size or start > end:
        return False
    return (start, min(end, size - 1))


@files_bp.route('/api/servers/<int:server_id>/files/download')
@files_bp.route('/api/servers/<int:server_id>/files/view')
@login_required
def download_file(server_id):
    server = Server.query.get_or_404(server_id)
    path = request.args.get('path')
    if not path:
        return "Path required", 400

    try:
        remote_file = SFTPService.download_file(server, path)
        attr = remote_file.stat()
        file_size = attr.st_size

        filename = os.path.basename(path)
        ext = os.path.splitext(filename)[1].lower()
        mime = _EXTRA_MIME.get(ext) or mimetypes.guess_type(filename)[0] or "application/octet-stream"
        is_view = request.args.get('inline') == '1' or request.path.endswith('/view')
        disposition = "inline" if is_view else f"attachment; filename=\"{filename}\""

        rng = _parse_range(request.headers.get('Range'), file_size)
        if rng is False:
            try:
                remote_file.close()
            except Exception:
                pass
            return Response(status=416, headers={"Content-Range": f"bytes */{file_size}"})
        start, end = rng if rng else (0, max(file_size - 1, 0))
        length = (end - start + 1) if file_size else 0

        # Big downloads: several SSH connections at once (like aria2c). Previews / media seeking keep one connection.
        use_fast = (not is_view) and length >= fastdl.MIN_FAST and fastdl.max_connections(server) > 1
        if use_fast:
            try:
                remote_file.close()
            except Exception:
                pass

        def generate():
            if use_fast:
                yield from fastdl.stream(server, SFTPService._normalize_path(path, server), start, length)
                return
            try:
                remote_file.seek(start)
                # read ahead: many requests in flight instead of one round trip per 32 KB (capped so memory stays small)
                remote_file.prefetch(min(start + length, start + 32 * 1024 * 1024))
                left = length
                while left > 0:
                    chunk = remote_file.read(min(1048576, left))
                    if not chunk:
                        break
                    left -= len(chunk)
                    yield chunk
            finally:
                try:
                    remote_file.close()
                except Exception:
                    pass

        headers = {
            "Content-Disposition": disposition,
            "Content-Length": str(length),   # enables the native browser download bar
            "Accept-Ranges": "bytes",        # lets <video>/<audio> seek
            "X-Content-Type-Options": "nosniff",
        }
        if is_view:
            headers["Content-Security-Policy"] = _VIEW_CSP
        if rng:
            headers["Content-Range"] = f"bytes {start}-{end}/{file_size}"
        return Response(stream_with_context(generate()), status=206 if rng else 200, mimetype=mime, headers=headers)
    except Exception as e:
        return f"Download failed: {str(e)}", 400
