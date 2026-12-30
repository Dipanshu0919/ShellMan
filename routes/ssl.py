"""SSL Manager: certificate expiry of the domains you track. Certbot certificates and renewal stay in the Nginx app."""
import base64
import re
import shlex
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from flask import Blueprint, jsonify, request

from models import db
from models.server import Server
from models.ssl_host import SslHost
from routes.auth_helpers import get_current_user, login_required
from services import ssl_check
from services.audit import audit
from services.remote import err

ssl_bp = Blueprint('ssl_manager', __name__)

_HOST = re.compile(r'^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$')


def _admin_or_member_public():
    me = get_current_user()
    return bool(me and me.is_admin)


@ssl_bp.route('/api/servers/<int:server_id>/ssl', methods=['GET'])
@login_required
def ssl_overview(server_id):
    Server.query.get_or_404(server_id)
    allow_private = _admin_or_member_public()
    rows = SslHost.query.filter_by(server_id=server_id).order_by(SslHost.host).all()
    with ThreadPoolExecutor(max_workers=8) as ex:
        results = list(ex.map(lambda r: ssl_check.probe(r.host, r.port or 443, allow_private), rows))
    hosts = []
    for r, res in zip(rows, results):
        res.update({'id': r.id, 'note': r.note or ''})
        hosts.append(res)
    return jsonify({'success': True, 'hosts': hosts})


@ssl_bp.route('/api/servers/<int:server_id>/ssl/hosts', methods=['POST'])
@login_required
def ssl_add_host(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.get_json(silent=True) or {}
    host = (data.get('host') or '').strip().lower()
    host = re.sub(r'^https?://', '', host).split('/')[0]
    port = 443
    if ':' in host:
        host, _, p = host.partition(':')
        if not p.isdigit() or not 1 <= int(p) <= 65535:
            return err('The port must be a number from 1 to 65535.')
        port = int(p)
    if not host or not _HOST.match(host):
        return err('Enter a domain name such as example.com.')
    if SslHost.query.filter_by(server_id=server_id, host=host, port=port).first():
        return err('This domain is already tracked.')
    if SslHost.query.filter_by(server_id=server_id).count() >= 100:
        return err('You can track up to 100 domains per server.')
    row = SslHost(server_id=server_id, host=host, port=port, note=(data.get('note') or '')[:120])
    db.session.add(row)
    db.session.commit()
    audit('ssl.track', target=server.name, detail=f'{host}:{port}')
    return jsonify({'success': True, 'id': row.id})


@ssl_bp.route('/api/servers/<int:server_id>/ssl/hosts/<int:host_id>', methods=['DELETE'])
@login_required
def ssl_del_host(server_id, host_id):
    server = Server.query.get_or_404(server_id)
    row = SslHost.query.filter_by(id=host_id, server_id=server_id).first()
    if not row:
        return err('Not found.', 404)
    audit('ssl.untrack', target=server.name, detail=f'{row.host}:{row.port}')
    db.session.delete(row)
    db.session.commit()
    return jsonify({'success': True})
