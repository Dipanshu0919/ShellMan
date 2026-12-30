"""Log Search: search one or more log files and systemd units with a text or regular expression, and follow several live."""
import base64
import re
import shlex

from flask import Blueprint, jsonify, request

from models.server import Server
from routes.auth_helpers import login_required
from services.audit import audit
from services.remote import err, register_job_routes, run_script, running_job, start_job

logsearch_bp = Blueprint('logsearch', __name__)
register_job_routes(logsearch_bp, 'logsearch')

_UNIT = re.compile(r'^[A-Za-z0-9@:._\\-]{1,128}$')
_SINCE = {'15m': '15 min ago', '1h': '1 hour ago', '6h': '6 hours ago', '24h': '24 hours ago', '7d': '7 days ago', 'all': ''}
MAX_SOURCES = 8


def _sources(data):
    raw = data.get('sources') or []
    if not isinstance(raw, list) or not raw:
        raise ValueError('Choose at least one log file or unit.')
    if len(raw) > MAX_SOURCES:
        raise ValueError(f'Up to {MAX_SOURCES} sources at a time.')
    out = []
    for s in raw:
        kind = (s or {}).get('kind')
        if kind == 'file':
            p = (s.get('path') or '').strip()
            if not p or '\n' in p or '\x00' in p or len(p) > 1024:
                raise ValueError('A log file path is not valid.')
            out.append(('file', p))
        elif kind == 'journal':
            u = (s.get('unit') or '').strip()
            if not _UNIT.match(u):
                raise ValueError('A unit name is not valid.')
            out.append(('journal', u))
        else:
            raise ValueError('Unknown source.')
    return out


def _file_expr(path):
    """Shell word for a file path with ~ expanded on the server."""
    if path == '~' or path.startswith('~/'):
        return '"$HOME"' + shlex.quote(path[1:])
    return shlex.quote(path)


def _label(kind, v):
    t = v.rsplit('/', 1)[-1] if kind == 'file' else v + ' (journal)'
    return re.sub(r'[|&\\"$`]', '_', t)


@logsearch_bp.route('/api/servers/<int:server_id>/logsearch/sources', methods=['GET'])
@login_required
def sources(server_id):
    server = Server.query.get_or_404(server_id)
    script = r'''
echo "@@FILES"
for f in /var/log/*.log /var/log/*/*.log /var/log/syslog /var/log/messages /var/log/secure; do [ -f "$f" ] && echo "$f"; done 2>/dev/null | head -n 200
echo "@@UNITS"
systemctl list-units --type=service --no-legend --plain --all 2>/dev/null | awk '{print $1}' | sed 's/\.service$//' | head -n 400
echo "@@END"
'''
    code, out, e = run_script(server, script, timeout=30)
    if '@@END' not in out:
        return err(e or 'Could not list the logs.', 502)
    files = out.split('@@FILES\n', 1)[1].split('\n@@UNITS')[0].split()
    units = out.split('@@UNITS\n', 1)[1].split('\n@@END')[0].split()
    job = running_job(server_id, 'logsearch')
    return jsonify({'success': True, 'files': files, 'units': units, 'running_job': job.id if job else None})


@logsearch_bp.route('/api/servers/<int:server_id>/logsearch/search', methods=['POST'])
@login_required
def search(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.get_json(silent=True) or {}
    try:
        srcs = _sources(data)
    except ValueError as ex:
        return err(str(ex))
    pattern = data.get('pattern') or ''
    if not pattern or len(pattern) > 500 or '\n' in pattern:
        return err('Enter the text or expression to search for (up to 500 characters, one line).')
    regex = bool(data.get('regex'))
    if regex:
        try:
            re.compile(pattern)
        except re.error as ex:
            return err(f'The regular expression is not valid: {ex}')
    since = _SINCE.get(data.get('since') or 'all', '')
    try:
        ctx = max(0, min(5, int(data.get('context') or 0)))
        mx = max(10, min(2000, int(data.get('max') or 500)))
    except (TypeError, ValueError):
        return err('Context and limit must be numbers.')
    flags = '-n -I ' + ('-E' if regex else '-F') + (' -i' if data.get('ignore_case', True) else '') + (' -v' if data.get('invert') else '') + (f' -C {ctx}' if ctx else '')
    pat = shlex.quote(pattern)
    lines = ['LC_ALL=C; export LC_ALL']
    for i, (kind, v) in enumerate(srcs):
        lines.append(f'echo "@@SRC {i}"')
        if kind == 'file':
            f = _file_expr(v)
            lines.append(f'F={f}; if [ -r "$F" ]; then S=""; else S="sudo -n"; fi; $S tail -n 300000 "$F" 2>&1 | grep {flags} -m {mx} -e {pat} 2>/dev/null')
            lines.append(f'[ -e "$F" ] || echo "@@ERR No such file."')
        else:
            sc = f"--since {shlex.quote(since)}" if since else ''
            lines.append(f'(journalctl -u {shlex.quote(v)} {sc} --no-pager -o short-iso -n 300000 2>&1 || sudo -n journalctl -u {shlex.quote(v)} {sc} --no-pager -o short-iso -n 300000 2>&1) | grep {flags} -m {mx} -e {pat} 2>/dev/null')
    lines.append('echo "@@END"')
    code, out, e = run_script(server, '\n'.join(lines), timeout=120)
    if '@@END' not in out:
        return err(e or 'The search did not finish. Narrow the time range or the number of sources.', 504)
    results = []
    for i, (kind, v) in enumerate(srcs):
        seg = out.split(f'@@SRC {i}\n', 1)[1] if f'@@SRC {i}\n' in out else ''
        seg = re.split(r'\n@@SRC \d+\n|\n@@END', '\n' + seg)[0]
        lines_out = [ln for ln in seg.split('\n') if ln != '' and not ln.startswith('@@ERR')]
        error = 'No such file.' if '@@ERR' in seg else ''
        if lines_out and re.search(r'(Permission denied|No such file)', lines_out[0]) and len(lines_out) == 1:
            error, lines_out = lines_out[0], []
        results.append({'index': i, 'kind': kind, 'name': v, 'label': _label(kind, v), 'error': error,
                        'truncated': len([l for l in lines_out if re.match(r'^\d+[:-]', l)]) >= mx, 'lines': lines_out[:mx * (1 + 2 * ctx)]})
    audit('logsearch.search', target=server.name, detail=f"{len(srcs)} source(s)")
    return jsonify({'success': True, 'results': results})


@logsearch_bp.route('/api/servers/<int:server_id>/logsearch/tail', methods=['POST'])
@login_required
def tail(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.get_json(silent=True) or {}
    try:
        srcs = _sources(data)
    except ValueError as ex:
        return err(str(ex))
    if running_job(server_id, 'logsearch'):
        return err('A live log view is already running for this server. Stop it first.', 409)
    parts = []
    for kind, v in srcs:
        tag = shlex.quote(f'[{_label(kind, v)}] ')
        if kind == 'file':
            f = _file_expr(v)
            parts.append(f'( F={f}; if [ -r "$F" ]; then S=""; else S="sudo -n"; fi; $S tail -n 20 -F "$F" 2>&1 | sed -u "s|^|"{tag}"|" ) &')
        else:
            u = shlex.quote(v)
            parts.append(f'( (journalctl -u {u} -n 20 -f --no-pager -o short-iso 2>&1 || sudo -n journalctl -u {u} -n 20 -f --no-pager -o short-iso 2>&1) | sed -u "s|^|"{tag}"|" ) &')
    script = '\n'.join(parts) + '\nwait\n'
    wrapped = 'echo ' + base64.b64encode(script.encode()).decode() + ' | base64 -d | sh'
    job = start_job(server, wrapped, 'logsearch', 'Live logs', timeout=6 * 3600)
    audit('logsearch.tail', target=server.name, detail=f"{len(srcs)} source(s)")
    return jsonify({'success': True, 'job_id': job.id})
