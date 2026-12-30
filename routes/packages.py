"""Package Updates: pending apt / dnf / yum updates, security updates flagged, one-click update with live output."""
import base64
import re
import shlex

from flask import Blueprint, jsonify, request

from models.server import Server
from routes.auth_helpers import login_required
from services.audit import audit
from services.remote import NEED_ROOT, err, register_job_routes, run_script, running_job, sections, start_job

packages_bp = Blueprint('packages', __name__)
register_job_routes(packages_bp, 'packages')

_PKG = re.compile(r'^[A-Za-z0-9][A-Za-z0-9+.\-_:]{0,127}$')

_DETECT = r'''
LC_ALL=C; export LC_ALL
if command -v apt-get >/dev/null 2>&1; then PM=apt
elif command -v dnf >/dev/null 2>&1; then PM=dnf
elif command -v yum >/dev/null 2>&1; then PM=yum
else PM=none; fi
echo "PM=$PM"
if [ -f /run/reboot-required ] || [ -f /var/run/reboot-required ]; then echo "REBOOT=1"; else echo "REBOOT=0"; fi
if [ "$PM" = apt ]; then
  echo "@@LIST"
  apt list --upgradable 2>/dev/null | grep -v '^Listing'
  echo "@@HELD"
  apt-mark showhold 2>/dev/null
  echo "@@STAMP"
  stat -c %Y /var/lib/apt/periodic/update-success-stamp 2>/dev/null || stat -c %Y /var/lib/apt/lists 2>/dev/null
elif [ "$PM" = dnf ] || [ "$PM" = yum ]; then
  echo "@@LIST"
  $PM -q check-update 2>/dev/null | grep -E '^[A-Za-z0-9_.+-]+\.[A-Za-z0-9_]+ +[^ ]+ +[^ ]+'
  echo "@@SEC"
  $PM -q check-update --security 2>/dev/null | grep -E '^[A-Za-z0-9_.+-]+\.[A-Za-z0-9_]+ +[^ ]+ +[^ ]+'
fi
echo "@@END"
'''


def parse(text):
    sec_ = sections(text, ['LIST', 'HELD', 'STAMP', 'SEC', 'END'])
    _section = lambda _t, n: sec_.get(n, '')
    pm = (re.search(r'^PM=(\w+)', text, re.M) or [None, 'none'])[1]
    reboot = 'REBOOT=1' in text
    items = []
    if pm == 'apt':
        for line in _section(text, 'LIST').splitlines():
            m = re.match(r'^(\S+?)/(\S+) (\S+) (\S+)(?: \[upgradable from: (\S+)\])?', line)
            if not m:
                continue
            name, suite, new, arch, old = m.groups()
            items.append({'name': name, 'current': old or '', 'new': new, 'arch': arch, 'source': suite,
                          'security': 'security' in suite.lower()})
    elif pm in ('dnf', 'yum'):
        sec = set()
        for line in _section(text, 'SEC').splitlines():
            p = line.split()
            if p:
                sec.add(p[0])
        for line in _section(text, 'LIST').splitlines():
            p = line.split()
            if len(p) < 3:
                continue
            nm, _, arch = p[0].rpartition('.')
            items.append({'name': nm or p[0], 'current': '', 'new': p[1], 'arch': arch, 'source': p[2], 'security': p[0] in sec})
    held = [h for h in _section(text, 'HELD').split() if h]
    stamp = _section(text, 'STAMP').strip()
    return {'manager': pm, 'reboot_required': reboot, 'packages': items, 'held': held,
            'list_updated': int(stamp) if stamp.isdigit() else None}


@packages_bp.route('/api/servers/<int:server_id>/packages', methods=['GET'])
@login_required
def list_packages(server_id):
    server = Server.query.get_or_404(server_id)
    code, out, e = run_script(server, _DETECT, timeout=90)
    if code not in (0, 1) and not out:
        return err(e or 'Could not read the package list.', 502)
    data = parse(out)
    job = running_job(server_id, 'packages')
    return jsonify({'success': True, 'running_job': job.id if job else None, **data})


def _commands(manager, action, names):
    """Return the shell command for an action (run as root by the caller)."""
    if manager == 'apt':
        env = 'DEBIAN_FRONTEND=noninteractive'
        opt = '-o Dpkg::Options::=--force-confold -o Dpkg::Options::=--force-confdef'
        if action == 'refresh':
            return f'{env} apt-get update'
        if action == 'all':
            return f'{env} apt-get -y {opt} upgrade'
        if action in ('selected', 'security'):
            return f'{env} apt-get -y {opt} install --only-upgrade ' + ' '.join(shlex.quote(n) for n in names)
    if manager in ('dnf', 'yum'):
        pm = manager
        if action == 'refresh':
            return f'{pm} -y makecache'
        if action == 'all':
            return f'{pm} -y upgrade'
        if action == 'security':
            return f'{pm} -y upgrade --security'
        if action == 'selected':
            return f'{pm} -y upgrade ' + ' '.join(shlex.quote(n) for n in names)
    return None


@packages_bp.route('/api/servers/<int:server_id>/packages/update', methods=['POST'])
@login_required
def update_packages(server_id):
    server = Server.query.get_or_404(server_id)
    data = request.get_json(silent=True) or {}
    action = data.get('action')
    if action not in ('refresh', 'all', 'security', 'selected'):
        return err('Choose what to update.')
    names = data.get('names') or []
    if action == 'selected':
        if not isinstance(names, list) or not names or len(names) > 500 or not all(isinstance(n, str) and _PKG.match(n) for n in names):
            return err('Select at least one package.')
    if running_job(server_id, 'packages'):
        return err('An update is already running on this server.', 409)
    code, out, _e = run_script(server, _DETECT, timeout=90)
    info = parse(out)
    manager = info['manager']
    if manager == 'none':
        return err('Neither apt nor dnf/yum was found on this server.')
    if action == 'security' and manager == 'apt':
        names = [p['name'] for p in info['packages'] if p['security']]
        if not names:
            return err('There are no pending security updates.')
    cmd = _commands(manager, action, names)
    if not cmd:
        return err('This action is not supported for this package manager.')
    full = NEED_ROOT + 'if [ "$(id -u)" = 0 ]; then sh -c ' + shlex.quote(cmd) + '; else sudo -n sh -c ' + shlex.quote(cmd) + '; fi\n' \
        'rc=$?; echo; echo "[exit code $rc]"; ' + \
        '[ -f /run/reboot-required ] && echo "A reboot is required to finish."; exit $rc'
    wrapped = 'echo ' + base64.b64encode(full.encode()).decode() + ' | base64 -d | sh'
    label = {'refresh': 'Refresh package list', 'all': 'Update all packages', 'security': 'Update security packages',
             'selected': f'Update {len(names)} package(s)'}[action]
    job = start_job(server, wrapped, 'packages', label, header=f'$ {cmd}\n\n')
    audit('packages.update', target=server.name, detail=f'{label} ({manager})')
    return jsonify({'success': True, 'job_id': job.id})
