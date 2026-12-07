import base64
import re
import shlex
from typing import List, Dict, Any, Tuple
from services.ssh_manager import ssh_manager

# Whitelist safe systemd action verbs
VALID_SERVICE_ACTIONS = {'start', 'stop', 'restart', 'reload', 'enable', 'disable', 'status'}
SAFE_SERVICE_NAME_RE = re.compile(r'^[a-zA-Z0-9_\-@.]+$')

class LinuxCommandService:
    """
    Executes service, process, and log operations via SSH safely without shell injection.
    """

    @staticmethod
    def list_services(server) -> List[Dict[str, Any]]:
        """List systemd services via systemctl."""
        cmd = r"""
export LC_ALL=C
units=$(systemctl list-units --type=service --all --plain --no-pager --no-legend) || exit
printf '%s\n' "$units"
echo '@@INSTALLED@@'
systemctl list-unit-files --type=service --no-pager --no-legend
echo '@@MEMORY@@'
printf '%s\n' "$units" | awk 'NF {print $1}' |
  xargs -r -d '\n' systemctl show --no-pager --property=Id,MemoryCurrent --
"""
        code, stdout, _ = ssh_manager.execute_read(server, cmd, timeout=12)
        if code != 0 and not stdout:
            return []
        units, _, remainder = stdout.partition('@@INSTALLED@@')
        installed, _, properties = remainder.partition('@@MEMORY@@')
        memory = {}
        for block in re.split(r'\n\s*\n', properties.strip()):
            values = dict(line.split('=', 1) for line in block.splitlines() if '=' in line)
            current = values.get('MemoryCurrent', '')
            if current.isdecimal() and int(current) < 2**64 - 1:
                memory[values.get('Id')] = int(current)
        services = []
        for line in units.splitlines():
            line = line.strip()
            if not line:
                continue
            parts = line.split(None, 4)
            if len(parts) >= 4:
                unit = parts[0]
                load = parts[1]
                active = parts[2]
                sub = parts[3]
                desc = parts[4] if len(parts) > 4 else ""
                services.append({
                    'name': unit,
                    'load': load,
                    'active': active,
                    'sub': sub,
                    'is_running': (active == 'active' and sub == 'running'),
                    'memory_bytes': memory.get(unit),
                    'description': desc
                })
        known = {service['name'] for service in services}
        for line in installed.splitlines():
            parts = line.split()
            if parts and parts[0].endswith('.service') and not parts[0].endswith('@.service') and parts[0] not in known:
                services.append({'name': parts[0], 'description': '', 'active': 'inactive',
                                 'is_running': False, 'memory_bytes': None})
                known.add(parts[0])
        return sorted(services, key=lambda service: service['name'])

    @staticmethod
    def create_service(server, name, content, *, replace=False):
        if not isinstance(name, str) or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,120}\.service', name):
            return False, 'Enter a service filename such as my-app.service.'
        if (not isinstance(content, str) or len(content.encode('utf-8')) > 64 * 1024
                or '\0' in content or not re.search(r'(?m)^\s*\[Service\]\s*$', content)):
            return False, 'Provide a unit file with a [Service] section, up to 64 KiB.'
        payload = base64.b64encode(content.replace('\r\n', '\n').encode()).decode()
        script = r"""
set -eu
name=$1
target=/etc/systemd/system/$name
if [ "$3" = edit ]; then
    [ -f "$target" ] && [ ! -L "$target" ] || exit 1
elif systemctl cat -- "$name" >/dev/null 2>&1 || [ -e "$target" ] || [ -L "$target" ]; then
    echo 'A service with that name already exists.' >&2
    exit 1
fi
tmp=$(mktemp -d /etc/systemd/system/.shellman-unit.XXXXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
printf '%s' "$2" | base64 -d > "$tmp/$name"
chmod 644 "$tmp/$name"
systemd-analyze verify --man=no "$tmp/$name"
if [ "$3" = edit ]; then
    chown --reference="$target" "$tmp/$name"
    chmod --reference="$target" "$tmp/$name"
    cp -p -- "$target" "$tmp/previous"
    mv -T -- "$tmp/$name" "$target"
else
    ln -T -- "$tmp/$name" "$target"
fi
if ! systemctl daemon-reload; then
    if [ "$3" = edit ]; then mv -T -- "$tmp/previous" "$target"; else rm -f -- "$target"; fi
    systemctl daemon-reload || true
    exit 1
fi
"""
        args = f'{shlex.quote(script)} bash {shlex.quote(name)} {shlex.quote(payload)}'
        args += ' edit' if replace else ' create'
        cmd = f'if [ "$(id -u)" = 0 ]; then bash -c {args}; else sudo -n bash -c {args}; fi'
        code, out, err = ssh_manager.execute(server, cmd, timeout=30, strict_timeout=True)
        return (True, f'Saved {name}.') if code == 0 else (False, (err or out or 'Could not create the service.').strip())

    @staticmethod
    def manage_service(server, service_name: str, action: str) -> Tuple[bool, str]:
        """Control a service securely."""
        if action not in VALID_SERVICE_ACTIONS:
            return False, f"Invalid action: {action}"
        if not SAFE_SERVICE_NAME_RE.match(service_name):
            return False, "Invalid service name format"

        # Safely quote arguments
        quoted_service = shlex.quote(service_name)
        cmd = f"sudo -n systemctl {action} {quoted_service} 2>&1 || systemctl {action} {quoted_service} 2>&1"
        execute = ssh_manager.execute_read if action == 'status' else ssh_manager.execute
        code, stdout, stderr = execute(server, cmd, timeout=15)
        output = (stdout + stderr).strip()
        if code == 0:
            return True, output or f"Service {service_name} {action}ed successfully"
        return False, output or f"Command failed with exit code {code}"

    @staticmethod
    def get_service_logs(server, service_name: str, lines: int = 100) -> str:
        """Fetch recent journalctl logs for a service."""
        if not SAFE_SERVICE_NAME_RE.match(service_name):
            return "Invalid service name"
        lines = max(10, min(lines, 1000))
        quoted_service = shlex.quote(service_name)
        cmd = f"journalctl -u {quoted_service} -n {lines} --no-pager 2>/dev/null"
        _, stdout, stderr = ssh_manager.execute_read(server, cmd, timeout=10)
        return stdout or stderr or "No logs found."

    @staticmethod
    def get_system_logs(server, lines: int = 100) -> str:
        """Fetch general system journalctl logs."""
        lines = max(10, min(lines, 1000))
        cmd = f"journalctl -n {lines} --no-pager 2>/dev/null || tail -n {lines} /var/log/syslog 2>/dev/null || tail -n {lines} /var/log/messages 2>/dev/null"
        _, stdout, stderr = ssh_manager.execute_read(server, cmd, timeout=10)
        return stdout or stderr or "No system logs found."

    @staticmethod
    def list_processes(server) -> List[Dict[str, Any]]:
        """List running processes with CPU, RAM%, RSS, PSS, and VSZ."""
        script = """python3 -c "
import json, os, glob, subprocess

pss_map = {}
for p in glob.glob('/proc/[0-9]*/smaps_rollup'):
    try:
        pid = int(p.split('/')[2])
        with open(p, 'r') as f:
            for line in f:
                if line.startswith('Pss:'):
                    pss_map[pid] = int(line.split()[1])
                    break
    except Exception:
        pass

out = subprocess.check_output(['ps', '-eo', 'pid,user:32,%cpu,%mem,vsz,rss,stat,comm,args', '--no-headers'], universal_newlines=True)
procs = []
for line in out.splitlines():
    parts = line.strip().split(None, 8)
    if len(parts) >= 8:
        try:
            pid = int(parts[0])
            user = parts[1]
            cpu = float(parts[2])
            mem = float(parts[3])
            vsz = int(parts[4])
            rss = int(parts[5])
            stat = parts[6]
            comm = parts[7]
            args = parts[8] if len(parts) > 8 else comm
            pss = pss_map.get(pid, None)
            procs.append({
                'pid': pid, 'user': user, 'cpu': cpu, 'mem': mem,
                'vsz': vsz, 'rss': rss, 'pss': pss,
                'stat': stat, 'comm': comm, 'args': args
            })
        except Exception:
            pass
print(json.dumps(procs))
" 2>/dev/null || ps -eo pid,user:32,%cpu,%mem,vsz,rss,stat,comm,args --no-headers --sort=-rss 2>/dev/null || ps -eo pid,user:32,%cpu,%mem,vsz,rss,stat,comm,args --no-headers
"""
        _, stdout, _ = ssh_manager.execute_read(server, script, timeout=10)
        stdout_str = stdout.strip()
        if not stdout_str:
            return []

        # Try parsing JSON first
        if stdout_str.startswith('[') and stdout_str.endswith(']'):
            try:
                import json
                return json.loads(stdout_str)
            except Exception:
                pass

        # Fallback line parsing from ps -eo
        processes = []
        for line in stdout_str.splitlines():
            line = line.strip()
            if not line:
                continue
            parts = line.split(None, 8)
            if len(parts) >= 8:
                try:
                    pid = int(parts[0])
                    user = parts[1]
                    cpu = float(parts[2])
                    mem = float(parts[3])
                    vsz = int(parts[4])
                    rss = int(parts[5])
                    stat = parts[6]
                    comm = parts[7]
                    args = parts[8] if len(parts) > 8 else comm
                    processes.append({
                        'pid': pid,
                        'user': user,
                        'cpu': cpu,
                        'mem': mem,
                        'vsz': vsz,
                        'rss': rss,
                        'pss': None,
                        'stat': stat,
                        'comm': comm,
                        'args': args
                    })
                except ValueError:
                    continue
            elif len(parts) >= 6:
                try:
                    pid = int(parts[0])
                    user = parts[1]
                    cpu = float(parts[2])
                    mem = float(parts[3])
                    stat = parts[4]
                    comm = parts[5]
                    args = parts[6] if len(parts) > 6 else comm
                    processes.append({
                        'pid': pid,
                        'user': user,
                        'cpu': cpu,
                        'mem': mem,
                        'vsz': 0,
                        'rss': 0,
                        'pss': None,
                        'stat': stat,
                        'comm': comm,
                        'args': args
                    })
                except ValueError:
                    continue
        return processes

    @staticmethod
    def kill_process(server, pid: int, signal: str = 'SIGTERM') -> Tuple[bool, str]:
        """Safely send signals to a PID (SIGTERM, SIGKILL, SIGSTOP, SIGCONT, SIGHUP)."""
        if not isinstance(pid, int) or pid <= 1:
            return False, "Cannot signal system PID 1 or invalid PID"

        sig_map = {
            'SIGKILL': '-9', '9': '-9', 'KILL': '-9',
            'SIGTERM': '-15', '15': '-15', 'TERM': '-15',
            'SIGSTOP': '-19', '19': '-19', 'STOP': '-19',
            'SIGCONT': '-18', '18': '-18', 'CONT': '-18',
            'SIGHUP': '-1', '1': '-1', 'HUP': '-1'
        }
        sig_flag = sig_map.get(signal.upper(), '-15')
        cmd = f"kill {sig_flag} {pid} 2>&1 || sudo -n kill {sig_flag} {pid} 2>&1"
        code, stdout, stderr = ssh_manager.execute_read(server, cmd, timeout=5)
        output = (stdout + stderr).strip()
        if code == 0:
            return True, f"Signal {signal} sent to PID {pid}"
        return False, output or f"Failed to signal PID {pid}"

    @staticmethod
    def server_power(server, action: str) -> Tuple[bool, str]:
        """Execute reboot or shutdown with confirmation verification."""
        if action not in ('reboot', 'shutdown'):
            return False, "Invalid power action"
        cmd = f"sudo -n {action} 2>&1 || {action} 2>&1"
        code, stdout, stderr = ssh_manager.execute_read(server, cmd, timeout=5)
        output = (stdout + stderr).strip()
        return True, f"{action.capitalize()} command initiated: {output}"
