import json
import re

from flask import Blueprint, jsonify, request, session

from models import db
from models.project_workspace import ProjectWorkspace
from models.server import Server
from routes.auth_helpers import login_required
from services.audit import audit

projects_bp = Blueprint('projects', __name__)

ENVS = {'production': '#ef4444', 'staging': '#f59e0b', 'development': '#22c55e', 'custom': '#38bdf8'}
_PATH_OK = re.compile(r"^[\w@%+=:,./~ -]+$")      # no quotes, $, backticks, ; or newlines: these paths reach a shell
_COLOR_OK = re.compile(r'^#[0-9a-fA-F]{6}$')
LIMITS = {'files': 1, 'code': 1, 'terminal': 4, 'logs': 4}
LABELS = {'files': 'File Manager', 'code': 'Code workspace', 'terminal': 'Terminal', 'logs': 'Log file'}


def _path(value, field, required=False):
    value = (value or '').strip()
    if not value:
        if required:
            raise ValueError(f'{field} is required')
        return ''
    if len(value) > 512 or not _PATH_OK.match(value) or '..' in value.split('/'):
        raise ValueError(f'{field} has characters that are not allowed')
    if not value.startswith('/'):
        raise ValueError(f'{field} must be an absolute path that starts with /')
    return value


def _clean(data):
    name = (data.get('name') or '').strip()
    if not name or len(name) > 60:
        raise ValueError('Name is required (60 characters at most)')
    server = db.session.get(Server, data.get('server_id'))
    if server is None:
        raise ValueError('Choose a server')
    env = data.get('env') if data.get('env') in ENVS else 'custom'
    color = data.get('color') or ENVS[env]
    if not _COLOR_OK.match(color):
        raise ValueError('Color must look like #ef4444')
    items = data.get('items')
    if not isinstance(items, list):
        # older clients: project folder, terminal folder, log files
        items = [{'type': 'files', 'path': data.get('root_path')}, {'type': 'terminal', 'path': data.get('terminal_path') or data.get('root_path')}]
        logs = data.get('log_files') or []
        if isinstance(logs, str):
            logs = logs.split('\n')
        items += [{'type': 'logs', 'path': l} for l in logs if str(l).strip()]
    clean = []
    seen = {}
    for it in items:
        kind = (it or {}).get('type')
        if kind not in LIMITS:
            raise ValueError('Unknown window type')
        label = LABELS[kind]
        path = _path(it.get('path'), f'{label} path', required=True)
        seen[kind] = seen.get(kind, 0) + 1
        if seen[kind] > LIMITS[kind]:
            raise ValueError(f'At most {LIMITS[kind]} {label} window' + ('s' if LIMITS[kind] > 1 else ''))
        clean.append({'type': kind, 'path': path})
    if not clean:
        raise ValueError('Add at least one window')
    first_dir = next((i['path'] for i in clean if i['type'] != 'logs'), clean[0]['path'])
    return dict(name=name, server_id=server.id, env=env, color=color.lower(), root_path=first_dir,
                terminal_path='', log_files='', items=json.dumps(clean))


@projects_bp.get('/api/project-workspaces')
@login_required
def list_projects():
    rows = ProjectWorkspace.query.order_by(ProjectWorkspace.name.asc()).all()
    return jsonify({'success': True, 'workspaces': [r.to_dict() for r in rows], 'env_colors': ENVS})


@projects_bp.post('/api/project-workspaces')
@login_required
def create_project():
    try:
        fields = _clean(request.get_json(silent=True) or {})
    except ValueError as e:
        return jsonify({'success': False, 'error': str(e)}), 400
    row = ProjectWorkspace(created_by=session.get('user_id'), **fields)
    db.session.add(row)
    db.session.commit()
    audit('project.save', target=row.name, detail=f"{row.env}, {len(row.item_list())} windows")
    return jsonify({'success': True, 'workspace': row.to_dict()})


@projects_bp.put('/api/project-workspaces/<int:ws_id>')
@login_required
def update_project(ws_id):
    row = ProjectWorkspace.query.get_or_404(ws_id)
    try:
        fields = _clean(request.get_json(silent=True) or {})
    except ValueError as e:
        return jsonify({'success': False, 'error': str(e)}), 400
    for k, v in fields.items():
        setattr(row, k, v)
    db.session.commit()
    audit('project.update', target=row.name, detail=f"{row.env}, {len(row.item_list())} windows")
    return jsonify({'success': True, 'workspace': row.to_dict()})


@projects_bp.delete('/api/project-workspaces/<int:ws_id>')
@login_required
def delete_project(ws_id):
    row = ProjectWorkspace.query.get_or_404(ws_id)
    name = row.name
    db.session.delete(row)
    db.session.commit()
    audit('project.delete', target=name)
    return jsonify({'success': True})
