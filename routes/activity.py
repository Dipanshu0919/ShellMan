from flask import Blueprint, jsonify, request
from models.server import Server
from routes.auth_helpers import login_required
from services import archive_jobs, config_versions, job_log
from services.progress_tracker import ProgressTracker
from services.audit import audit

activity_bp = Blueprint('activity', __name__)
BASE = '/api/servers/<int:server_id>/activity'


@activity_bp.get(BASE + '/jobs')
@login_required
def jobs(server_id):
    Server.query.get_or_404(server_id)
    latest = {t['task_id']: t for t in job_log.recent(server_id)}
    latest.update({t['task_id']: t for t in ProgressTracker.live(server_id)})
    return jsonify(items=sorted(latest.values(), key=lambda t: t['start_time'], reverse=True))


@activity_bp.post(BASE + '/jobs/<task_id>/cancel')
@login_required
def cancel_job(server_id, task_id):
    Server.query.get_or_404(server_id)
    if archive_jobs.cancel_queued(server_id, task_id) or ProgressTracker.cancel_job(server_id, task_id):
        return jsonify(success=True)
    return jsonify(error='This job has finished or cannot be cancelled from Jobs.'), 409


@activity_bp.delete(BASE + '/jobs')
@activity_bp.delete(BASE + '/jobs/<task_id>')
@login_required
def remove_jobs(server_id, task_id=None):
    Server.query.get_or_404(server_id)
    return jsonify(removed=job_log.remove(server_id, task_id))


@activity_bp.get(BASE + '/history')
@login_required
def history(server_id):
    Server.query.get_or_404(server_id)
    return jsonify(items=config_versions.list_versions(server_id))


@activity_bp.post(BASE + '/read')
@login_required
def read(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.get_json(silent=True) or {}
    ok, content = config_versions.read(server, data.get('kind'), data.get('name', ''))
    return jsonify(content=content) if ok else (jsonify(error=content), 400)


@activity_bp.post(BASE + '/<action>')
@login_required
def config_action(server_id, action):
    if action not in ('diff', 'apply'):
        return jsonify(error='Unknown action'), 404
    server = Server.query.get_or_404(server_id)
    data = request.get_json(silent=True) or {}
    try:
        kind, name, content = config_versions.proposal(server, data)
    except (ValueError, KeyError, TypeError) as error:
        return jsonify(error=str(error)), 400
    if action == 'apply' and not isinstance(data.get('expected'), str):
        return jsonify(error='Review this change first.'), 400
    ok, result = config_versions.change(server, kind, name, content, data.get('expected'), preview=action == 'diff')
    if not ok:
        return jsonify(error=result), 409
    if action == 'diff':
        return jsonify(result)
    audit('config.restore' if 'version' in data else 'config.save', target=f'{server.name}: {kind}/{name}', ok=True)
    return jsonify(message=result)
