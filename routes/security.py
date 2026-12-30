"""Security view: failed and successful SSH logins and a few SSH settings. Firewall, fail2ban and ports live in their own apps."""
import ipaddress
import re
from collections import Counter

from flask import Blueprint, jsonify, request

from models.server import Server
from routes.auth_helpers import login_required
from services.remote import err, run_script, sections

security_bp = Blueprint('security', __name__)

# Needs a log source the SSH user may read. Order: journald (ssh / sshd), then the auth log file, each with sudo as a fallback.
_COLLECT = r'''
LC_ALL=C; export LC_ALL
HOURS=__HOURS__
echo "@@AUTH"
J=""
if command -v journalctl >/dev/null 2>&1; then
  J=$(journalctl -u ssh -u sshd --since "$HOURS hours ago" --no-pager -o short-iso 2>/dev/null | grep -v '^-- ')
  [ -n "$J" ] || J=$(sudo -n journalctl -u ssh -u sshd --since "$HOURS hours ago" --no-pager -o short-iso 2>/dev/null | grep -v '^-- ')
fi
if [ -n "$J" ]; then printf '%s\n' "$J" | tail -n 30000; else
  for f in /var/log/auth.log /var/log/secure; do
    if [ -r "$f" ]; then tail -n 30000 "$f"; break
    elif [ -e "$f" ] && sudo -n true 2>/dev/null; then sudo -n tail -n 30000 "$f"; break; fi
  done
fi
echo "@@SSHD"
(sshd -T 2>/dev/null || sudo -n sshd -T 2>/dev/null) | grep -iE '^(permitrootlogin|passwordauthentication|pubkeyauthentication|port|maxauthtries|permitemptypasswords) '
echo "@@END"
'''

_FAILED = [
    re.compile(r'Failed (?:password|publickey|keyboard-interactive/pam) for (?:invalid user )?(\S+) from (\S+)'),
    re.compile(r'Invalid user (\S*) from (\S+)'),
    re.compile(r'authentication failure;.*rhost=(\S+)(?:\s+user=(\S+))?'),
    re.compile(r'Connection closed by authenticating user (\S+) (\S+)'),
    re.compile(r'Disconnected from authenticating user (\S+) (\S+)'),
]
_OK = re.compile(r'Accepted (password|publickey|keyboard-interactive/pam) for (\S+) from (\S+)')
_TS = re.compile(r'^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}|[A-Z][a-z]{2}\s+\d+\s+\d{2}:\d{2}:\d{2})')

def _valid_ip(s):
    try:
        ipaddress.ip_address(s.strip('[]'))
        return True
    except ValueError:
        return False


def parse_auth(text):
    by_ip, by_user, events, ok = Counter(), Counter(), [], []
    for line in text.splitlines():
        ts = _TS.match(line)
        when = ts.group(1) if ts else ''
        m = _OK.search(line)
        if m:
            ok.append({'time': when, 'method': m.group(1).replace('keyboard-interactive/pam', 'password'), 'user': m.group(2), 'ip': m.group(3)})
            continue
        for i, rx in enumerate(_FAILED):
            f = rx.search(line)
            if not f:
                continue
            if i == 2:
                ip, user = f.group(1), f.group(2) or ''
            else:
                user, ip = f.group(1), f.group(2)
            if not _valid_ip(ip):
                break
            by_ip[ip] += 1
            if user:
                by_user[user] += 1
            events.append({'time': when, 'user': user, 'ip': ip})
            break
    return {'failed_total': len(events), 'top_ips': [{'ip': k, 'count': v} for k, v in by_ip.most_common(15)],
            'top_users': [{'user': k, 'count': v} for k, v in by_user.most_common(10)],
            'recent_failed': events[-40:][::-1], 'recent_ok': ok[-15:][::-1], 'unique_ips': len(by_ip)}


def hints(ssh):
    out = []
    g = {}
    for ln in ssh.splitlines():
        k, _, v = ln.partition(' ')
        g[k.lower()] = v.strip().lower()
    if g.get('permitrootlogin') in ('yes',):
        out.append({'level': 'bad', 'text': 'SSH allows root to log in with a password (PermitRootLogin yes).'})
    if g.get('passwordauthentication') == 'yes':
        out.append({'level': 'warn', 'text': 'SSH accepts passwords (PasswordAuthentication yes). Keys only is safer.'})
    if g.get('permitemptypasswords') == 'yes':
        out.append({'level': 'bad', 'text': 'SSH allows empty passwords.'})
    return out


@security_bp.route('/api/servers/<int:server_id>/security', methods=['GET'])
@login_required
def overview(server_id):
    server = Server.query.get_or_404(server_id)
    hours = request.args.get('hours', 24, type=int)
    hours = hours if hours in (1, 6, 24, 72, 168) else 24
    code, out, e = run_script(server, _COLLECT.replace('__HOURS__', str(hours)), timeout=60)
    if '@@END' not in out:
        return err(e or 'Could not read the security data.', 502)
    sec = sections(out, ['AUTH', 'SSHD', 'END'])
    auth_txt = sec.get('AUTH', '')
    ssh = sec.get('SSHD', '').strip()
    return jsonify({'success': True, 'hours': hours, 'auth_readable': bool(auth_txt.strip()), 'auth': parse_auth(auth_txt),
                    'ssh_config': dict(ln.split(None, 1) for ln in ssh.splitlines() if ' ' in ln),
                    'hints': hints(ssh)})
