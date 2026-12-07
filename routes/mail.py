import logging
import tempfile
from flask import Blueprint, jsonify, request, Response, send_file
from routes.auth_helpers import login_required
from models.server import Server
from services.audit import audit
from services.mail_service import mail_service, MailError, norm_address, MAIL_ARCHIVE_BYTES

logger = logging.getLogger('shellman.routes.mail')

mail_bp = Blueprint('mail', __name__)

P = '/api/servers/<int:server_id>/mail'


def _api(fn):
    """Run fn() and turn the result or a MailError into JSON."""
    try:
        res = fn()
        return jsonify({'success': True, **(res if isinstance(res, dict) else {'data': res})})
    except MailError as e:
        return jsonify({'success': False, 'error': str(e)}), 400
    except Exception as e:
        logger.exception('mail error')
        return jsonify({'success': False, 'error': f'{type(e).__name__}: {e}'}), 500


def _body():
    return request.get_json(silent=True) or {}


@mail_bp.route(P + '/status', methods=['GET'])
@login_required
def mail_status(server_id):
    s = Server.query.get_or_404(server_id)
    return _api(lambda: {'status': mail_service.status(s)})


@mail_bp.route(P + '/install', methods=['POST'])
@login_required
def mail_install(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()

    def go():
        mail_service.install(s, d.get('hostname'))
        audit('mail.install', target=f'{s.name}: {d.get("hostname")}', ok=True)
        return {}
    return _api(go)


@mail_bp.route(P + '/install/log', methods=['GET'])
@login_required
def mail_install_log(server_id):
    s = Server.query.get_or_404(server_id)
    return _api(lambda: mail_service.install_log(s))


@mail_bp.route(P + '/service', methods=['POST'])
@login_required
def mail_service_action(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()

    def go():
        mail_service.service_action(s, d.get('action'))
        audit('mail.service', target=f'{s.name}: {d.get("action")}', ok=True)
        return {}
    return _api(go)


@mail_bp.route(P + '/domains/add', methods=['POST'])
@login_required
def mail_domain_add(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()

    def go():
        dk = mail_service.add_domain(s, d.get('domain'))
        audit('mail.domain.add', target=f'{s.name}: {d.get("domain")}', ok=True)
        return {'dkim': dk}
    return _api(go)


@mail_bp.route(P + '/domains/remove', methods=['POST'])
@login_required
def mail_domain_remove(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()

    def go():
        mail_service.remove_domain(s, d.get('domain'), bool(d.get('delete_mail')))
        audit('mail.domain.remove', target=f'{s.name}: {d.get("domain")}', ok=True)
        return {}
    return _api(go)


@mail_bp.route(P + '/domains/dns', methods=['POST'])
@login_required
def mail_domain_dns(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()
    return _api(lambda: {'records': mail_service.dns_records(s, d.get('domain'))})


@mail_bp.route(P + '/domains/cloudflare', methods=['POST'])
@login_required
def mail_domain_cloudflare(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()

    def go():
        from routes.domains import get_cloudflare_service, _connected_settings
        from models.domain import Domain
        from services.cloudflare_service import CloudflareAPIError
        dom = (d.get('domain') or '').strip().lower()
        recs = mail_service.dns_records(s, dom)
        conn = _connected_settings()
        if not conn:
            raise MailError('Cloudflare is not connected. Connect an account in the Domains app first.')
        # account that already owns this zone (longest matching domain) first, then the rest
        owner = None
        for row in sorted(Domain.query.all(), key=lambda x: -len(x.name)):
            if row.cf_account_id and (dom == row.name or dom.endswith('.' + row.name)):
                owner = row.cf_account_id
                break
        conn.sort(key=lambda x: x.id != owner)
        res, last = None, None
        for st in conn:
            try:
                cf = get_cloudflare_service(account_id=st.id)
                res = mail_service.cloudflare_apply(cf, dom, recs)
                break
            except MailError as e:           # zone not in this account: try the next
                last = e
            except CloudflareAPIError as e:
                last = MailError(e.message)
        if res is None:
            raise last or MailError(f'{dom} is not a zone in any connected Cloudflare account.')
        audit('mail.dns.cloudflare', target=f'{s.name}: {dom}', ok=all(r['result'] != 'failed' for r in res))
        return {'results': res, 'account': st.label or st.account_name}
    return _api(go)


@mail_bp.route(P + '/relay', methods=['GET'])
@login_required
def mail_relay_get(server_id):
    s = Server.query.get_or_404(server_id)
    return _api(lambda: {'relays': mail_service.relay_list(s)})


@mail_bp.route(P + '/relay/set', methods=['POST'])
@login_required
def mail_relay_set(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()

    def go():
        res = mail_service.relay_set(s, d.get('scopes'), d.get('host'), d.get('port'), d.get('user'), d.get('password'))
        audit('mail.relay.set', target=f'{s.name}: {",".join(d.get("scopes") or [])} via {d.get("host")}:{d.get("port")}', ok=True)
        return res
    return _api(go)


@mail_bp.route(P + '/relay/servers', methods=['GET'])
@login_required
def mail_relay_servers(server_id):
    s = Server.query.get_or_404(server_id)
    return _api(lambda: {'servers': mail_service.relay_servers(s)})


@mail_bp.route(P + '/relay/via', methods=['POST'])
@login_required
def mail_relay_via(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()

    def go():
        try:
            tid = int(d.get('server_id'))
        except (TypeError, ValueError):
            raise MailError('Choose the server to send through.')
        t = Server.query.get(tid)
        if not t:
            raise MailError('That server does not exist.')
        res = mail_service.relay_set_via(s, t, d.get('scopes'), d.get('port'))
        audit('mail.relay.via', target=f'{s.name}: {",".join(d.get("scopes") or [])} via server {t.name} ({res["ip"]}:{res["port"]})', ok=True)
        return res
    return _api(go)


@mail_bp.route(P + '/relay/remove', methods=['POST'])
@login_required
def mail_relay_remove(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()

    def go():
        mail_service.relay_remove(s, d.get('scope'))
        audit('mail.relay.remove', target=f'{s.name}: {d.get("scope")}', ok=True)
        return {}
    return _api(go)


@mail_bp.route(P + '/mailboxes/add', methods=['POST'])
@login_required
def mail_mailbox_add(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()

    def go():
        mail_service.add_mailbox(s, d.get('address'), d.get('password'))
        audit('mail.mailbox.add', target=f'{s.name}: {d.get("address")}', ok=True)
        return {}
    return _api(go)


@mail_bp.route(P + '/mailboxes/password', methods=['POST'])
@login_required
def mail_mailbox_password(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()

    def go():
        mail_service.set_password(s, d.get('address'), d.get('password'))
        audit('mail.mailbox.password', target=f'{s.name}: {d.get("address")}', ok=True)
        return {}
    return _api(go)


@mail_bp.route(P + '/mailboxes/delete', methods=['POST'])
@login_required
def mail_mailbox_delete(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()

    def go():
        mail_service.delete_mailbox(s, d.get('address'), bool(d.get('delete_mail')))
        audit('mail.mailbox.delete', target=f'{s.name}: {d.get("address")}', ok=True)
        return {}
    return _api(go)


@mail_bp.route(P + '/aliases/add', methods=['POST'])
@login_required
def mail_alias_add(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()

    def go():
        mail_service.add_alias(s, d.get('source'), d.get('targets') or [])
        audit('mail.alias.add', target=f'{s.name}: {d.get("source")}', ok=True)
        return {}
    return _api(go)


@mail_bp.route(P + '/aliases/delete', methods=['POST'])
@login_required
def mail_alias_delete(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()

    def go():
        mail_service.delete_alias(s, d.get('source'))
        audit('mail.alias.delete', target=f'{s.name}: {d.get("source")}', ok=True)
        return {}
    return _api(go)


@mail_bp.route(P + '/queue', methods=['GET'])
@login_required
def mail_queue(server_id):
    s = Server.query.get_or_404(server_id)
    return _api(lambda: {'queue': mail_service.queue(s)})


@mail_bp.route(P + '/queue/action', methods=['POST'])
@login_required
def mail_queue_action(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()

    def go():
        mail_service.queue_action(s, d.get('action'), d.get('id'))
        audit('mail.queue', target=f'{s.name}: {d.get("action")} {d.get("id") or ""}'.strip(), ok=True)
        return {}
    return _api(go)


@mail_bp.route(P + '/logs', methods=['GET'])
@login_required
def mail_logs(server_id):
    s = Server.query.get_or_404(server_id)
    return _api(lambda: {'log': mail_service.logs(s, request.args.get('lines', 300, type=int))})


@mail_bp.route(P + '/delivery', methods=['GET'])
@login_required
def mail_delivery(server_id):
    server = Server.query.get_or_404(server_id)
    response = _api(lambda: mail_service.delivery(server, request.args.get('q', '')))
    if isinstance(response, tuple):
        return response
    response.headers['Cache-Control'] = 'no-store'
    return response


@mail_bp.route(P + '/health', methods=['POST'])
@login_required
def mail_health(server_id):
    s = Server.query.get_or_404(server_id)
    data = _body()
    domains = [data['domain']] if 'domain' in data else None
    return _api(lambda: mail_service.health(s, domains))


@mail_bp.route(P + '/hostname/check', methods=['POST'])
@login_required
def mail_hostname_check(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()
    return _api(lambda: mail_service.change_hostname(s, d.get('old_hostname'), d.get('hostname'), force=d.get('force') is True))


@mail_bp.route(P + '/hostname', methods=['POST'])
@login_required
def mail_hostname(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()

    def go():
        result = mail_service.change_hostname(s, d.get('old_hostname'), d.get('hostname'), apply=True,
                                              force=d.get('force') is True)
        audit('mail.hostname', target=f'{s.name}: {result["old_hostname"]} -> {result["hostname"]}',
              detail='Forced cutover' if d.get('force') is True else 'Standard change', ok=True)
        return result
    return _api(go)


@mail_bp.route(P + '/health/ports', methods=['POST'])
@login_required
def mail_port_health(server_id):
    server = Server.query.get_or_404(server_id)
    return _api(lambda: mail_service.port_health(server))


@mail_bp.route(P + '/health/ports/plan', methods=['GET'])
@login_required
def mail_port_plan(server_id):
    server = Server.query.get_or_404(server_id)
    return _api(lambda: mail_service.port_plan(server))


@mail_bp.route(P + '/health/ports/<direction>/<int:port>', methods=['POST'])
@login_required
def mail_port_check(server_id, direction, port):
    server = Server.query.get_or_404(server_id)
    return _api(lambda: {'check': mail_service.check_mail_port(server, direction, port)})


@mail_bp.route(P + '/cert', methods=['POST'])
@login_required
def mail_cert(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()

    def go():
        msg = mail_service.issue_cert(s, d.get('method', 'standalone'), d.get('email'),
                                      d.get('additional_hostname'), d.get('old_hostname'), force=d.get('force') is True)
        audit('mail.cert', target=s.name, ok=True)
        return {'message': msg}
    return _api(go)


# ---- web mail -------------------------------------------------------------

@mail_bp.route(P + '/web/folders', methods=['POST'])
@login_required
def web_folders(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()
    return _api(lambda: {'folders': mail_service.folders(s, d.get('account'))})


@mail_bp.route(P + '/web/export', methods=['GET'])
@login_required
def web_mailbox_export(server_id):
    server = Server.query.get_or_404(server_id)

    def download():
        address = norm_address(request.args.get('account'))
        output = tempfile.TemporaryFile()
        try:
            mail_service.export_mailbox(server, address, output)
            output.seek(0)
            response = send_file(output, mimetype='application/zip', as_attachment=True,
                                 download_name=f'{address}-mail.zip', max_age=0)
            response.headers['Cache-Control'] = 'private, no-store'
            return response
        except BaseException:
            output.close()
            raise

    try:
        return download()
    except MailError as exc:
        return jsonify({'success': False, 'error': str(exc)}), 400


@mail_bp.route(P + '/web/import', methods=['POST'])
@login_required
def web_mailbox_import(server_id):
    server = Server.query.get_or_404(server_id)

    def restore():
        if request.content_length and request.content_length > MAIL_ARCHIVE_BYTES + 20 * 1024 * 1024:
            raise MailError('The upload exceeds the mailbox archive limit.')
        upload = request.files.get('archive')
        if not upload or not upload.filename:
            raise MailError('Choose a ShellMan mailbox ZIP or .eml file.')
        imported = mail_service.import_mailbox(server, request.form.get('account'), upload.stream,
                                               upload.filename, request.form.get('folder') or 'INBOX')
        audit('mail.import', target=request.form.get('account'), ok=True, detail=f'{imported} messages')
        return {'imported': imported}

    return _api(restore)


@mail_bp.route(P + '/web/messages', methods=['POST'])
@login_required
def web_messages(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()
    return _api(lambda: mail_service.messages(s, d.get('account'), d.get('mailbox') or 'INBOX',
                                              d.get('page') or 0, (d.get('query') or '').strip()))


@mail_bp.route(P + '/web/read', methods=['POST'])
@login_required
def web_read(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()
    return _api(lambda: {'message': mail_service.read(s, d.get('account'), d.get('mailbox') or 'INBOX', d.get('uid'))})


@mail_bp.route(P + '/web/attachment', methods=['GET'])
@login_required
def web_attachment(server_id):
    s = Server.query.get_or_404(server_id)
    try:
        name, ctype, data = mail_service.attachment(
            s, request.args.get('account'), request.args.get('mailbox') or 'INBOX',
            request.args.get('uid', type=int), request.args.get('idx', type=int))
    except MailError as e:
        return jsonify({'success': False, 'error': str(e)}), 400
    safe = name.replace('"', '').replace('\r', '').replace('\n', '')
    if request.args.get('inline') == '1':
        import mimetypes
        ct = (ctype or '').lower()
        if ct in ('application/octet-stream', ''):
            ct = (mimetypes.guess_type(safe)[0] or '').lower()
        hdr = {'Content-Disposition': f'inline; filename="{safe}"', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=300'}
        if ct in ('image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp', 'image/svg+xml'):
            hdr['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:"
            return Response(data, mimetype=ct, headers=hdr)
        if ct == 'application/pdf':
            return Response(data, mimetype=ct, headers=hdr)
        if ct.startswith('text/') or ct in ('application/json', 'application/xml', 'application/x-yaml'):
            hdr['Content-Security-Policy'] = "sandbox; default-src 'none'"
            return Response(data[:2 * 1024 * 1024], mimetype='text/plain', headers=hdr)
        return jsonify({'success': False, 'error': 'This file type has no preview. Download it instead.'}), 415
    return Response(data, mimetype='application/octet-stream',
                    headers={'Content-Disposition': f'attachment; filename="{safe}"', 'X-Content-Type-Options': 'nosniff'})


@mail_bp.route(P + '/web/flag', methods=['POST'])
@login_required
def web_flag(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()
    return _api(lambda: mail_service.flag(s, d.get('account'), d.get('mailbox') or 'INBOX', d.get('uids') or [],
                                          d.get('action'), d.get('dest')) or {})


@mail_bp.route(P + '/web/empty', methods=['POST'])
@login_required
def web_empty(server_id):
    s = Server.query.get_or_404(server_id)
    d = _body()
    return _api(lambda: mail_service.empty_folder(s, d.get('account'), d.get('mailbox') or '') or {})


@mail_bp.route(P + '/web/send', methods=['POST'])
@login_required
def web_send(server_id):
    s = Server.query.get_or_404(server_id)
    f = request.form

    def go():
        atts = [(u.filename or 'file', u.mimetype, u.read()) for u in request.files.getlist('files')]
        res = mail_service.send(
            s, f.get('account'), f.get('to', ''), f.get('cc', ''), f.get('bcc', ''), f.get('subject', ''),
            f.get('text', ''), f.get('html') or None, atts, f.get('in_reply_to', ''), f.get('references', ''))
        audit('mail.send', target=f'{s.name}: {f.get("account")}', ok=True)
        return res
    return _api(go)
