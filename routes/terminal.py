import time
from flask import Blueprint, render_template, request, session, redirect, url_for, jsonify, make_response
from models.server import Server
from models.user import User
from routes.auth_helpers import login_required
from services.terminal import TerminalSession
from security import origin_allowed
from routes.auth_helpers import session_is_valid
from services.audit import audit
from services import terminal_share, tunnel
from models.tunnel_setting import TunnelSetting
import os

terminal_bp = Blueprint('terminal', __name__)

@terminal_bp.route('/terminal')
@login_required
def index():
    server_id = request.args.get('server_id', type=int)
    path = request.args.get('path', '')
    return redirect(url_for('dashboard.index', server_id=server_id, app='terminal', path=path))


# ── Public tunnel for share links (Cloudflare / ngrok) ───────────────────────

@terminal_bp.get('/api/tunnel')
@login_required
def tunnel_status():
    return jsonify({'success': True, **tunnel.status(), 'ngrok_token_hint': TunnelSetting.ngrok_hint(),
                    'ngrok_token_saved': bool(TunnelSetting.get_ngrok_token())})


@terminal_bp.post('/api/tunnel/ngrok-token')
@login_required
def tunnel_save_token():
    token = str((request.get_json(silent=True) or {}).get('token') or '').strip()
    if token and not tunnel.valid_ngrok_token(token):
        return jsonify({'success': False, 'error': 'That does not look like an ngrok auth token.'}), 400
    TunnelSetting.set_ngrok_token(token)
    audit('tunnel.token_save' if token else 'tunnel.token_remove', target='ngrok', detail='auth token ' + ('saved' if token else 'removed'))
    return jsonify({'success': True, 'ngrok_token_saved': bool(token), 'ngrok_token_hint': TunnelSetting.ngrok_hint()})


@terminal_bp.post('/api/tunnel/start')
@login_required
def tunnel_start():
    data = request.get_json(silent=True) or {}
    provider = str(data.get('provider') or '')
    target = os.environ.get('SHELLMAN_TUNNEL_TARGET') or f"http://127.0.0.1:{request.environ.get('SERVER_PORT') or 5000}"
    token = str(data.get('authtoken') or '').strip()
    if provider == 'ngrok':
        if token and tunnel.valid_ngrok_token(token):
            TunnelSetting.set_ngrok_token(token)            # typed once, kept for next time
        token = token or TunnelSetting.get_ngrok_token()
    ok, err = tunnel.start(provider, target, token)
    if not ok:
        return jsonify({'success': False, 'error': err}), 400
    st = tunnel.status()
    audit('tunnel.start', target=provider, detail=f"public share address {st['url']}")
    return jsonify({'success': True, **st, 'ngrok_token_saved': bool(TunnelSetting.get_ngrok_token()), 'ngrok_token_hint': TunnelSetting.ngrok_hint()})


@terminal_bp.post('/api/tunnel/stop')
@login_required
def tunnel_stop():
    tunnel.stop()
    audit('tunnel.stop', target='tunnel', detail='public share address closed')
    return jsonify({'success': True, **tunnel.status(), 'ngrok_token_saved': bool(TunnelSetting.get_ngrok_token()), 'ngrok_token_hint': TunnelSetting.ngrok_hint()})


# ── Live terminal share ──────────────────────────────────────────────────────

@terminal_bp.post('/api/terminal/share')
@login_required
def share_create():
    data = request.get_json(silent=True) or {}
    sid = str(data.get('session_id') or '')
    try:
        share = terminal_share.create(sid, session.get('user_id'), session.get('username', ''), data.get('minutes'))
    except ValueError as e:
        return jsonify({'success': False, 'error': str(e)}), 400
    audit('terminal.share_start', target=share.label, detail=f"view-only link, {int((share.expires - share.created) / 60)} min")
    return jsonify({'success': True, 'share': share.public(), 'path': url_for('terminal.share_page', token=share.token)})


@terminal_bp.get('/api/terminal/share')
@login_required
def share_list():
    sid = request.args.get('session_id', '')
    items = terminal_share.list_for(sid, session.get('user_id'))
    for it in items:
        it['path'] = url_for('terminal.share_page', token=it['token'])
    return jsonify({'success': True, 'shares': items})


@terminal_bp.post('/api/terminal/share/stop')
@login_required
def share_stop():
    data = request.get_json(silent=True) or {}
    share = terminal_share.get(str(data.get('token') or ''))
    if share is None:
        return jsonify({'success': True})      # already gone
    if share.owner_id != session.get('user_id'):
        return jsonify({'success': False, 'error': 'Not your share'}), 403
    terminal_share.end(share.token, 'The owner stopped sharing.')
    audit('terminal.share_stop', target=share.label, detail='link revoked')
    return jsonify({'success': True})


@terminal_bp.get('/share/terminal/<token>')
def share_page(token):
    """Public page for a share link. The link is the credential: it is random, expires and can be revoked."""
    share = terminal_share.get(token)
    resp = make_response(render_template('terminal_share.html', token=token if share else '', live=bool(share)),
                         200 if share else 404)
    resp.headers['Cache-Control'] = 'no-store'
    resp.headers['X-Robots-Tag'] = 'noindex, nofollow'
    resp.headers['Referrer-Policy'] = 'no-referrer'
    return resp


def register_terminal_sock(sock):
    """Register WebSocket handler on the Flask-Sock instance."""
    @sock.route('/ws/terminal/<int:server_id>')
    def terminal_socket(ws, server_id):
        # Verify authenticated session in Flask context
        # Block cross-site WebSocket hijacking: a page on another origin must not drive a shell.
        if not origin_allowed():
            ws.send('{"type":"error","data":"Cross-origin connection refused\\r\\n"}')
            ws.close()
            return

        user_id = session.get('user_id')
        if not user_id or not session_is_valid():
            ws.send('{"type":"error","data":"Unauthorized: please log in\\r\\n"}')
            ws.close()
            return

        server = Server.query.get(server_id)
        if not server:
            ws.send('{"type":"error","data":"Server not found\\r\\n"}')
            ws.close()
            return

        try:
            raw_cols = int(request.args.get('cols', 80) or 80)
            cols = max(10, min(500, raw_cols)) if raw_cols > 0 else 80
        except (ValueError, TypeError):
            cols = 80

        try:
            raw_rows = int(request.args.get('rows', 24) or 24)
            rows = max(4, min(200, raw_rows)) if raw_rows > 0 else 24
        except (ValueError, TypeError):
            rows = 24

        raw_cwd = request.args.get('cwd') or request.args.get('path') or None
        cwd = raw_cwd.strip() if raw_cwd else None
        
        audit('terminal.open', target=server.name, detail=cwd or '')
        term_session = TerminalSession(ws, server, cols=cols, rows=rows, cwd=cwd, username=session.get('username', ''), user_id=user_id)
        term_session.start()

        try:
            while term_session.alive:
                data = ws.receive()
                if data is None:
                    break
                term_session.handle_client_message(data)
        except Exception:
            pass
        finally:
            term_session.close()

    @sock.route('/ws/share/<token>')
    def terminal_share_socket(ws, token):
        """View-only feed. Nothing the viewer sends is ever read as input."""
        share = terminal_share.get(token)
        if share is None:
            try:
                ws.send('{"type":"ended","reason":"This link has expired or was stopped."}')
            except Exception:
                pass
            ws.close()
            return
        ip = request.headers.get('X-Forwarded-For', request.remote_addr or '').split(',')[0].strip()
        viewer = terminal_share.add_viewer(share, ws, ip)
        if viewer is None:
            ws.send('{"type":"ended","reason":"Too many viewers on this link."}')
            ws.close()
            return
        audit('terminal.share_view', target=share.label, detail=ip, username='(viewer)')
        try:
            last_ping = time.time()
            while ws.connected and not share.ended:
                if time.time() >= share.expires:
                    terminal_share.end(share.token, 'The share link expired.')
                    break
                try:
                    ws.receive(timeout=5)          # discarded: viewers cannot type
                    if time.time() - last_ping >= 15:
                        # keep-alive: tunnels and proxies close a connection that stays silent (an idle prompt)
                        viewer.send({'type': 'ping'})
                        last_ping = time.time()
                except Exception:
                    break
        finally:
            terminal_share.remove_viewer(share, viewer)
