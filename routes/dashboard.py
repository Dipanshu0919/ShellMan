from datetime import datetime, timezone
from flask import Blueprint, render_template, jsonify, request
from models import db
from models.server import Server
from routes.auth_helpers import login_required
from services.monitoring import SystemMonitor

dashboard_bp = Blueprint('dashboard', __name__)

@dashboard_bp.route('/')
@login_required
def index():
    servers = Server.query.all()
    from services import access
    from routes.auth_helpers import get_current_user
    me = get_current_user()
    visible = access.visible_server_ids(me)
    if visible is not None:                    # a member only sees the servers a rule gives them
        servers = [s for s in servers if s.id in visible]
    selected_server_id = request.args.get('server_id', type=int)
    
    selected_server = None
    if selected_server_id:
        selected_server = next((s for s in servers if s.id == selected_server_id), None)
    if not selected_server and servers:
        selected_server = servers[0]

    initial_app = request.args.get('app', '')
    info = access.access_info(me, selected_server.id if selected_server else None)
    return render_template('dashboard.html', servers=servers, selected_server=selected_server, initial_app=initial_app, access_info=info)

@dashboard_bp.route('/api/servers/<int:server_id>/metrics')
@login_required
def server_metrics(server_id):
    force = request.args.get('force', 'false').lower() in ('1', 'true', 'yes')
    server = Server.query.get_or_404(server_id)
    metrics = SystemMonitor.get_quick_metrics(server, force=force)
    
    if 'error' in metrics:
        server.is_online = False
        db.session.commit()
        return jsonify({'online': False, 'error': metrics['error']})

    server.is_online = True
    server.last_check = datetime.now(timezone.utc)
    if metrics.get('os'):
        server.os_cache = metrics['os']
    if metrics.get('kernel'):
        server.kernel_cache = metrics['kernel']
    db.session.commit()

    return jsonify({
        'online': True,
        'metrics': metrics,
        'server': server.to_dict()
    })
