"""Port -> App: which process, Docker container or systemd service holds a port."""
from flask import Blueprint, jsonify, request

from models.server import Server
from routes.auth_helpers import login_required, get_current_user
from services import portscan
from services.audit import audit

ports_bp = Blueprint('ports', __name__)


def _port():
    raw = (request.args.get('port') or '').strip()
    if not raw:
        return None, None
    if not raw.isdigit() or not (1 <= int(raw) <= 65535):
        return None, (jsonify({'success': False, 'error': 'A port is a number from 1 to 65535.'}), 400)
    return int(raw), None


@ports_bp.route('/api/servers/<int:server_id>/ports', methods=['GET'])
@login_required
def server_ports(server_id):
    server = Server.query.get_or_404(server_id)
    port, bad = _port()
    if bad:
        return bad
    res = portscan.scan_remote(server, port)
    if res.get('error'):
        return jsonify({'success': False, 'error': res['error']}), 502
    if port:
        audit('ports.search', target=server.name, detail=str(port))
    return jsonify({'success': True, 'view': 'vps', 'server': server.name, 'port': port, **res})


@ports_bp.route('/api/ports/local', methods=['GET'])
@login_required
def local_ports():
    me = get_current_user()
    if not me or not me.is_admin:
        return jsonify({'success': False, 'error': 'Only an administrator can look at the computer that runs ShellMan.'}), 403
    port, bad = _port()
    if bad:
        return bad
    res = portscan.scan_local(port)
    if res.get('error'):
        return jsonify({'success': False, 'error': res['error']}), 502
    if port:
        audit('ports.search', target='this computer', detail=str(port))
    return jsonify({'success': True, 'view': 'local', 'port': port, **res})
