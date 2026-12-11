"""Team Access: teams, per-server app rules, and access requests. Administrators manage; members ask."""
from datetime import datetime, timedelta, timezone

from flask import Blueprint, jsonify, request

from models import db
from models.server import Server
from models.team_access import AccessGrant, AccessRequest, Team, TeamMember
from models.user import User
from routes.auth_helpers import get_current_user, login_required
from services import access
from services.audit import audit

access_bp = Blueprint('access', __name__)
MAX_NOTE = 300


def _admin():
    me = get_current_user()
    if not me or not me.is_admin:
        return None, (jsonify({'success': False, 'error': 'Only an administrator can manage access.'}), 403)
    return me, None


def _err(msg, code=400):
    return jsonify({'success': False, 'error': msg}), code


def _now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _clean_apps(raw):
    if not isinstance(raw, list) or not raw:
        raise ValueError('Choose at least one app')
    if '*' in raw:
        return ['*']
    bad = [a for a in raw if a not in access.GRANTABLE]
    if bad:
        raise ValueError('Unknown app: ' + str(bad[0])[:40])
    return [a for a in access.GRANTABLE if a in raw]


def _expiry(hours):
    if hours in (None, '', 0, '0'):
        return None
    try:
        h = float(hours)
    except (TypeError, ValueError):
        raise ValueError('Duration must be a number of hours')
    if h <= 0 or h > 24 * 365:
        raise ValueError('Duration must be between 1 hour and 1 year')
    return _now() + timedelta(hours=h)


def _req_dict(r, users, servers):
    u = users.get(r.user_id)
    s = servers.get(r.server_id)
    return {'id': r.id, 'user_id': r.user_id, 'username': u.username if u else '(deleted)', 'server_id': r.server_id,
            'server': s.name if s else '(deleted)', 'app_id': r.app_id, 'note': r.note or '', 'status': r.status,
            'decided_by': r.decided_by or '', 'decision_note': r.decision_note or '',
            'created_at': r.created_at.isoformat() + 'Z' if r.created_at else None,
            'decided_at': r.decided_at.isoformat() + 'Z' if r.decided_at else None}


# ── for every signed-in user ────────────────────────────────────────────────────

@access_bp.get('/api/access/me')
@login_required
def my_access():
    me = get_current_user()
    sid = request.args.get('server_id', type=int)
    info = access.access_info(me, sid)
    if info is None:
        return jsonify({'success': True, 'role': me.role, 'admin': True, 'allowed': ['*'], 'admin_only': [], 'pending': []})
    return jsonify({'success': True, 'admin': False, **info})


@access_bp.get('/api/access/requests')
@login_required
def list_requests():
    me = get_current_user()
    q = AccessRequest.query
    if not me.is_admin:
        q = q.filter_by(user_id=me.id)
    elif request.args.get('status') in ('pending', 'approved', 'denied'):
        q = q.filter_by(status=request.args['status'])
    rows = q.order_by(AccessRequest.id.desc()).limit(200).all() if hasattr(q, 'limit') else q.order_by(AccessRequest.id.desc()).all()[:200]
    users = {u.id: u for u in User.query.all()}
    servers = {s.id: s for s in Server.query.all()}
    return jsonify({'success': True, 'requests': [_req_dict(r, users, servers) for r in rows]})


@access_bp.post('/api/access/requests')
@login_required
def create_request():
    me = get_current_user()
    d = request.get_json(silent=True) or {}
    app_id = str(d.get('app_id') or '')
    sid = d.get('server_id')
    if app_id not in access.GRANTABLE:
        return _err('That app cannot be requested. Only an administrator can use it.')
    server = db.session.get(Server, sid) if isinstance(sid, int) else None
    if server is None or (access.is_member(me) and server.id not in (access.visible_server_ids(me) or set())):
        return _err('Unknown server.')
    if access.can(me, server.id, app_id):
        return _err('You already have access to this app on this server.')
    if AccessRequest.query.filter_by(user_id=me.id, server_id=server.id, app_id=app_id, status='pending').first():
        return _err('You already asked for this. An administrator will answer soon.')
    note = str(d.get('note') or '').strip()[:MAX_NOTE]
    r = AccessRequest(user_id=me.id, server_id=server.id, app_id=app_id, note=note)
    db.session.add(r)
    db.session.commit()
    audit('access.request', target=me.username, detail=f'{app_id} on {server.name}')
    return jsonify({'success': True, 'id': r.id})


# ── administrators ──────────────────────────────────────────────────────────────

@access_bp.get('/api/access/overview')
@login_required
def overview():
    me, err = _admin()
    if err:
        return err
    users = User.query.order_by(User.id).all()
    teams = Team.query.order_by(Team.name).all()
    members = {}
    for m in TeamMember.query.all():
        members.setdefault(m.team_id, []).append(m.user_id)
    return jsonify({
        'success': True,
        'users': [{'id': u.id, 'username': u.username, 'role': u.role} for u in users],
        'teams': [{'id': t.id, 'name': t.name, 'members': members.get(t.id, [])} for t in teams],
        'servers': [{'id': s.id, 'name': s.name} for s in Server.query.order_by(Server.name).all()],
        'grants': [g.to_dict() for g in AccessGrant.query.order_by(AccessGrant.id).all()],
        'grantable': access.GRANTABLE,
        'pending': AccessRequest.query.filter_by(status='pending').count(),
    })


@access_bp.get('/api/access/pending-count')
@login_required
def pending_count():
    me, err = _admin()
    if err:
        return err
    return jsonify({'success': True, 'pending': AccessRequest.query.filter_by(status='pending').count()})


def _team_payload():
    d = request.get_json(silent=True) or {}
    name = str(d.get('name') or '').strip()
    if not name or len(name) > 60:
        raise ValueError('Team name is required (60 characters at most)')
    ids = d.get('members') or []
    if not isinstance(ids, list):
        raise ValueError('Members must be a list')
    valid = {u.id for u in User.query.filter_by(role='member').all()}
    return name, [i for i in dict.fromkeys(ids) if i in valid]


@access_bp.post('/api/access/teams')
@login_required
def create_team():
    me, err = _admin()
    if err:
        return err
    try:
        name, ids = _team_payload()
    except ValueError as e:
        return _err(str(e))
    if Team.query.filter(Team.name == name).first():
        return _err('A team with that name already exists.')
    t = Team(name=name)
    db.session.add(t)
    db.session.commit()
    for uid in ids:
        db.session.add(TeamMember(team_id=t.id, user_id=uid))
    db.session.commit()
    audit('access.team_create', target=name, detail=f'{len(ids)} members')
    return jsonify({'success': True, 'id': t.id})


@access_bp.put('/api/access/teams/<int:team_id>')
@login_required
def update_team(team_id):
    me, err = _admin()
    if err:
        return err
    t = Team.query.get_or_404(team_id)
    try:
        name, ids = _team_payload()
    except ValueError as e:
        return _err(str(e))
    other = Team.query.filter(Team.name == name).first()
    if other and other.id != t.id:
        return _err('A team with that name already exists.')
    t.name = name
    TeamMember.query.filter_by(team_id=t.id).delete()
    for uid in ids:
        db.session.add(TeamMember(team_id=t.id, user_id=uid))
    db.session.commit()
    audit('access.team_update', target=name, detail=f'{len(ids)} members')
    return jsonify({'success': True})


@access_bp.delete('/api/access/teams/<int:team_id>')
@login_required
def delete_team(team_id):
    me, err = _admin()
    if err:
        return err
    t = Team.query.get_or_404(team_id)
    name = t.name
    TeamMember.query.filter_by(team_id=t.id).delete()
    AccessGrant.query.filter_by(subject_type='team', subject_id=t.id).delete()
    try:
        from routes import runbooks as _rb, scratchpad as _sp
        _rb.clear_for_team(t.id)
        _sp.clear_for_team(t.id)
    except Exception:
        pass
    db.session.delete(t)
    db.session.commit()
    audit('access.team_delete', target=name)
    return jsonify({'success': True})


def _grant_fields(d):
    stype = d.get('subject_type')
    if stype not in ('user', 'team'):
        raise ValueError('Choose a member or a team')
    sid = d.get('subject_id')
    if stype == 'user':
        u = db.session.get(User, sid) if isinstance(sid, int) else None
        if u is None or u.role != 'member':
            raise ValueError('Rules are for member accounts (role "Member")')
        label = u.username
    else:
        t = db.session.get(Team, sid) if isinstance(sid, int) else None
        if t is None:
            raise ValueError('Unknown team')
        label = 'team ' + t.name
    srv = db.session.get(Server, d.get('server_id')) if isinstance(d.get('server_id'), int) else None
    if srv is None:
        raise ValueError('Choose a server')
    import json
    return dict(subject_type=stype, subject_id=sid, server_id=srv.id, apps=json.dumps(_clean_apps(d.get('apps'))),
                expires_at=_expiry(d.get('expires_hours'))), f'{label} on {srv.name}'


@access_bp.post('/api/access/grants')
@login_required
def create_grant():
    me, err = _admin()
    if err:
        return err
    try:
        fields, label = _grant_fields(request.get_json(silent=True) or {})
    except ValueError as e:
        return _err(str(e))
    row = AccessGrant.query.filter_by(subject_type=fields['subject_type'], subject_id=fields['subject_id'], server_id=fields['server_id']).first()
    if row:
        return _err('That person or team already has a rule for this server. Edit it instead.')
    row = AccessGrant(created_by=me.username, **fields)
    db.session.add(row)
    db.session.commit()
    audit('access.grant', target=label, detail=row.apps)
    return jsonify({'success': True, 'grant': row.to_dict()})


@access_bp.put('/api/access/grants/<int:grant_id>')
@login_required
def update_grant(grant_id):
    me, err = _admin()
    if err:
        return err
    row = AccessGrant.query.get_or_404(grant_id)
    d = request.get_json(silent=True) or {}
    d.setdefault('subject_type', row.subject_type)
    d.setdefault('subject_id', row.subject_id)
    d.setdefault('server_id', row.server_id)
    try:
        fields, label = _grant_fields(d)
    except ValueError as e:
        return _err(str(e))
    for k, v in fields.items():
        setattr(row, k, v)
    db.session.commit()
    audit('access.grant_update', target=label, detail=row.apps)
    return jsonify({'success': True, 'grant': row.to_dict()})


@access_bp.delete('/api/access/grants/<int:grant_id>')
@login_required
def delete_grant(grant_id):
    me, err = _admin()
    if err:
        return err
    row = AccessGrant.query.get_or_404(grant_id)
    db.session.delete(row)
    db.session.commit()
    audit('access.grant_delete', target=f'{row.subject_type} {row.subject_id}', detail=f'server {row.server_id}')
    return jsonify({'success': True})


@access_bp.post('/api/access/requests/<int:req_id>/decide')
@login_required
def decide_request(req_id):
    me, err = _admin()
    if err:
        return err
    r = AccessRequest.query.get_or_404(req_id)
    if r.status != 'pending':
        return _err('That request was already answered.')
    d = request.get_json(silent=True) or {}
    action = d.get('action')
    if action not in ('approve', 'deny'):
        return _err('Choose approve or deny')
    user = db.session.get(User, r.user_id)
    server = db.session.get(Server, r.server_id)
    if user is None or server is None:
        r.status = 'denied'
        r.decision_note = 'The person or the server no longer exists.'
        db.session.commit()
        return _err('The person or the server no longer exists.')
    if action == 'approve':
        try:
            expires = _expiry(d.get('expires_hours'))
        except ValueError as e:
            return _err(str(e))
        import json
        row = AccessGrant.query.filter_by(subject_type='user', subject_id=user.id, server_id=server.id).first()
        if row:
            apps = row.app_list()
            if '*' not in apps and r.app_id not in apps:
                apps.append(r.app_id)
            row.apps = json.dumps(apps)
            # a timed approval must never shorten a permanent rule, and a permanent one lifts the limit
            if expires is None:
                row.expires_at = None
            elif row.expires_at is not None and row.expires_at < expires:
                row.expires_at = expires
        else:
            db.session.add(AccessGrant(subject_type='user', subject_id=user.id, server_id=server.id,
                                       apps=json.dumps([r.app_id]), expires_at=expires, created_by=me.username))
    r.status = 'approved' if action == 'approve' else 'denied'
    r.decided_by = me.username
    r.decided_at = _now()
    r.decision_note = str(d.get('note') or '').strip()[:MAX_NOTE]
    db.session.commit()
    audit('access.approve' if action == 'approve' else 'access.deny', target=user.username, detail=f'{r.app_id} on {server.name}')
    return jsonify({'success': True})
