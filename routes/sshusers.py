"""Users & SSH Keys: list the login accounts on a server, manage their authorized_keys, disable / enable, create.
Administrators only: adding a key to an account is the same as giving a person that account."""
import base64
import hashlib
import re
import shlex
from datetime import datetime

from flask import Blueprint, jsonify, request

from models.server import Server
from routes.auth_helpers import get_current_user, login_required
from services.audit import audit
from services.remote import NEED_ROOT, err, run_script

sshusers_bp = Blueprint('sshusers', __name__)

_USER = re.compile(r'^[a-z_][a-z0-9_-]{0,31}$')
_KEY = re.compile(r'^(ssh-ed25519|ssh-rsa|ssh-dss|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com)\s+([A-Za-z0-9+/]+={0,3})(?:\s+([^\r\n]{0,200}))?$')
_KEYLINE = re.compile(r'(?:^|\s)((?:sk-)?(?:ssh-[a-z0-9]+|ecdsa-sha2-nistp\d+)(?:@openssh\.com)?)\s+([A-Za-z0-9+/]+={0,3})(?:\s+(.*))?$')

_LIST = r'''
LC_ALL=C; export LC_ALL
echo "ME=$(id -un)"
if [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null; then echo "ROOT=1"; else echo "ROOT=0"; fi
getent passwd | awk -F: '($3>=1000 && $3<60000) || $3==0' | while IFS=: read u x uid gid gecos home shell; do
  echo "@@USER"
  echo "NAME=$u"; echo "UID=$uid"; echo "HOME=$home"; echo "SHELL=$shell"
  echo "GROUPS=$(id -nG "$u" 2>/dev/null)"
  E=$( (chage -l "$u" 2>/dev/null || sudo -n chage -l "$u" 2>/dev/null) | sed -n 's/^Account expires[^:]*: *//p' | head -n1)
  echo "EXPIRES=$E"
  L=$( (passwd -S "$u" 2>/dev/null || sudo -n passwd -S "$u" 2>/dev/null) | awk '{print $2}')
  echo "PW=$L"
  LAST=$(last -n 1 -w -F "$u" 2>/dev/null | head -n 1 | grep -v '^$' | grep -v '^wtmp')
  echo "LAST=$LAST"
  echo "@@KEYS"
  f="$home/.ssh/authorized_keys"
  cat "$f" 2>/dev/null || sudo -n cat "$f" 2>/dev/null
  echo "@@ENDKEYS"
done
echo "@@END"
'''


def fingerprint(b64):
    try:
        raw = base64.b64decode(b64 + '=' * (-len(b64) % 4))
    except Exception:       # noqa: BLE001
        return ''
    return 'SHA256:' + base64.b64encode(hashlib.sha256(raw).digest()).decode().rstrip('=')


def parse_keys(text):
    keys = []
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith('#'):
            continue
        m = _KEYLINE.search(line)
        if not m:
            continue
        ktype, body, comment = m.group(1), m.group(2), (m.group(3) or '').strip()
        opts = line[:m.start(1)].strip()
        keys.append({'type': ktype, 'fingerprint': fingerprint(body), 'comment': comment, 'options': opts, 'line': line})
    return keys


def _admin():
    me = get_current_user()
    if not me or not me.is_admin:
        return err('Only an administrator can manage server users and SSH keys.', 403)
    return None


def _read_users(server):
    code, out, e = run_script(server, _LIST, timeout=60)
    if '@@END' not in out:
        return None, (e or 'Could not read the accounts on this server.')
    head = out.split('@@USER', 1)[0]
    me = (re.search(r'^ME=(.*)$', head, re.M) or [None, ''])[1]
    root = 'ROOT=1' in head
    users = []
    for block in out.split('@@USER')[1:]:
        meta, _, rest = block.partition('@@KEYS')
        keys_txt = rest.split('@@ENDKEYS')[0]
        kv = {}
        for ln in meta.splitlines():
            if '=' in ln:
                k, _, v = ln.partition('=')
                kv[k.strip()] = v.strip()
        disabled = False
        exp = kv.get('EXPIRES', '')
        if exp and exp.lower() not in ('never', ''):
            try:
                disabled = datetime.strptime(exp, '%b %d, %Y') < datetime.now()
            except ValueError:
                disabled = False
        shell = kv.get('SHELL', '')
        users.append({'name': kv.get('NAME', ''), 'uid': int(kv.get('UID') or 0), 'home': kv.get('HOME', ''), 'shell': shell,
                      'can_login': not (shell.endswith('nologin') or shell.endswith('/false')),
                      'groups': (kv.get('GROUPS') or '').split(), 'sudo': any(g in ('sudo', 'wheel', 'admin') for g in (kv.get('GROUPS') or '').split()) or kv.get('UID') == '0',
                      'disabled': disabled, 'password': {'L': 'locked', 'P': 'set', 'NP': 'none'}.get(kv.get('PW', ''), ''),
                      'last_login': kv.get('LAST', ''), 'keys': parse_keys(keys_txt)})
    users = [u for u in users if u['can_login'] or u['keys']]       # system accounts without a shell are not login accounts
    return {'me': me, 'root': root, 'users': users}, None


@sshusers_bp.route('/api/servers/<int:server_id>/sshusers', methods=['GET'])
@login_required
def list_users(server_id):
    bad = _admin()
    if bad:
        return bad
    server = Server.query.get_or_404(server_id)
    data, e = _read_users(server)
    if e:
        return err(e, 502)
    data['ssh_user'] = server.username
    for u in data['users']:
        for k in u['keys']:
            k.pop('line', None)
    return jsonify({'success': True, **data})


def _key_script(user, mode, payload=''):
    """Remote script for add / remove. Runs as the account itself when possible, otherwise as root."""
    u = shlex.quote(user)
    p = shlex.quote(payload)
    return f'''
U={u}; DATA={p}
HOME_DIR=$(getent passwd "$U" | cut -d: -f6)
[ -n "$HOME_DIR" ] || {{ echo "No such user." >&2; exit 2; }}
F="$HOME_DIR/.ssh/authorized_keys"
if [ "$(id -un)" = "$U" ]; then SU=""; elif [ "$(id -u)" = 0 ]; then SU=""; else
  sudo -n true 2>/dev/null || {{ echo "Changing another account needs root or passwordless sudo." >&2; exit 77; }}
  SU="sudo -n"; fi
if [ {shlex.quote(mode)} = add ]; then
  $SU sh -c 'mkdir -p "$1/.ssh" && chmod 700 "$1/.ssh" && touch "$2" && chmod 600 "$2" && if [ -s "$2" ] && [ -n "$(tail -c1 "$2")" ]; then echo >> "$2"; fi && printf "%s\\n" "$3" >> "$2"' sh "$HOME_DIR" "$F" "$DATA" || exit 3
else
  TMP=$(mktemp)
  printf '%s' "$DATA" | base64 -d > "$TMP"
  $SU sh -c 'grep -vxFf "$1" "$2" > "$1.new"; cat "$1.new" > "$2"; rm -f "$1.new"' sh "$TMP" "$F" || {{ rm -f "$TMP"; exit 3; }}
  rm -f "$TMP"
fi
if [ "$(id -u)" = 0 ] || [ -n "$SU" ]; then $SU chown -R "$U": "$HOME_DIR/.ssh" 2>/dev/null; fi
echo ok
'''


@sshusers_bp.route('/api/servers/<int:server_id>/sshusers/keys', methods=['POST'])
@login_required
def add_key(server_id):
    bad = _admin()
    if bad:
        return bad
    server = Server.query.get_or_404(server_id)
    data = request.get_json(silent=True) or {}
    user = (data.get('user') or '').strip()
    key = (data.get('key') or '').strip()
    if not _USER.match(user):
        return err('Choose an account.')
    if '\n' in key or '\r' in key or not _KEY.match(key):
        return err('Paste one public key on a single line, for example "ssh-ed25519 AAAA... name@computer".')
    m = _KEY.match(key)
    fp = fingerprint(m.group(2))
    cur, e = _read_users(server)
    if e:
        return err(e, 502)
    acct = next((u for u in cur['users'] if u['name'] == user), None)
    if not acct:
        return err('That account was not found.', 404)
    if any(k['fingerprint'] == fp for k in acct['keys']):
        return err('This key is already installed for that account.')
    code, out, errtxt = run_script(server, _key_script(user, 'add', key), timeout=30)
    if code != 0:
        return err((errtxt or out or 'Could not add the key.').strip(), 400 if code != 77 else 403)
    audit('sshusers.key_add', target=f'{server.name}/{user}', detail=fp)
    return jsonify({'success': True, 'fingerprint': fp})


@sshusers_bp.route('/api/servers/<int:server_id>/sshusers/keys/remove', methods=['POST'])
@login_required
def remove_key(server_id):
    bad = _admin()
    if bad:
        return bad
    server = Server.query.get_or_404(server_id)
    data = request.get_json(silent=True) or {}
    user = (data.get('user') or '').strip()
    fp = (data.get('fingerprint') or '').strip()
    if not _USER.match(user) or not fp.startswith('SHA256:'):
        return err('Choose a key to remove.')
    cur, e = _read_users(server)
    if e:
        return err(e, 502)
    acct = next((u for u in cur['users'] if u['name'] == user), None)
    if not acct:
        return err('That account was not found.', 404)
    gone = [k for k in acct['keys'] if k['fingerprint'] == fp]
    if not gone:
        return err('That key is no longer installed.', 404)
    if user == server.username and server.auth_type == 'key' and len(gone) == len(acct['keys']):
        return err(f'This is the last key of {user}, the account ShellMan uses to connect with a key. Removing it would lock ShellMan out.')
    payload = base64.b64encode(('\n'.join(k['line'] for k in gone) + '\n').encode()).decode()
    code, out, errtxt = run_script(server, _key_script(user, 'remove', payload), timeout=30)
    if code != 0:
        return err((errtxt or out or 'Could not remove the key.').strip(), 400 if code != 77 else 403)
    audit('sshusers.key_remove', target=f'{server.name}/{user}', detail=fp)
    return jsonify({'success': True})


@sshusers_bp.route('/api/servers/<int:server_id>/sshusers/state', methods=['POST'])
@login_required
def set_state(server_id):
    """Disable or enable an account (password locked and the account expired, so key logins stop too)."""
    bad = _admin()
    if bad:
        return bad
    server = Server.query.get_or_404(server_id)
    data = request.get_json(silent=True) or {}
    user, action = (data.get('user') or '').strip(), data.get('action')
    if not _USER.match(user) or action not in ('disable', 'enable'):
        return err('Choose an account.')
    if user in (server.username, 'root'):
        return err(f'{user} cannot be disabled here: it is the account ShellMan connects with, or root.')
    cmd = f'usermod -L -e 1 {shlex.quote(user)}' if action == 'disable' else f'usermod -U {shlex.quote(user)} && chage -E -1 {shlex.quote(user)}'
    q = shlex.quote(cmd)
    code, out, errtxt = run_script(server, NEED_ROOT + f'if [ "$(id -u)" = 0 ]; then sh -c {q}; else sudo -n sh -c {q}; fi', timeout=30)
    if code != 0:
        return err((errtxt or out or 'Could not change the account.').strip(), 403 if code == 77 else 400)
    audit('sshusers.' + action, target=f'{server.name}/{user}')
    return jsonify({'success': True})


@sshusers_bp.route('/api/servers/<int:server_id>/sshusers/create', methods=['POST'])
@login_required
def create_user(server_id):
    bad = _admin()
    if bad:
        return bad
    server = Server.query.get_or_404(server_id)
    data = request.get_json(silent=True) or {}
    user = (data.get('user') or '').strip()
    key = (data.get('key') or '').strip()
    if not _USER.match(user):
        return err('A user name uses lowercase letters, digits, "_" and "-", up to 32 characters, and starts with a letter.')
    if key and ('\n' in key or not _KEY.match(key)):
        return err('The public key must be one line, for example "ssh-ed25519 AAAA... name@computer".')
    u = shlex.quote(user)
    sudo_part = ('for g in sudo wheel; do if getent group $g >/dev/null; then usermod -aG $g ' + u + '; break; fi; done; ') if data.get('sudo') else ''
    cmd = f'id {u} >/dev/null 2>&1 && {{ echo "That user already exists." >&2; exit 9; }}; useradd -m -s /bin/bash {u} && {sudo_part}echo created'
    q = shlex.quote(cmd)
    code, out, errtxt = run_script(server, NEED_ROOT + f'if [ "$(id -u)" = 0 ]; then sh -c {q}; else sudo -n sh -c {q}; fi', timeout=40)
    if code != 0:
        return err((errtxt or out or 'Could not create the user.').strip(), 403 if code == 77 else 400)
    if key:
        c2, o2, e2 = run_script(server, _key_script(user, 'add', key), timeout=30)
        if c2 != 0:
            return jsonify({'success': True, 'warning': 'The user was created, but the key could not be added: ' + (e2 or o2).strip()})
    audit('sshusers.create', target=f'{server.name}/{user}', detail='sudo' if data.get('sudo') else '')
    return jsonify({'success': True})
