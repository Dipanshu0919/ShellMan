"""Port -> App: who is listening on a port, and is it a ShellMan process, a Docker container or a systemd service.

Two views use the same result format:
  * the VPS view runs `ss`, `ps`, /proc and `docker ps` over SSH on the selected server,
  * the local view looks at the computer that runs ShellMan itself (administrators only, see routes/ports.py).
"""
import os
import re
import shlex
import subprocess

from services.ssh_manager import ssh_manager

_SS_PROC = re.compile(r'\("([^"]*)",pid=(\d+)')
_SERVICE = re.compile(r'([A-Za-z0-9:_.@\\-]+\.service)')
_CONTAINER = re.compile(r'(?:docker[-/]|libpod-|cri-containerd-|containerd/|/docker/)([0-9a-f]{12,64})')
_PUB = re.compile(r':(\d+)(?:-(\d+))?->')
_DOCKER_FMT = '{{.ID}}|{{.Names}}|{{.Image}}|{{.Ports}}|{{.Status}}'


def _split_addr(text):
    text = re.sub(r'%[^:\]]+', '', text)
    host, _, port = text.rpartition(':')
    return host.strip('[]') or '*', port


def parse_ss(text):
    """`ss -H -ltnup` output -> list of dicts (one per proto/address/port, pids merged)."""
    out = {}
    for line in (text or '').splitlines():
        parts = line.split(None, 6)
        if len(parts) < 6 or parts[0] not in ('tcp', 'udp'):
            continue
        host, port = _split_addr(parts[4])
        if not port.isdigit():
            continue
        key = (parts[0], host, int(port))
        rec = out.setdefault(key, {'proto': parts[0], 'address': host, 'port': int(port), 'pids': [], 'names': []})
        if len(parts) == 7:
            for name, pid in _SS_PROC.findall(parts[6]):
                if int(pid) not in rec['pids']:
                    rec['pids'].append(int(pid))
                    rec['names'].append(name)
    rows = list(out.values())
    for r in rows:
        r['loopback'] = r['address'] in ('127.0.0.1', '::1') or r['address'].startswith('127.')
    rows.sort(key=lambda r: (r['port'], r['proto'], r['address']))
    return rows


def parse_docker(text):
    boxes = []
    for line in (text or '').splitlines():
        p = line.split('|')
        if len(p) < 5:
            continue
        ports = set()
        for a, b in _PUB.findall(p[3]):
            lo, hi = int(a), int(b or a)
            if hi - lo < 2000:
                ports.update(range(lo, hi + 1))
        boxes.append({'id': p[0], 'name': p[1], 'image': p[2], 'ports': p[3], 'status': '|'.join(p[4:]), 'published': ports})
    return boxes


def _unit_from_cgroup(cg):
    found = _SERVICE.findall(cg or '')
    found = [u for u in found if not u.startswith('user@') and not u.startswith('user-runtime-dir@')]
    return found[-1] if found else ''


def _container_for(rec, boxes):
    m = _CONTAINER.search(rec.get('cgroup') or '')
    if m:
        for b in boxes:
            if m.group(1).startswith(b['id']) or b['id'].startswith(m.group(1)[:12]):
                return b
    for b in boxes:
        if rec['port'] in b['published']:
            return b
    return None


def classify(rec, boxes, is_shellman):
    """Add kind / unit / container / commands to one listener."""
    box = _container_for(rec, boxes) if boxes is not None else None
    unit = _unit_from_cgroup(rec.get('cgroup'))
    proc = (rec.get('process') or '').lower()
    if box or proc == 'docker-proxy':
        kind = 'container'
    elif is_shellman:
        kind = 'shellman'
    elif unit:
        kind = 'service'
    elif rec.get('process'):
        kind = 'process'
    else:
        kind = 'unknown'
    rec['kind'] = kind
    rec['unit'] = unit
    rec['container'] = ({k: box[k] for k in ('id', 'name', 'image', 'ports', 'status')} if box else None)
    cmds = []
    if box:
        cmds += [f"docker logs -f --tail 200 {shlex.quote(box['name'])}", f"docker inspect {shlex.quote(box['name'])}"]
    if unit:
        cmds += [f"journalctl -u {shlex.quote(unit)} -n 200 -f", f"systemctl status {shlex.quote(unit)}"]
    if rec.get('pid') and not box:
        cmds.append(f"ls -l /proc/{int(rec['pid'])}/cwd /proc/{int(rec['pid'])}/exe")
    rec['commands'] = cmds
    return rec


# ───────────────────────── VPS view (over SSH)
def _run(server, cmd, timeout=20):
    code, out, err = ssh_manager.execute(server, cmd, timeout=timeout, use_lock=False)
    return code, out or '', err or ''


def scan_remote(server, port=None):
    code, out, err = _run(server, '(sudo -n ss -H -ltnup 2>/dev/null || ss -H -ltnup 2>/dev/null); echo "@@END"')
    if '@@END' not in out:
        return {'error': (err or out or 'Could not run ss on the server.').strip()[:300]}
    rows = parse_ss(out.split('@@END')[0])
    if not rows and 'command not found' in (err or ''):
        return {'error': 'The server has no "ss" command (install iproute2).'}
    hidden = any(not r['pids'] for r in rows)
    if port is None:
        for r in rows:
            r['process'] = ', '.join(dict.fromkeys(r['names']))
            r['kind'] = 'container' if r['process'] == 'docker-proxy' else ('process' if r['process'] else 'unknown')
        return {'listeners': rows, 'hidden': hidden}
    rows = [r for r in rows if r['port'] == port]
    pids = sorted({p for r in rows for p in r['pids']})[:12]
    script = ['LC_ALL=C']
    for p in pids:
        script.append(f'echo "@@PID {int(p)}"; ps -o user= -o args= -p {int(p)} 2>/dev/null | head -c 700; echo; echo "@@CG"; head -c 700 /proc/{int(p)}/cgroup 2>/dev/null; echo "@@CWD"; readlink /proc/{int(p)}/cwd 2>/dev/null')
    script.append(f'echo "@@DOCKER"; (docker ps --format \'{_DOCKER_FMT}\' 2>/dev/null || sudo -n docker ps --format \'{_DOCKER_FMT}\' 2>/dev/null); echo "@@END"')
    code, out, err = _run(server, '; '.join(script))
    info, boxes = {}, []
    head, _, dock = out.partition('@@DOCKER')
    boxes = parse_docker(dock.split('@@END')[0])
    docker_ok = bool(boxes) or 'docker' not in (err or '').lower()
    for chunk in head.split('@@PID ')[1:]:
        pid = int(chunk.split('\n', 1)[0].strip() or 0)
        rest = chunk.split('\n', 1)[1] if '\n' in chunk else ''
        ps_part, _, rest = rest.partition('@@CG')
        cg, _, cwd = rest.partition('@@CWD')
        ps_part = ps_part.strip()
        user, _, args = ps_part.partition(' ')
        info[pid] = {'user': user, 'args': args.strip(), 'cgroup': cg.strip(), 'cwd': cwd.strip()}
    result = []
    if not rows:
        # nothing listens, but a container may still publish the port (docker-proxy hidden without root)
        for b in boxes:
            if port in b['published']:
                result.append(classify({'proto': 'tcp', 'address': '*', 'port': port, 'loopback': False, 'pids': [], 'process': 'docker-proxy', 'pid': 0}, boxes, False))
        return {'listeners': result, 'hidden': hidden, 'docker': docker_ok}
    for r in rows:
        pid = r['pids'][0] if r['pids'] else 0
        d = info.get(pid, {})
        rec = dict(r)
        rec.update({'pid': pid, 'process': r['names'][0] if r['names'] else '', 'user': d.get('user', ''), 'args': d.get('args', ''),
                    'cwd': d.get('cwd', ''), 'cgroup': d.get('cgroup', '')})
        blob = (rec['args'] + ' ' + rec['cwd']).lower()
        result.append(classify(rec, boxes, 'shellman' in blob))
        rec.pop('cgroup', None)
    return {'listeners': result, 'hidden': hidden, 'docker': docker_ok}


# ───────────────────────── local view (the computer that runs ShellMan)
def _local_cmd(args, timeout=6):
    try:
        r = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
        return r.returncode, r.stdout
    except Exception as e:
        return 127, str(e)


def _local_proc(pid):
    d = {'user': '', 'args': '', 'cwd': '', 'cgroup': ''}
    try:
        with open(f'/proc/{pid}/cmdline', 'rb') as f:
            d['args'] = f.read(700).replace(b'\0', b' ').decode('utf-8', 'replace').strip()
    except OSError:
        pass
    try:
        with open(f'/proc/{pid}/cgroup') as f:
            d['cgroup'] = f.read(700)
    except OSError:
        pass
    try:
        d['cwd'] = os.readlink(f'/proc/{pid}/cwd')
    except OSError:
        pass
    try:
        import pwd
        d['user'] = pwd.getpwuid(os.stat(f'/proc/{pid}').st_uid).pw_name
    except Exception:
        pass
    return d


def _parse_lsof(text):
    rows = {}
    for line in (text or '').splitlines()[1:]:
        p = line.split()
        if len(p) < 9 or not p[1].isdigit():
            continue
        name = p[8]
        host, port = _split_addr(name)
        if not port.isdigit():
            continue
        key = ('tcp', host, int(port))
        r = rows.setdefault(key, {'proto': 'tcp', 'address': host, 'port': int(port), 'pids': [], 'names': []})
        if int(p[1]) not in r['pids']:
            r['pids'].append(int(p[1]))
            r['names'].append(p[0])
    out = list(rows.values())
    for r in out:
        r['loopback'] = r['address'] in ('127.0.0.1', '::1', 'localhost')
    return sorted(out, key=lambda r: r['port'])


def scan_local(port=None):
    code, out = _local_cmd(['ss', '-H', '-ltnup'])
    if code == 0:
        rows = parse_ss(out)
    else:
        code, out = _local_cmd(['lsof', '-nP', '-iTCP', '-sTCP:LISTEN'])
        if code not in (0, 1) or 'COMMAND' not in out:
            return {'error': 'This computer has neither "ss" nor "lsof", so ports cannot be listed here.'}
        rows = _parse_lsof(out)
    hidden = any(not r['pids'] for r in rows)
    if port is None:
        for r in rows:
            r['process'] = ', '.join(dict.fromkeys(r['names']))
            r['kind'] = 'container' if r['process'] == 'docker-proxy' else ('process' if r['process'] else 'unknown')
        return {'listeners': rows, 'hidden': hidden}
    rows = [r for r in rows if r['port'] == port]
    code, dock = _local_cmd(['docker', 'ps', '--format', _DOCKER_FMT])
    boxes = parse_docker(dock) if code == 0 else []
    mine = {os.getpid(), os.getppid()}
    result = []
    for r in rows:
        pid = r['pids'][0] if r['pids'] else 0
        d = _local_proc(pid) if pid else {}
        rec = dict(r)
        rec.update({'pid': pid, 'process': r['names'][0] if r['names'] else '', 'user': d.get('user', ''), 'args': d.get('args', ''),
                    'cwd': d.get('cwd', ''), 'cgroup': d.get('cgroup', '')})
        is_me = bool(pid) and (pid in mine or (bool(d.get('cwd')) and d['cwd'] == os.getcwd()))
        result.append(classify(rec, boxes, is_me))
        rec.pop('cgroup', None)
    if not rows:
        for b in boxes:
            if port in b['published']:
                result.append(classify({'proto': 'tcp', 'address': '*', 'port': port, 'loopback': False, 'pids': [], 'process': 'docker-proxy', 'pid': 0}, boxes, False))
    return {'listeners': result, 'hidden': hidden, 'docker': code == 0}
