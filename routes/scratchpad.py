"""Terminal Scratchpad: save commands with a note, share them with teammates. A shared command is only text:
the teammate pastes it into their own terminal, reads it, and decides whether to press Enter."""
from datetime import datetime, timezone

from flask import Blueprint, jsonify, request

from models import db
from models.scratchpad import ScratchNote, ScratchShare
from models.team_access import Team, TeamMember
from models.user import User
from routes.auth_helpers import get_current_user, login_required
from services.audit import audit

scratch_bp = Blueprint('scratchpad', __name__)

MAX_NOTES_PER_USER = 300
MAX_COMMAND = 4000
MAX_NOTE = 2000


def _now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _err(msg, code=400):
    return jsonify({'success': False, 'error': msg}), code


def _iso(d):
    return d.replace(tzinfo=timezone.utc).isoformat() if d else None


def _may_use(user):
    return bool(user) and (user.is_admin or (user.role or '') == 'member')


def _team_ids(user):
    return [m.team_id for m in TeamMember.query.filter_by(user_id=user.id).all()]


def _can_read(user, n):
    if n.owner_id == user.id:
        return True
    if n.share == 'all':
        return True
    if n.share == 'custom':
        if ScratchShare.query.filter_by(note_id=n.id, subject_type='user', subject_id=user.id).first():
            return True
        return any(ScratchShare.query.filter_by(note_id=n.id, subject_type='team', subject_id=t).first() for t in _team_ids(user))
    return False


def _view(n, me, names):
    d = {'id': n.id, 'title': n.title, 'command': n.command, 'note': n.note or '', 'share': n.share or 'private',
         'owner': names.get(n.owner_id, '(removed)'), 'mine': n.owner_id == me.id, 'updated': _iso(n.updated_at)}
    if n.owner_id == me.id:
        d['with'] = [{'type': s.subject_type, 'id': s.subject_id} for s in ScratchShare.query.filter_by(note_id=n.id).all()]
    return d


@scratch_bp.route('/api/scratchpad', methods=['GET'])
@login_required
def list_notes():
    me = get_current_user()
    if not _may_use(me):
        return _err('The scratchpad is not available for this account.', 403)
    names = {u.id: u.username for u in User.query.all()}
    rows = ScratchNote.query.order_by(ScratchNote.updated_at.desc()).all()
    mine = [_view(n, me, names) for n in rows if n.owner_id == me.id]
    shared = [_view(n, me, names) for n in rows if n.owner_id != me.id and _can_read(me, n)]
    people = [{'id': u.id, 'name': u.username} for u in User.query.order_by(User.username).all()
              if u.id != me.id and (u.is_admin or (u.role or '') == 'member')]
    teams = [{'id': t.id, 'name': t.name} for t in Team.query.order_by(Team.name).all()]
    return jsonify({'success': True, 'mine': mine, 'shared': shared, 'people': people, 'teams': teams})


def _fill(n, data):
    title = (data.get('title') or '').strip()
    command = (data.get('command') or '').replace('\r\n', '\n').strip('\n')
    if not title or len(title) > 120:
        raise ValueError('Give it a title of up to 120 characters.')
    if not command.strip():
        raise ValueError('Enter the command.')
    if len(command) > MAX_COMMAND:
        raise ValueError(f'The command is too long (limit {MAX_COMMAND} characters).')
    note = (data.get('note') or '').strip()
    if len(note) > MAX_NOTE:
        raise ValueError(f'The note is too long (limit {MAX_NOTE} characters).')
    share = data.get('share') or 'private'
    if share not in ('private', 'custom', 'all'):
        raise ValueError('Unknown sharing choice.')
    clean = []
    if share == 'custom':
        for s in data.get('with') or []:
            t, i = (s or {}).get('type'), (s or {}).get('id')
            if t == 'user' and User.query.get(i) and User.query.get(i).role in ('admin', 'member'):
                clean.append((t, int(i)))
            elif t == 'team' and Team.query.get(i):
                clean.append((t, int(i)))
            else:
                raise ValueError('A chosen person or team no longer exists.')
        if not clean:
            raise ValueError('Choose at least one person or team, or share with nobody.')
    n.title, n.command, n.note, n.share = title, command, note, share
    return list(dict.fromkeys(clean))


def _shares(n, clean):
    ScratchShare.query.filter_by(note_id=n.id).delete()
    for t, i in clean:
        db.session.add(ScratchShare(note_id=n.id, subject_type=t, subject_id=i))


@scratch_bp.route('/api/scratchpad', methods=['POST'])
@login_required
def create():
    me = get_current_user()
    if not _may_use(me):
        return _err('The scratchpad is not available for this account.', 403)
    if ScratchNote.query.filter_by(owner_id=me.id).count() >= MAX_NOTES_PER_USER:
        return _err(f'You can keep at most {MAX_NOTES_PER_USER} commands.')
    n = ScratchNote(owner_id=me.id, created_at=_now(), updated_at=_now())
    try:
        clean = _fill(n, request.get_json(silent=True) or {})
    except ValueError as e:
        return _err(str(e))
    db.session.add(n)
    db.session.flush()
    _shares(n, clean)
    db.session.commit()
    audit('scratchpad.save', target=n.title, detail=n.share)
    return jsonify({'success': True, 'id': n.id})


@scratch_bp.route('/api/scratchpad/<int:note_id>', methods=['PUT'])
@login_required
def update(note_id):
    me = get_current_user()
    n = ScratchNote.query.get_or_404(note_id)
    if n.owner_id != me.id:
        return _err('Only the person who saved it can change it. Use Copy to make your own.', 403)
    try:
        clean = _fill(n, request.get_json(silent=True) or {})
    except ValueError as e:
        return _err(str(e))
    n.updated_at = _now()
    _shares(n, clean)
    db.session.commit()
    audit('scratchpad.update', target=n.title, detail=n.share)
    return jsonify({'success': True})


@scratch_bp.route('/api/scratchpad/<int:note_id>', methods=['DELETE'])
@login_required
def delete(note_id):
    me = get_current_user()
    n = ScratchNote.query.get_or_404(note_id)
    if n.owner_id != me.id and not me.is_admin:
        return _err('Only the person who saved it can delete it.', 403)
    ScratchShare.query.filter_by(note_id=n.id).delete()
    title = n.title
    db.session.delete(n)
    db.session.commit()
    audit('scratchpad.delete', target=title)
    return jsonify({'success': True})


@scratch_bp.route('/api/scratchpad/<int:note_id>/copy', methods=['POST'])
@login_required
def copy(note_id):
    me = get_current_user()
    if not _may_use(me):
        return _err('The scratchpad is not available for this account.', 403)
    n = ScratchNote.query.get_or_404(note_id)
    if not _can_read(me, n):
        return _err('This command is not shared with you.', 403)
    if ScratchNote.query.filter_by(owner_id=me.id).count() >= MAX_NOTES_PER_USER:
        return _err(f'You can keep at most {MAX_NOTES_PER_USER} commands.')
    c = ScratchNote(owner_id=me.id, title=n.title[:112] + ' (copy)' if len(n.title) > 112 else n.title + ' (copy)', command=n.command, note=n.note,
                    share='private', created_at=_now(), updated_at=_now())
    db.session.add(c)
    db.session.commit()
    return jsonify({'success': True, 'id': c.id})


def clear_for_user(user_id):
    for n in ScratchNote.query.filter_by(owner_id=user_id).all():
        ScratchShare.query.filter_by(note_id=n.id).delete()
        db.session.delete(n)
    ScratchShare.query.filter_by(subject_type='user', subject_id=user_id).delete()


def clear_for_team(team_id):
    ScratchShare.query.filter_by(subject_type='team', subject_id=team_id).delete()
