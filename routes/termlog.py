"""Terminal recordings: the administrator reads what every account ran in the terminal. Admin only."""
from datetime import datetime, timezone

from flask import Blueprint, jsonify, request, Response

from models import db
from routes.auth_helpers import login_required, get_current_user
from services.audit import audit, get_config
from services.termlog import _DT

termlog_bp = Blueprint('termlog', __name__)

PAGE = 50


def _admin():
    me = get_current_user()
    if not me or not me.is_admin:
        return jsonify({'success': False, 'error': 'Only an administrator can read terminal recordings.'}), 403
    return None


def _iso(v):
    d = _DT.from_db(v)
    return d.replace(tzinfo=timezone.utc).isoformat() if d else None


def _live(row):
    if row['ended_at']:
        return False
    d = _DT.from_db(row['last_at'])
    return bool(d and (datetime.utcnow() - d).total_seconds() < 300)


def _session(row):
    return {'id': row['id'], 'user': row['username'] or '', 'server': row['server_name'] or '', 'server_id': row['server_id'],
            'ip': row['ip'] or '', 'started': _iso(row['started_at']), 'last': _iso(row['last_at']), 'ended': _iso(row['ended_at']),
            'live': _live(row), 'commands': row['commands'] or 0, 'size': row['out_bytes'] or 0,
            'with_output': bool(row['with_output']), 'truncated': bool(row['truncated'])}


@termlog_bp.route('/api/termlog/sessions', methods=['GET'])
@login_required
def sessions():
    denied = _admin()
    if denied:
        return denied
    where, args = [], []
    user = (request.args.get('user') or '').strip()
    if user:
        where.append('username = ?')
        args.append(user)
    q = (request.args.get('q') or '').strip()
    if q:
        like = f'%{q}%'
        where.append('(username LIKE ? OR server_name LIKE ? OR ip LIKE ? OR id IN '
                     '(SELECT log_id FROM terminal_log_entries WHERE command LIKE ? OR output LIKE ?))')
        args += [like, like, like, like, like]
    sql_where = ('WHERE ' + ' AND '.join(where)) if where else ''
    offset = max(0, request.args.get('offset', 0, type=int))
    total = db.scalar(f'SELECT COUNT(*) FROM terminal_logs {sql_where}', tuple(args))
    rows = db.rows(f'SELECT * FROM terminal_logs {sql_where} ORDER BY id DESC LIMIT {PAGE} OFFSET ?', tuple(args) + (offset,))
    users = [r[0] for r in db.rows("SELECT DISTINCT username FROM terminal_logs WHERE username != '' ORDER BY username LIMIT 200")]
    cfg = get_config()
    return jsonify({'success': True, 'items': [_session(r) for r in rows], 'total': total or 0, 'page': PAGE, 'users': users,
                    'config': {'record_terminal': cfg.get('record_terminal', 1), 'record_output': cfg.get('record_output', 0),
                               'output_days': cfg.get('output_days', 30)}})


@termlog_bp.route('/api/termlog/sessions/<int:log_id>', methods=['GET'])
@login_required
def session_detail(log_id):
    denied = _admin()
    if denied:
        return denied
    row = db.rows('SELECT * FROM terminal_logs WHERE id = ?', (log_id,))
    if not row:
        return jsonify({'success': False, 'error': 'Recording not found.'}), 404
    since = max(0, request.args.get('since', 0, type=int))
    ents = db.rows('SELECT id, seq, ts, command, echo, LENGTH(output) AS n, fullscreen, cut FROM terminal_log_entries '
                   'WHERE log_id = ? AND seq > ? ORDER BY seq LIMIT 1000', (log_id, since))
    if not since:
        audit('termlog.view', target=row[0]['username'] or '', detail=f"{row[0]['server_name']} session {log_id}")
    return jsonify({'success': True, 'session': _session(row[0]),
                    'entries': [{'id': e['id'], 'seq': e['seq'], 'ts': _iso(e['ts']), 'command': e['command'] or '',
                                 'echo': e['echo'] or '', 'out_len': e['n'] or 0, 'fullscreen': bool(e['fullscreen']),
                                 'cut': bool(e['cut'])} for e in ents]})


@termlog_bp.route('/api/termlog/entries/<int:entry_id>', methods=['GET'])
@login_required
def entry_output(entry_id):
    denied = _admin()
    if denied:
        return denied
    row = db.rows('SELECT output, fullscreen, cut FROM terminal_log_entries WHERE id = ?', (entry_id,))
    if not row:
        return jsonify({'success': False, 'error': 'Entry not found.'}), 404
    return jsonify({'success': True, 'output': row[0]['output'] or '', 'fullscreen': bool(row[0]['fullscreen']), 'cut': bool(row[0]['cut'])})


@termlog_bp.route('/api/termlog/sessions/<int:log_id>/download', methods=['GET'])
@login_required
def download(log_id):
    denied = _admin()
    if denied:
        return denied
    rows = db.rows('SELECT * FROM terminal_logs WHERE id = ?', (log_id,))
    if not rows:
        return jsonify({'success': False, 'error': 'Recording not found.'}), 404
    s = rows[0]
    lines = [f"ShellMan terminal recording #{log_id}", f"User: {s['username']}   Server: {s['server_name']}   IP: {s['ip']}",
             f"Started: {_iso(s['started_at'])}   Ended: {_iso(s['ended_at']) or 'still open'}", '=' * 72]
    for e in db.rows('SELECT * FROM terminal_log_entries WHERE log_id = ? ORDER BY seq', (log_id,)):
        lines.append(f"\n[{_iso(e['ts'])}] $ {e['command']}")
        if e['echo'] and e['echo'] not in (e['command'] or ''):
            lines.append(f"  (on screen: {e['echo']})")
        if e['fullscreen']:
            lines.append('  [a full-screen program ran; its screen is not stored]')
        if e['output']:
            lines.append(e['output'])
        if e['cut']:
            lines.append('  [output cut: size limit]')
    audit('termlog.download', target=s['username'] or '', detail=f"{s['server_name']} session {log_id}")
    return Response('\n'.join(lines) + '\n', mimetype='text/plain; charset=utf-8',
                    headers={'Content-Disposition': f'attachment; filename="terminal-{log_id}-{s["username"]}.txt"'})


@termlog_bp.route('/api/termlog/sessions/<int:log_id>', methods=['DELETE'])
@login_required
def delete(log_id):
    denied = _admin()
    if denied:
        return denied
    rows = db.rows('SELECT username, server_name, ended_at FROM terminal_logs WHERE id = ?', (log_id,))
    if not rows:
        return jsonify({'success': False, 'error': 'Recording not found.'}), 404
    if not rows[0]['ended_at']:
        return jsonify({'success': False, 'error': 'This session is still open. Delete it after it ends.'}), 400
    db.isolated('DELETE FROM terminal_log_entries WHERE log_id = ?', (log_id,))
    db.isolated('DELETE FROM terminal_logs WHERE id = ?', (log_id,))
    audit('termlog.delete', target=rows[0]['username'] or '', detail=f"{rows[0]['server_name']} session {log_id}")
    return jsonify({'success': True})
