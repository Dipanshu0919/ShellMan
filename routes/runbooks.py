"""Runbooks: buttons the administrator defines. Accounts and teams they are granted to run them without Terminal access."""
import threading
import time
from datetime import datetime, timezone

from flask import Blueprint, jsonify, request

from models import db
from models.runbook import Runbook, RunbookGrant, RunbookRun
from models.server import Server
from models.team_access import Team, TeamMember
from models.user import User
from routes.auth_helpers import get_current_user, login_required
from services.audit import audit
from services.ssh_manager import ssh_manager

runbooks_bp = Blueprint('runbooks', __name__)

MAX_RUNBOOKS = 100
MAX_COMMAND = 4000
MAX_OUTPUT = 20000
_running = {}
_run_lock = threading.Lock()


def _now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _err(msg, code=400):
    return jsonify({'success': False, 'error': msg}), code


def _admin():
    me = get_current_user()
    if not me or not me.is_admin:
        return None, _err('Only an administrator can manage runbooks.', 403)
    return me, None


def _team_ids(user):
    return [m.team_id for m in TeamMember.query.filter_by(user_id=user.id).all()]


def _may_run(user, rb):
    if user.is_admin:
        return True
    if (user.role or '') != 'member' or not rb.enabled:
        return False
    if RunbookGrant.query.filter_by(runbook_id=rb.id, subject_type='user', subject_id=user.id).first():
        return True
    for tid in _team_ids(user):
        if RunbookGrant.query.filter_by(runbook_id=rb.id, subject_type='team', subject_id=tid).first():
            return True
    return False


def _iso(d):
    return d.replace(tzinfo=timezone.utc).isoformat() if d else None


def _last(rb_id, user=None):
    q = RunbookRun.query.filter_by(runbook_id=rb_id)
    if user is not None:
        q = q.filter_by(user_id=user.id)
    r = q.order_by(RunbookRun.id.desc()).first()
    return {'at': _iso(r.started_at), 'ok': bool(r.ok), 'user': r.username, 'exit': r.exit_code} if r else None


def _view(rb, user, servers):
    d = {'id': rb.id, 'name': rb.name, 'description': rb.description or '', 'server_id': rb.server_id,
         'server': servers.get(rb.server_id, '(server removed)'), 'confirm': bool(rb.confirm),
         'enabled': bool(rb.enabled), 'last': _last(rb.id, None if user.is_admin else user), 'running': rb.id in _running}
    if user.is_admin:
        d.update({'command': rb.command, 'timeout': rb.timeout or 60,
                  'grants': [{'type': g.subject_type, 'id': g.subject_id}
                             for g in RunbookGrant.query.filter_by(runbook_id=rb.id).all()]})
    return d


@runbooks_bp.route('/api/runbooks', methods=['GET'])
@login_required
def list_runbooks():
    me = get_current_user()
    servers = {s.id: s.name for s in Server.query.all()}
    rows = Runbook.query.order_by(Runbook.name).all()
    items = [_view(r, me, servers) for r in rows if _may_run(me, r)]
    out = {'success': True, 'runbooks': items, 'can_manage': bool(me.is_admin)}
    if me.is_admin:
        out['servers'] = [{'id': s.id, 'name': s.name} for s in Server.query.order_by(Server.name).all()]
        out['users'] = [{'id': u.id, 'name': u.username} for u in User.query.filter_by(role='member').order_by(User.username).all()]
        out['teams'] = [{'id': t.id, 'name': t.name} for t in Team.query.order_by(Team.name).all()]
    return jsonify(out)


def _fill(rb, data):
    name = (data.get('name') or '').strip()
    command = (data.get('command') or '').replace('\r\n', '\n').strip('\n')
    if not name or len(name) > 80:
        raise ValueError('Give the runbook a name of up to 80 characters.')
    if not command.strip():
        raise ValueError('Enter the command to run.')
    if len(command) > MAX_COMMAND:
        raise ValueError(f'The command is too long (limit {MAX_COMMAND} characters).')
    server = Server.query.get(data.get('server_id'))
    if not server:
        raise ValueError('Choose a server.')
    try:
        timeout = int(data.get('timeout') or 60)
    except (TypeError, ValueError):
        raise ValueError('Timeout must be a number of seconds.')
    if not 5 <= timeout <= 600:
        raise ValueError('Timeout must be between 5 and 600 seconds.')
    grants = data.get('grants') or []
    if not isinstance(grants, list):
        raise ValueError('Grants must be a list.')
    clean = []
    for g in grants:
        t, i = (g or {}).get('type'), (g or {}).get('id')
        if t == 'user' and User.query.filter_by(id=i, role='member').first():
            clean.append(('user', int(i)))
        elif t == 'team' and Team.query.get(i):
            clean.append(('team', int(i)))
        else:
            raise ValueError('A chosen account or team no longer exists.')
    rb.name, rb.command, rb.server_id, rb.timeout = name, command, server.id, timeout
    rb.description = (data.get('description') or '').strip()[:500]
    rb.confirm = bool(data.get('confirm', True))
    rb.enabled = bool(data.get('enabled', True))
    return list(dict.fromkeys(clean))


def _save_grants(rb, clean):
    RunbookGrant.query.filter_by(runbook_id=rb.id).delete()
    for t, i in clean:
        db.session.add(RunbookGrant(runbook_id=rb.id, subject_type=t, subject_id=i))


@runbooks_bp.route('/api/runbooks', methods=['POST'])
@login_required
def create():
    me, bad = _admin()
    if bad:
        return bad
    if Runbook.query.count() >= MAX_RUNBOOKS:
        return _err(f'At most {MAX_RUNBOOKS} runbooks.')
    rb = Runbook(created_by=me.username, created_at=_now(), updated_at=_now())
    try:
        clean = _fill(rb, request.get_json(silent=True) or {})
    except ValueError as e:
        return _err(str(e))
    db.session.add(rb)
    db.session.flush()
    _save_grants(rb, clean)
    db.session.commit()
    audit('runbook.create', target=rb.name, detail=f'server {rb.server_id}, {len(clean)} grant(s)')
    return jsonify({'success': True, 'id': rb.id})


@runbooks_bp.route('/api/runbooks/<int:rb_id>', methods=['PUT'])
@login_required
def update(rb_id):
    _, bad = _admin()
    if bad:
        return bad
    rb = Runbook.query.get_or_404(rb_id)
    try:
        clean = _fill(rb, request.get_json(silent=True) or {})
    except ValueError as e:
        return _err(str(e))
    rb.updated_at = _now()
    _save_grants(rb, clean)
    db.session.commit()
    audit('runbook.update', target=rb.name, detail=f'{len(clean)} grant(s)')
    return jsonify({'success': True})


@runbooks_bp.route('/api/runbooks/<int:rb_id>', methods=['DELETE'])
@login_required
def delete(rb_id):
    _, bad = _admin()
    if bad:
        return bad
    rb = Runbook.query.get_or_404(rb_id)
    name = rb.name
    RunbookGrant.query.filter_by(runbook_id=rb.id).delete()
    db.session.delete(rb)
    db.session.commit()
    audit('runbook.delete', target=name)
    return jsonify({'success': True})


@runbooks_bp.route('/api/runbooks/<int:rb_id>/run', methods=['POST'])
@login_required
def run(rb_id):
    me = get_current_user()
    rb = Runbook.query.get_or_404(rb_id)
    if not _may_run(me, rb):
        return _err('You are not allowed to run this runbook.', 403)
    server = Server.query.get(rb.server_id)
    if not server:
        return _err('The server of this runbook was removed.', 404)
    with _run_lock:
        if rb.id in _running:
            return _err(f'This runbook is already running (started by {_running[rb.id]}).', 409)
        _running[rb.id] = me.username
    t0 = time.time()
    try:
        code, out, err = ssh_manager.execute(server, rb.command, timeout=int(rb.timeout or 60), use_lock=False, strict_timeout=True)
    except Exception as e:
        code, out, err = -1, '', str(e)
    finally:
        with _run_lock:
            _running.pop(rb.id, None)
    text = (out or '') + (('\n' if out and err else '') + err if err else '')
    text = text[:MAX_OUTPUT] + ('\n[output cut]' if len(text) > MAX_OUTPUT else '')
    ok = code == 0
    run_row = RunbookRun(runbook_id=rb.id, runbook_name=rb.name, server_id=server.id, server_name=server.name, user_id=me.id,
                         username=me.username, started_at=_now(), duration_ms=int((time.time() - t0) * 1000), exit_code=code, ok=ok, output=text)
    db.session.add(run_row)
    db.session.commit()
    audit('runbook.run', target=f'{rb.name} on {server.name}', detail=f'exit {code}, {run_row.duration_ms} ms', ok=ok)
    return jsonify({'success': True, 'ok': ok, 'exit': code, 'ms': run_row.duration_ms, 'output': text, 'id': run_row.id})


@runbooks_bp.route('/api/runbooks/<int:rb_id>/runs', methods=['GET'])
@login_required
def runs(rb_id):
    me = get_current_user()
    rb = Runbook.query.get_or_404(rb_id)
    if not _may_run(me, rb):
        return _err('You are not allowed to see this runbook.', 403)
    q = RunbookRun.query.filter_by(runbook_id=rb.id)
    if not me.is_admin:
        q = q.filter_by(user_id=me.id)
    rows = q.order_by(RunbookRun.id.desc()).limit(30).all()
    return jsonify({'success': True, 'runs': [{'id': r.id, 'user': r.username, 'at': _iso(r.started_at), 'ok': bool(r.ok), 'exit': r.exit_code,
                                               'ms': r.duration_ms, 'output': r.output or ''} for r in rows]})


def clear_for_server(server_id):
    for rb in Runbook.query.filter_by(server_id=server_id).all():
        RunbookGrant.query.filter_by(runbook_id=rb.id).delete()
        db.session.delete(rb)


def clear_for_user(user_id):
    RunbookGrant.query.filter_by(subject_type='user', subject_id=user_id).delete()


def clear_for_team(team_id):
    RunbookGrant.query.filter_by(subject_type='team', subject_id=team_id).delete()
