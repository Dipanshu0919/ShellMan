"""Disk Usage Analyzer: how much space each folder and file under a path uses (like ncdu), for a treemap."""
import shlex

from flask import Blueprint, jsonify, request

from models.server import Server
from routes.auth_helpers import login_required
from services.audit import audit
from services.remote import err, run_script

diskusage_bp = Blueprint('diskusage', __name__)


def _script(path, limit):
    # "~" and "~/x" are expanded on the server; everything else is quoted.
    if path == '~' or path.startswith('~/'):
        target = '"$HOME"' + shlex.quote(path[1:]) if len(path) > 1 else '"$HOME"'
    else:
        target = shlex.quote(path)
    return f'''
LC_ALL=C; export LC_ALL
T={target}
[ -d "$T" ] || {{ echo "NOTDIR"; exit 3; }}
T=$(cd "$T" && pwd -P)
echo "PATH=$T"
echo "@@DF"
df -P -B1 "$T" 2>/dev/null | tail -n 1
echo "@@DU"
timeout 100 nice -n 10 du -x -a -B1 --max-depth=1 -- "$T" 2>/dev/null | sort -rn | head -n {limit + 1}
echo "@@TYPES"
cd "$T" && for f in .[!.]* ..?* *; do [ -e "$f" ] || [ -L "$f" ] || continue; if [ -L "$f" ]; then echo "l $f"; elif [ -d "$f" ]; then echo "d $f"; else echo "f $f"; fi; done 2>/dev/null | head -n 5000
echo "@@END"
'''


@diskusage_bp.route('/api/servers/<int:server_id>/diskusage', methods=['GET'])
@login_required
def usage(server_id):
    server = Server.query.get_or_404(server_id)
    path = (request.args.get('path') or '~').strip()
    if not path or '\n' in path or '\x00' in path or len(path) > 1024:
        return err('Enter a folder path.')
    code, out, e = run_script(server, _script(path, 200), timeout=130)
    if 'NOTDIR' in out:
        return err('That folder does not exist on the server.', 404)
    if '@@END' not in out:
        return err(e or 'The scan did not finish. Try a smaller folder.', 504)
    real = ''
    for ln in out.splitlines():
        if ln.startswith('PATH='):
            real = ln[5:]
            break
    df = out.split('@@DF\n', 1)[1].split('\n@@DU')[0].split() if '@@DF' in out else []
    fs = {}
    if len(df) >= 6 and df[1].isdigit():
        fs = {'device': df[0], 'size': int(df[1]), 'used': int(df[2]), 'avail': int(df[3]), 'mount': df[5]}
    du = out.split('@@DU\n', 1)[1].split('\n@@TYPES')[0].splitlines() if '@@DU' in out else []
    types = {}
    if '@@TYPES' in out:
        for ln in out.split('@@TYPES\n', 1)[1].split('\n@@END')[0].splitlines():
            if len(ln) > 2:
                types[ln[2:]] = ln[0]
    total, items = 0, []
    for ln in du:
        size, _, p = ln.partition('\t')
        if not size.isdigit():
            continue
        size = int(size)
        if p == real:
            total = size
            continue
        name = p[len(real):].lstrip('/') if p.startswith(real) else p
        if not name or '/' in name:
            continue
        items.append({'name': name, 'size': size, 'type': {'d': 'dir', 'l': 'link', 'f': 'file'}.get(types.get(name), 'dir')})
    shown = sum(i['size'] for i in items)
    audit('diskusage.scan', target=server.name, detail=real)
    return jsonify({'success': True, 'path': real, 'total': total, 'items': items, 'other': max(0, total - shown), 'fs': fs,
                    'parent': real.rsplit('/', 1)[0] or '/' if real != '/' else None})
