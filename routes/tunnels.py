"""Open Private App: SSH port forwards to localhost:PORT on a server."""
from flask import Blueprint, jsonify, request

from models.server import Server
from routes.auth_helpers import login_required, get_current_user
from services import private_tunnel
from services.audit import audit

tunnels_bp = Blueprint('tunnels', __name__)

_LOOPBACK_HOSTS = ('127.0.0.1', 'localhost', '::1', '[::1]')


def _reachable():
    """The forwarded port lives on the computer that runs ShellMan. The browser reaches it only when it runs there too."""
    host = (request.host or '').rsplit(':', 1)[0] if not request.host.startswith('[') else request.host.split(']')[0] + ']'
    return host in _LOOPBACK_HOSTS


def _view(t):
    d = t.to_dict()
    d['reachable'] = _reachable()
    return d


@tunnels_bp.route('/api/servers/<int:server_id>/tunnels', methods=['POST'])
@login_required
def open_tunnel(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.get_json(silent=True) or {}
    try:
        port = int(data.get('port'))
        local = int(data['local_port']) if data.get('local_port') not in (None, '', 0) else None
        hours = int(data.get('hours') or 4)
    except (TypeError, ValueError):
        return jsonify({'success': False, 'error': 'Port and hours must be numbers.'}), 400
    if not 1 <= port <= 65535:
        return jsonify({'success': False, 'error': 'The server port must be from 1 to 65535.'}), 400
    if local is not None and not 1024 <= local <= 65535:
        return jsonify({'success': False, 'error': 'The port on this computer must be from 1024 to 65535.'}), 400
    t, err = private_tunnel.open_tunnel(server, get_current_user(), port, local, data.get('label') or '', hours)
    if not t:
        return jsonify({'success': False, 'error': err}), 400
    audit('privateapp.open', target=server.name, detail=f'localhost:{port} -> 127.0.0.1:{t.local_port}')
    return jsonify({'success': True, 'tunnel': _view(t)})


@tunnels_bp.route('/api/tunnels', methods=['GET'])
@login_required
def list_tunnels():
    me = get_current_user()
    items = private_tunnel.list_tunnels(me, everyone=bool(me and me.is_admin))
    if me and not me.is_admin:
        from services import access
        for t in list(items):                               # access taken away in Team Access: the tunnel goes with it
            if not access.can(me, t.server_id, 'privateapp'):
                private_tunnel.close_tunnel(t.id)
                items.remove(t)
    return jsonify({'success': True, 'tunnels': [_view(t) for t in items], 'ttl': list(private_tunnel.TTL_CHOICES)})


@tunnels_bp.route('/api/tunnels/<tid>/close', methods=['POST'])
@login_required
def close_tunnel(tid):
    me = get_current_user()
    t = private_tunnel.get(tid)
    if not t:
        return jsonify({'success': False, 'error': 'This tunnel is already closed.'}), 404
    if not (me and (me.is_admin or t.user_id == me.id)):
        return jsonify({'success': False, 'error': 'This tunnel belongs to someone else.'}), 403
    private_tunnel.close_tunnel(tid)
    audit('privateapp.close', target=t.server_name, detail=f'localhost:{t.remote_port}')
    return jsonify({'success': True})
