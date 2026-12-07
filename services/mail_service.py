"""Self-hosted mail for a VPS: Postfix (SMTP), Dovecot (IMAP + storage), OpenDKIM (signing).

Everything runs on the server and is configured over SSH. ShellMan keeps no mail data and no
mailbox passwords. Mailboxes are virtual (no Linux accounts). The web mail screen reads mail
over an IMAP connection tunnelled through the existing SSH session, using a Dovecot master
login that only works from 127.0.0.1, so port 143 is never exposed.

Server layout (all written by this module):
  /etc/shellman-mail/            master-secret, installed marker, tls/
  /etc/postfix/shellman/         vdomains, vmailbox, valias (+ .db)
  /etc/dovecot/shellman-users    mailbox logins  (user@domain:{SHA512-CRYPT}hash)
  /etc/dovecot/shellman-master   ShellMan's own login, allowed from 127.0.0.1 only
  /etc/opendkim/                 KeyTable, SigningTable, keys/<domain>/mail.private
  /var/vmail/<domain>/<user>/    Maildir
"""
import base64
import email
import email.policy
import email.utils
import imaplib
import json
import logging
import re
import shlex
import smtplib
import socket
import threading
import urllib.parse
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from email.header import decode_header, make_header
from email.message import EmailMessage

from services.ssh_manager import ssh_manager
from services.mail_delivery import search_delivery

logger = logging.getLogger('shellman.mail')

DOMAIN_RE = re.compile(r'^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$')
LOCAL_RE = re.compile(r'^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$')
HOST_RE = DOMAIN_RE
QID_RE = re.compile(r'^[A-F0-9]{6,20}[*!]?$')
INSTALL_LOG = '/tmp/shellman-mail-install.log'
SELECTOR = 'mail'
MASTER_USER = 'shellman'
DNSBLS = [('zen.spamhaus.org', 'Spamhaus ZEN'), ('bl.spamcop.net', 'SpamCop'), ('psbl.surriel.com', 'PSBL')]

MAIL_MESSAGE_BYTES = 32 * 1024 * 1024
MAIL_ARCHIVE_BYTES = 512 * 1024 * 1024
MAIL_ARCHIVE_MESSAGES = 20_000
MAIL_ARCHIVE_FLAGS = (br'\Seen', br'\Answered', br'\Flagged', br'\Draft')
MAIL_ARCHIVE_FLAG_NAMES = tuple(flag.decode('ascii') for flag in MAIL_ARCHIVE_FLAGS)

# Shell helpers placed in front of every script run on the server.
LIB = r'''
export DEBIAN_FRONTEND=noninteractive
SM_SYSTEMD=0; [ -d /run/systemd/system ] && SM_SYSTEMD=1
svc() { # svc start|stop|restart|reload postfix|dovecot|opendkim
  a=$1; n=$2
  if [ "$SM_SYSTEMD" = 1 ]; then systemctl "$a" "$n"; return; fi
  case "$n:$a" in
    postfix:stop) postfix stop >/dev/null 2>&1 || true ;;
    postfix:*) if postfix status >/dev/null 2>&1; then postfix reload >/dev/null 2>&1; else postfix start >/dev/null 2>&1 </dev/null; fi ;;
    dovecot:stop) doveadm stop >/dev/null 2>&1 || true ;;
    dovecot:reload) if pgrep -x dovecot >/dev/null; then doveadm reload; else dovecot >/dev/null 2>&1 </dev/null; fi ;;
    dovecot:*) doveadm stop >/dev/null 2>&1 || true; sleep 1; dovecot >/dev/null 2>&1 </dev/null ;;
    opendkim:stop) pkill -x opendkim || true ;;
    opendkim:*) pkill -x opendkim || true; sleep 1; mkdir -p /run/opendkim; chown opendkim:opendkim /run/opendkim; opendkim -x /etc/opendkim.conf >/dev/null 2>&1 </dev/null ;;
  esac
}
esc() { printf '%s' "$1" | sed 's/[][\.*^$\/]/\\&/g'; }
rebuild_maps() { for f in vdomains vmailbox valias; do touch /etc/postfix/shellman/$f; postmap /etc/postfix/shellman/$f; done; }
'''


class MailError(Exception):
    pass


def _b64(s):
    return base64.b64encode(s.encode()).decode()


def norm_domain(d):
    d = (d or '').strip().lower().rstrip('.')
    if not DOMAIN_RE.match(d):
        raise MailError('Enter a valid domain, like example.com.')
    return d


def norm_address(a):
    a = (a or '').strip().lower()
    if a.count('@') != 1:
        raise MailError('Enter a full address, like info@example.com.')
    local, dom = a.split('@')
    if not LOCAL_RE.match(local):
        raise MailError('The part before @ may use letters, digits and . _ + - only.')
    return f'{local}@{norm_domain(dom)}'


class MailService:
    # ------------------------------------------------------------------ remote runner
    def run(self, server, script, timeout=60, *, read=False):
        """Run a bash script on the server as root (sudo -n when the SSH user is not root)."""
        body = LIB + '\n' + script
        cmd = f"echo {_b64(body)} | base64 -d > /tmp/.sm_mail.$$ ; " \
              f"if [ \"$(id -u)\" = 0 ]; then bash /tmp/.sm_mail.$$; else sudo -n bash /tmp/.sm_mail.$$; fi; " \
              f"rc=$?; rm -f /tmp/.sm_mail.$$; exit $rc"
        execute = ssh_manager.execute_read if read else ssh_manager.execute
        code, out, err = execute(server, cmd, timeout=timeout)
        return code, out, err

    def run_ok(self, server, script, timeout=60, *, read=False):
        code, out, err = self.run(server, script, timeout, **({'read': True} if read else {}))
        if code != 0:
            msg = (err or out or '').strip().splitlines()
            raise MailError(msg[-1] if msg else f'Command failed (exit {code}).')
        return out

    # ------------------------------------------------------------------ status
    def status(self, server):
        out = self.run(server, r'''
echo "uid=$(id -u)"
if [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null; then echo "root=1"; else echo "root=0"; fi
if command -v apt-get >/dev/null; then echo pm=apt; elif command -v dnf >/dev/null; then echo pm=dnf; elif command -v yum >/dev/null; then echo pm=yum; else echo pm=none; fi
for b in postconf doveconf opendkim; do command -v $b >/dev/null && echo "has_$b=1" || echo "has_$b=0"; done
echo "dovecot_ver=$(dovecot --version 2>/dev/null | cut -d' ' -f1)"
echo "installed=$([ -f /etc/shellman-mail/installed ] && echo 1 || echo 0)"
echo "hostname=$(cat /etc/shellman-mail/hostname 2>/dev/null)"
echo "fqdn=$(hostname -f 2>/dev/null || hostname)"
for s in postfix dovecot opendkim; do
  if pgrep -x "$s" >/dev/null || { [ $s = postfix ] && pgrep -x master >/dev/null; }; then echo "run_$s=1"; else echo "run_$s=0"; fi
done
echo "ram_kb=$(ps -eo rss=,args= | awk '/\/usr\/lib\/postfix|\/usr\/sbin\/postfix|\/usr\/lib\/dovecot|\/usr\/sbin\/dovecot|opendkim/ && !/awk/ {s+=$1} END{print s+0}')"
echo "mem_total_kb=$(awk '/MemTotal/{print $2}' /proc/meminfo)"
echo "ip=$(curl -s4 --max-time 5 https://api.ipify.org 2>/dev/null || curl -s4 --max-time 5 https://ifconfig.me 2>/dev/null)"
echo "ufw=$(ufw status 2>/dev/null | head -1)"
echo "---domains"
cat /etc/postfix/shellman/vdomains 2>/dev/null | awk '{print $1}'
echo "---mailboxes"
cut -d: -f1 /etc/dovecot/shellman-users 2>/dev/null
echo "---aliases"
cat /etc/postfix/shellman/valias 2>/dev/null
''', timeout=30, read=True)[1]
        info = {'domains': [], 'mailboxes': [], 'aliases': []}
        section = None
        for line in out.splitlines():
            if line.startswith('---'):
                section = line[3:]
                continue
            if section == 'domains' and line.strip():
                info['domains'].append(line.strip())
            elif section == 'mailboxes' and line.strip():
                info['mailboxes'].append(line.strip())
            elif section == 'aliases' and line.strip():
                p = line.split(None, 1)
                if len(p) == 2:
                    info['aliases'].append({'source': p[0], 'targets': [t.strip() for t in p[1].split(',') if t.strip()]})
            elif section is None and '=' in line:
                k, v = line.split('=', 1)
                info[k] = v.strip()
        for k in ('root', 'has_postconf', 'has_doveconf', 'has_opendkim', 'installed', 'run_postfix', 'run_dovecot', 'run_opendkim'):
            info[k] = info.get(k) == '1'
        info['ram_mb'] = round(int(info.get('ram_kb') or 0) / 1024, 1)
        info['mem_total_mb'] = round(int(info.get('mem_total_kb') or 0) / 1024)
        info.pop('ram_kb', None)
        info.pop('mem_total_kb', None)
        if not info.get('ip') and re.match(r'^\d{1,3}(\.\d{1,3}){3}$', getattr(server, 'host', '') or ''):
            info['ip'] = server.host
        info['domains'].sort()
        info['mailboxes'].sort()
        return info

    # ------------------------------------------------------------------ install
    def install(self, server, hostname):
        hostname = (hostname or '').strip().lower()
        if not HOST_RE.match(hostname):
            raise MailError('Enter the mail host name, like mail.example.com. It must be a real domain name that points to this server.')
        h = shlex.quote(hostname)
        script = r'''
set -e
HOST=__HOST__
echo "==> Checking the server"
echo "Host name: $HOST"; echo "System: $(. /etc/os-release 2>/dev/null; echo "$PRETTY_NAME")"; echo "Free memory: $(awk '/MemAvailable/{printf "%d MB", $2/1024}' /proc/meminfo)"
if command -v apt-get >/dev/null; then
  echo "postfix postfix/main_mailer_type select Internet Site" | debconf-set-selections
  echo "postfix postfix/mailname string $HOST" | debconf-set-selections
  PK="postfix dovecot-imapd dovecot-lmtpd opendkim opendkim-tools openssl"
  echo "==> Updating the package list (apt-get update)"
  apt-get update -o Dpkg::Progress-Fancy=0 || echo "apt-get update reported errors. Continuing."
  echo "==> Downloading and installing packages: $PK"
  if ! apt-get install -y --fix-missing -o Dpkg::Progress-Fancy=0 $PK; then
    echo "==> The install failed. Repairing and trying once more"
    sleep 3; apt-get update -o Dpkg::Progress-Fancy=0 || true; dpkg --configure -a || true
    apt-get install -y --fix-missing -o Dpkg::Progress-Fancy=0 $PK || { echo "Package install failed. Fix the apt error shown above (usually a broken repository in /etc/apt), then install again." >&2; exit 1; }
  fi
elif command -v dnf >/dev/null || command -v yum >/dev/null; then
  PM=$(command -v dnf || command -v yum)
  echo "==> Installing packages with $PM"
  $PM install -y postfix dovecot opendkim openssl || { echo "Install failed. On RHEL-like systems opendkim needs the EPEL repository." >&2; exit 1; }
else
  echo "No supported package manager (apt, dnf, yum)." >&2; exit 1
fi
echo "Dovecot version: $(dovecot --version 2>/dev/null)"
DV=$(dovecot --version 2>/dev/null | cut -d. -f1-2)
case "$DV" in 2.3) ;; *) echo "Dovecot $DV is not supported yet. Dovecot 2.3 is needed." >&2; exit 1;; esac

echo "==> Creating the mail user and folders"
mkdir -p /etc/shellman-mail/tls /etc/postfix/shellman /etc/opendkim/keys /var/vmail
echo "$HOST" > /etc/shellman-mail/hostname
getent group vmail >/dev/null || groupadd -g 5000 vmail
id vmail >/dev/null 2>&1 || useradd -u 5000 -g vmail -d /var/vmail -s /usr/sbin/nologin vmail
chown -R vmail:vmail /var/vmail
for f in vdomains vmailbox valias; do touch /etc/postfix/shellman/$f; done
touch /etc/dovecot/shellman-users; chmod 640 /etc/dovecot/shellman-users; chown root:dovecot /etc/dovecot/shellman-users

echo "==> Creating the TLS certificate"
# TLS: keep a real certificate if one was installed, else make a self-signed one.
if [ ! -s /etc/shellman-mail/tls/fullchain.pem ]; then
  openssl req -x509 -nodes -newkey rsa:2048 -days 3650 -subj "/CN=$HOST" -addext "subjectAltName=DNS:$HOST" \
    -keyout /etc/shellman-mail/tls/privkey.pem -out /etc/shellman-mail/tls/fullchain.pem >/dev/null 2>&1
  touch /etc/shellman-mail/tls/selfsigned
fi
chmod 640 /etc/shellman-mail/tls/privkey.pem; chgrp ssl-cert /etc/shellman-mail/tls/privkey.pem 2>/dev/null || true

echo "==> Creating the ShellMan master login (127.0.0.1 only)"
# Master login (only for ShellMan, only from 127.0.0.1).
if [ ! -s /etc/shellman-mail/master-secret ]; then
  umask 077; openssl rand -hex 20 > /etc/shellman-mail/master-secret
fi
SEC=$(cat /etc/shellman-mail/master-secret)
H="{SHA512-CRYPT}$(printf '%s' "$SEC" | openssl passwd -6 -stdin)"
printf '%s:%s::::::allow_nets=127.0.0.1,::1\n' __MASTER__ "$H" > /etc/dovecot/shellman-master
chmod 640 /etc/dovecot/shellman-master; chown root:dovecot /etc/dovecot/shellman-master

echo "==> Configuring Dovecot (IMAP)"
[ -f /etc/dovecot/dovecot.conf.shellman-orig ] || cp /etc/dovecot/dovecot.conf /etc/dovecot/dovecot.conf.shellman-orig
cat > /etc/dovecot/dovecot.conf <<'EOF'
# Written by ShellMan. The original file is dovecot.conf.shellman-orig.
protocols = imap lmtp
listen = *
auth_mechanisms = plain login
auth_username_format = %Lu
auth_master_user_separator = *
disable_plaintext_auth = yes
mail_location = maildir:/var/vmail/%d/%n
mail_uid = vmail
mail_gid = vmail
first_valid_uid = 100
ssl = yes
ssl_cert = </etc/shellman-mail/tls/fullchain.pem
ssl_key = </etc/shellman-mail/tls/privkey.pem
ssl_min_protocol = TLSv1.2
namespace inbox {
  inbox = yes
  mailbox Drafts {
    special_use = \Drafts
    auto = subscribe
  }
  mailbox Sent {
    special_use = \Sent
    auto = subscribe
  }
  mailbox Trash {
    special_use = \Trash
    auto = subscribe
  }
  mailbox Junk {
    special_use = \Junk
    auto = subscribe
  }
}
passdb {
  driver = passwd-file
  args = /etc/dovecot/shellman-master
  master = yes
  result_success = continue
}
passdb {
  driver = passwd-file
  args = username_format=%u /etc/dovecot/shellman-users
}
userdb {
  driver = static
  args = uid=vmail gid=vmail home=/var/vmail/%d/%n
}
service imap-login {
  inet_listener imap {
    address = 127.0.0.1
    port = 143
  }
  inet_listener imaps {
    port = 993
    ssl = yes
  }
}
service auth {
  unix_listener /var/spool/postfix/private/auth {
    mode = 0660
    user = postfix
    group = postfix
  }
}
service lmtp {
  unix_listener /var/spool/postfix/private/dovecot-lmtp {
    mode = 0600
    user = postfix
    group = postfix
  }
}
EOF
doveconf -n >/dev/null

echo "==> Configuring OpenDKIM (signing)"
touch /etc/opendkim/KeyTable /etc/opendkim/SigningTable
printf '127.0.0.1\nlocalhost\n' > /etc/opendkim/TrustedHosts
cat > /etc/opendkim.conf <<'EOF'
# Written by ShellMan.
Syslog yes
UMask 007
Mode sv
Canonicalization relaxed/simple
OversignHeaders From
Socket inet:8891@127.0.0.1
PidFile /run/opendkim/opendkim.pid
UserID opendkim
KeyTable refile:/etc/opendkim/KeyTable
SigningTable refile:/etc/opendkim/SigningTable
InternalHosts refile:/etc/opendkim/TrustedHosts
ExternalIgnoreList refile:/etc/opendkim/TrustedHosts
EOF
chown -R opendkim:opendkim /etc/opendkim

echo "==> Configuring Postfix (SMTP)"
postconf -e "myhostname=$HOST" "myorigin=\$myhostname" "mydestination=localhost" \
  "mynetworks=127.0.0.0/8 [::1]/128" "inet_interfaces=all" "disable_vrfy_command=yes" \
  "virtual_mailbox_domains=hash:/etc/postfix/shellman/vdomains" \
  "virtual_mailbox_maps=hash:/etc/postfix/shellman/vmailbox" \
  "virtual_alias_maps=hash:/etc/postfix/shellman/valias" \
  "virtual_transport=lmtp:unix:private/dovecot-lmtp" \
  "smtpd_sasl_type=dovecot" "smtpd_sasl_path=private/auth" "smtpd_sasl_auth_enable=no" \
  "smtpd_tls_cert_file=/etc/shellman-mail/tls/fullchain.pem" "smtpd_tls_key_file=/etc/shellman-mail/tls/privkey.pem" \
  "smtpd_tls_security_level=may" "smtp_tls_security_level=may" "smtpd_tls_auth_only=yes" \
  "smtpd_recipient_restrictions=permit_mynetworks,permit_sasl_authenticated,reject_unauth_destination" \
  "smtpd_milters=inet:127.0.0.1:8891" "non_smtpd_milters=inet:127.0.0.1:8891" \
  "milter_default_action=accept" "milter_protocol=6" "message_size_limit=52428800"
postconf -M "submission/inet=submission inet n - y - - smtpd"
postconf -P "submission/inet/syslog_name=postfix/submission" "submission/inet/smtpd_tls_security_level=encrypt" \
  "submission/inet/smtpd_sasl_auth_enable=yes" "submission/inet/smtpd_recipient_restrictions=permit_sasl_authenticated,reject"
postconf -M "smtps/inet=smtps inet n - y - - smtpd"
postconf -P "smtps/inet/syslog_name=postfix/smtps" "smtps/inet/smtpd_tls_wrappermode=yes" \
  "smtps/inet/smtpd_sasl_auth_enable=yes" "smtps/inet/smtpd_recipient_restrictions=permit_sasl_authenticated,reject"
rebuild_maps
newaliases 2>/dev/null || true

echo "==> Starting the services"
if [ "$SM_SYSTEMD" = 1 ]; then systemctl enable postfix dovecot opendkim >/dev/null 2>&1 || true; fi
svc restart opendkim; svc restart dovecot; svc restart postfix
touch /etc/shellman-mail/installed
echo "==> Opening firewall ports"
if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
  for p in 25 465 587 993; do ufw allow $p/tcp >/dev/null; done; echo "ufw: opened 25, 465, 587, 993"
fi
echo "==> Done. Mail is installed."
'''.replace('__HOST__', h).replace('__MASTER__', shlex.quote(MASTER_USER))
        body = LIB + '\n' + script
        inner = 'if [ "$(id -u)" = 0 ]; then bash /tmp/sm_install.sh; else sudo -n bash /tmp/sm_install.sh; fi; echo "@@DONE $?"'
        cmd = (
            f"L={INSTALL_LOG}; "
            "if [ -f $L ] && ! grep -q '^@@DONE' $L && [ -n \"$(find $L -mmin -3)\" ]; then echo 'An install is already running.' >&2; exit 3; fi; "
            f"rm -f $L; echo {_b64(body)} | base64 -d > /tmp/sm_install.sh; "
            f"nohup sh -c {shlex.quote(inner)} > $L 2>&1 < /dev/null & echo started"
        )
        code, out, err = ssh_manager.execute(server, cmd, timeout=30)
        if code != 0:
            raise MailError((err or out or 'Could not start the install.').strip().splitlines()[-1])

    def install_log(self, server):
        """Progress of a background install: state is none, running, done or failed."""
        code, out, err = ssh_manager.execute(server, f"[ -f {INSTALL_LOG} ] && tail -n 400 {INSTALL_LOG}; true", timeout=15)
        if not out.strip():
            return {'state': 'none', 'log': '', 'step': ''}
        lines = out.splitlines()
        state, step = 'running', ''
        keep = []
        for l in lines:
            if l.startswith('@@DONE'):
                state = 'done' if l.split()[-1] == '0' else 'failed'
                continue
            if l.startswith('==> '):
                step = l[4:]
            keep.append(l)
        return {'state': state, 'log': '\n'.join(keep), 'step': step}

    def service_action(self, server, action):
        if action not in ('start', 'stop', 'restart'):
            raise MailError('Unknown action.')
        self.run_ok(server, f'svc {action} opendkim; svc {action} dovecot; svc {action} postfix; sleep 1', timeout=60)

    # ------------------------------------------------------------------ sending relays
    # One relay account per mail domain, plus an optional default for every other domain.
    # Source of truth on the server: /etc/shellman-mail/relays (root only, tab separated:
    # scope, host, port, user, password). scope is a mail domain or * for the default.
    # Postfix files are generated from it: sender_dependent_relayhost_maps + sasl_passwd.
    RELAYS = '/etc/shellman-mail/relays'

    def _relay_load(self, server):
        out = self.run(server, f'''
if [ -f {self.RELAYS} ]; then cat {self.RELAYS}; else
  rh=$(postconf -h relayhost 2>/dev/null | tr -d '[]')
  f=/etc/postfix/sasl_passwd
  if [ -n "$rh" ] && [ -f $f ]; then
    h=${{rh%%:*}}; pt=${{rh##*:}}; [ "$pt" = "$rh" ] && pt=25
    up=$(head -1 $f | cut -d' ' -f2-)
    printf '*\t%s\t%s\t%s\t%s\n' "$h" "$pt" "${{up%%:*}}" "${{up#*:}}"
  fi
fi
''', timeout=20)[1]
        rows = []
        for line in out.splitlines():
            f = line.split('\t')
            if len(f) >= 5 and f[0]:
                via = int(f[5]) if len(f) > 5 and f[5].strip().isdigit() else 0
                rows.append({'scope': f[0], 'host': f[1], 'port': int(f[2] or 25), 'user': f[3], 'password': f[4], 'via': via})
        return rows

    def _relay_apply(self, server, rows):
        """Write the relay list and rebuild the Postfix files from it."""
        doms = [r for r in rows if r['scope'] != '*']
        dflt = next((r for r in rows if r['scope'] == '*'), None)
        conf = ''.join(f"{r['scope']}\t{r['host']}\t{r['port']}\t{r['user']}\t{r['password']}\t{r.get('via') or ''}\n" for r in rows)
        auth = [r for r in rows if r['user']]
        maps = ''.join(f"@{r['scope']} [{r['host']}]:{r['port']}\n" for r in doms)
        sasl = ''.join(f"@{r['scope']} {r['user']}:{r['password']}\n" for r in doms if r['user'])
        if dflt and dflt['user']:
            sasl += f"[{dflt['host']}]:{dflt['port']} {dflt['user']}:{dflt['password']}\n"
        b64 = lambda t: base64.b64encode(t.encode()).decode()
        pc = ['"smtp_sasl_auth_enable=%s"' % ('yes' if auth else 'no'),
              '"relayhost=%s"' % (f"[{dflt['host']}]:{dflt['port']}" if dflt else ''),
              '"sender_dependent_relayhost_maps=%s"' % ('hash:/etc/postfix/shellman/relay_maps' if doms else ''),
              '"smtp_sender_dependent_authentication=%s"' % ('yes' if doms else 'no')]
        if auth:
            pc += ['"smtp_sasl_password_maps=hash:/etc/postfix/sasl_passwd"', '"smtp_sasl_security_options=noanonymous"',
                   '"smtp_sasl_tls_security_options=noanonymous"', '"smtp_tls_security_level=encrypt"', '"smtp_tls_CAfile=$CA"',
                   '"smtp_tls_wrappermode=no"']
        elif rows:
            pc += ['"smtp_tls_security_level=encrypt"', '"smtp_tls_wrappermode=no"']
        else:
            pc += ['"smtp_tls_security_level=may"', '"smtp_tls_wrappermode=no"']
        self.run_ok(server, f'''
set -e
if ! [ -f /etc/shellman-mail/installed ]; then echo "Install the mail server first." >&2; exit 1; fi
umask 077
if [ {1 if auth else 0} = 1 ] && ! dpkg -s libsasl2-modules >/dev/null 2>&1 && ! rpm -q cyrus-sasl-plain >/dev/null 2>&1; then
  if command -v apt-get >/dev/null; then apt-get install -y libsasl2-modules >/dev/null 2>&1 || {{ echo "Could not install libsasl2-modules. Run apt-get update on the server." >&2; exit 1; }}
  elif command -v dnf >/dev/null; then dnf install -y cyrus-sasl-plain >/dev/null 2>&1 || {{ echo "Could not install cyrus-sasl-plain." >&2; exit 1; }}
  elif command -v yum >/dev/null; then yum install -y cyrus-sasl-plain >/dev/null 2>&1 || {{ echo "Could not install cyrus-sasl-plain." >&2; exit 1; }}
  fi
fi
echo {b64(conf)} | base64 -d > {self.RELAYS}
echo {b64(maps)} | base64 -d > /etc/postfix/shellman/relay_maps
echo {b64(sasl)} | base64 -d > /etc/postfix/sasl_passwd
chmod 600 {self.RELAYS} /etc/postfix/sasl_passwd
postmap /etc/postfix/shellman/relay_maps
postmap /etc/postfix/sasl_passwd
chmod 600 /etc/postfix/sasl_passwd.db
CA=/etc/ssl/certs/ca-certificates.crt; [ -f $CA ] || CA=/etc/pki/tls/certs/ca-bundle.crt
postconf -e {' '.join(pc)}
svc restart postfix
sleep 1
postqueue -f >/dev/null 2>&1 || true
''', timeout=180)

    def _reach(self, server, pairs):
        """pairs: [(host, port)]. Returns {'host:port': bool} as seen from the server."""
        if not pairs:
            return {}
        lines = '\n'.join(f"if timeout 8 bash -c 'exec 3<>/dev/tcp/{h}/{p}' 2>/dev/null; then echo '{h}:{p}=1'; else echo '{h}:{p}=0'; fi" for h, p in pairs)
        out = self.run(server, lines, timeout=15 * len(pairs) + 10)[1]
        return {l.split('=')[0]: l.endswith('=1') for l in out.splitlines() if '=' in l}

    def relay_list(self, server):
        """Relays without passwords. A route through another ShellMan server carries via and via_name."""
        from models.server import Server
        names = {}
        out = []
        for r in self._relay_load(server):
            d = {k: r[k] for k in ('scope', 'host', 'port', 'user')}
            d['via'] = r.get('via') or 0
            if d['via']:
                if d['via'] not in names:
                    t = Server.query.get(d['via'])
                    names[d['via']] = t.name if t else ''
                d['via_name'] = names[d['via']] or f"server #{d['via']} (removed)"
            out.append(d)
        return out

    def _scopes(self, server, scopes):
        scopes = [str(x).strip().lower() if x != '*' else '*' for x in (scopes or [])]
        if not scopes:
            raise MailError('Choose at least one domain for this relay.')
        known = set(self.status(server)['domains'])
        for sc in scopes:
            if sc != '*' and sc not in known:
                raise MailError(f'{sc} is not a mail domain on this server.')
        return scopes

    @staticmethod
    def _port(port):
        try:
            port = int(port)
        except (TypeError, ValueError):
            raise MailError('Port must be a number.')
        if not 1 <= port <= 65535:
            raise MailError('Port must be between 1 and 65535.')
        if port == 465:
            raise MailError('Port 465 (SSL/TLS) is not supported. Use port 587 (STARTTLS). Most providers offer it.')
        return port

    def relay_set(self, server, scopes, host, port, user, password):
        host = (host or '').strip().lower()
        user = (user or '').strip()
        password = password or ''
        scopes = self._scopes(server, scopes)
        port = self._port(port)
        if not HOST_RE.match(host):
            raise MailError('Relay host is not a valid host name, like smtp-relay.brevo.com.')
        for label, v in (('User name', user), ('Password', password)):
            if not v:
                raise MailError(f'{label} is required.')
            if re.search(r'[\r\n\t\x00]', v):
                raise MailError(f'{label} must be a single line without tabs.')
        if re.search(r'\s', user):
            raise MailError('User name must not contain spaces.')
        rows = [r for r in self._relay_load(server) if r['scope'] not in scopes]
        for sc in scopes:
            rows.append({'scope': sc, 'host': host, 'port': port, 'user': user, 'password': password, 'via': 0})
        self._relay_apply(server, rows)
        return {'reachable': self._reach(server, [(host, port)]).get(f'{host}:{port}', False)}

    RELAY_SETUP = r'''
set -e
PORT=__PORT__; CLIENT=__CLIENT__
M=/etc/postfix/master.cf
if ! timeout 8 bash -c 'exec 3<>/dev/tcp/gmail-smtp-in.l.google.com/25; head -c 40 <&3' 2>/dev/null | grep -q '^220'; then
  echo "Outbound port 25 is blocked on this server too, so it cannot deliver mail either." >&2; exit 1
fi
FRESH=0
if ! command -v postconf >/dev/null 2>&1; then
  FRESH=1
  if command -v apt-get >/dev/null; then
    echo "postfix postfix/mailname string $(hostname -f 2>/dev/null || hostname)" | debconf-set-selections
    echo "postfix postfix/main_mailer_type string Internet Site" | debconf-set-selections
    apt-get install -y postfix openssl >/dev/null 2>&1 || { echo "Could not install Postfix there. Run apt-get update on that server." >&2; exit 1; }
  elif command -v dnf >/dev/null; then dnf install -y postfix openssl >/dev/null 2>&1 || { echo "Could not install Postfix there." >&2; exit 1; }
  elif command -v yum >/dev/null; then yum install -y postfix openssl >/dev/null 2>&1 || { echo "Could not install Postfix there." >&2; exit 1; }
  else echo "This system is not supported (needs apt, dnf or yum)." >&2; exit 1; fi
  postconf -e "inet_interfaces=loopback-only"
fi
command -v openssl >/dev/null || { echo "openssl is missing on that server." >&2; exit 1; }
OLD=""; [ -f $M ] && OLD=$(sed -n '/# BEGIN shellman-relay/,/# END shellman-relay/p' $M | grep -oE '^0\.0\.0\.0:[0-9]+' | head -1 | cut -d: -f2)
if [ -n "$OLD" ]; then PORT=$OLD
else
  if { ss -ltn 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]$PORT$"; } || (exec 3<>/dev/tcp/127.0.0.1/$PORT) 2>/dev/null; then
    echo "Port $PORT is already in use on that server. Choose another port." >&2; exit 1
  fi
fi
D=/etc/shellman-relay; mkdir -p $D
[ -f $D/tls.key ] || openssl req -x509 -newkey rsa:2048 -nodes -keyout $D/tls.key -out $D/tls.crt -days 3650 -subj "/CN=$(hostname -f 2>/dev/null || hostname)" >/dev/null 2>&1
chmod 600 $D/tls.key; chmod 644 $D/tls.crt
C=/etc/postfix/shellman-relay-clients
touch $C; chmod 644 $C
grep -qx "$CLIENT/32 OK" $C || echo "$CLIENT/32 OK" >> $C
[ -f $M ] || { echo "No Postfix master.cf on that server." >&2; exit 1; }
sed -i '/# BEGIN shellman-relay/,/# END shellman-relay/d' $M
[ -n "$(tail -c1 $M)" ] && echo >> $M
cat >> $M <<SMEOF
# BEGIN shellman-relay
0.0.0.0:$PORT inet n - n - - smtpd
  -o syslog_name=postfix/shellman-relay
  -o smtpd_tls_security_level=encrypt
  -o smtpd_tls_cert_file=$D/tls.crt
  -o smtpd_tls_key_file=$D/tls.key
  -o smtpd_sasl_auth_enable=no
  -o mynetworks=cidr:$C
  -o smtpd_client_restrictions=permit_mynetworks,reject
  -o smtpd_relay_restrictions=permit_mynetworks,reject
  -o smtpd_recipient_restrictions=permit_mynetworks,reject
  -o smtpd_helo_restrictions=
  -o smtpd_sender_restrictions=
  -o smtpd_data_restrictions=
  -o smtpd_milters=
  -o non_smtpd_milters=
# END shellman-relay
SMEOF
postfix check >/dev/null 2>&1 || { postfix check 2>&1 | tail -1 >&2; exit 1; }
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then ufw allow from $CLIENT to any port $PORT proto tcp >/dev/null 2>&1 || true; fi
if [ $FRESH = 1 ] && [ "$SM_SYSTEMD" = 1 ]; then systemctl enable postfix >/dev/null 2>&1 || true; fi
if postfix status >/dev/null 2>&1; then svc reload postfix; else svc restart postfix; fi
sleep 2
if ! { ss -ltn 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]$PORT$"; } && ! (exec 3<>/dev/tcp/127.0.0.1/$PORT) 2>/dev/null; then
  echo "Postfix did not start the relay service on port $PORT. Check /var/log/mail.log on that server." >&2; exit 1
fi
echo "port=$PORT"
echo "host=$(postconf -h myhostname 2>/dev/null)"
echo "ip=$(curl -s4 --max-time 5 https://api.ipify.org 2>/dev/null || curl -s4 --max-time 5 https://ifconfig.me 2>/dev/null)"
'''

    def relay_servers(self, server):
        from models.server import Server
        return [{'id': t.id, 'name': t.name, 'host': t.host} for t in Server.query.order_by(Server.name).all() if t.id != server.id]

    def relay_set_via(self, server, target, scopes, port):
        """Send mail for the chosen domains through Postfix on another ShellMan server (one that has outbound port 25).
        Mail is still signed here. The other server only forwards it, and only for this server's IP."""
        if target is None or target.id == server.id:
            raise MailError('Choose a different server. The relay server must not be this one.')
        scopes = self._scopes(server, scopes)
        port = self._port(port or 2587)
        if port == 25:
            raise MailError('Use a port other than 25, like 2587. Port 25 may be in use on that server.')
        ipre = r'^\d{1,3}(\.\d{1,3}){3}$'
        me = self.status(server).get('ip') or ''
        if not re.match(ipre, me):
            raise MailError('This server public IP could not be found. The other server needs it to allow this server.')
        out = self.run_ok(target, self.RELAY_SETUP.replace('__PORT__', str(port)).replace('__CLIENT__', shlex.quote(me)), timeout=240)
        kv = dict(l.split('=', 1) for l in out.splitlines() if '=' in l)
        tip = (kv.get('ip') or '').strip()
        if not re.match(ipre, tip):
            tip = target.host if re.match(ipre, target.host or '') else ''
        if not tip:
            raise MailError('The public IP of the relay server could not be found.')
        port = int(kv.get('port') or port)
        rows = [r for r in self._relay_load(server) if r['scope'] not in scopes]
        for sc in scopes:
            rows.append({'scope': sc, 'host': tip, 'port': port, 'user': '', 'password': '', 'via': target.id})
        self._relay_apply(server, rows)
        return {'reachable': self._reach(server, [(tip, port)]).get(f'{tip}:{port}', False), 'ip': tip, 'port': port, 'host': kv.get('host', '')}

    def relay_remove(self, server, scope):
        rows = self._relay_load(server)
        keep = [r for r in rows if r['scope'] != scope]
        if len(keep) == len(rows):
            raise MailError('That domain has no relay.')
        self._relay_apply(server, keep)

    # ------------------------------------------------------------------ domains
    def add_domain(self, server, domain):
        d = norm_domain(domain)
        q = shlex.quote(d)
        out = self.run_ok(server, r'''
set -e
D=__D__
[ -f /etc/shellman-mail/installed ] || { echo "Mail is not installed on this server yet." >&2; exit 1; }
grep -Fqx "$D OK" /etc/postfix/shellman/vdomains 2>/dev/null && { echo "That domain is already added." >&2; exit 1; }
echo "$D OK" >> /etc/postfix/shellman/vdomains
K=/etc/opendkim/keys/$D
mkdir -p $K
[ -f $K/mail.private ] || opendkim-genkey -b 2048 -d "$D" -s mail -D $K
chown -R opendkim:opendkim $K; chmod 600 $K/mail.private
grep -Fq "mail._domainkey.$D " /etc/opendkim/KeyTable || echo "mail._domainkey.$D $D:mail:$K/mail.private" >> /etc/opendkim/KeyTable
grep -Fq "*@$D " /etc/opendkim/SigningTable || echo "*@$D mail._domainkey.$D" >> /etc/opendkim/SigningTable
rebuild_maps; svc restart opendkim; svc reload postfix
echo ok
'''.replace('__D__', q), timeout=60)
        return self.dkim(server, d)

    def remove_domain(self, server, domain, delete_mail=False):
        d = norm_domain(domain)
        q = shlex.quote(d)
        self.run_ok(server, r'''
D=__D__; E=$(esc "$D")
sed -i "/^$E /d" /etc/postfix/shellman/vdomains
sed -i "/@$E /d;/^@$E /d" /etc/postfix/shellman/vmailbox /etc/postfix/shellman/valias
sed -i "/@$E:/d" /etc/dovecot/shellman-users
sed -i "/^mail\._domainkey\.$E /d" /etc/opendkim/KeyTable
sed -i "/^\*@$E /d" /etc/opendkim/SigningTable
rm -rf /etc/opendkim/keys/$D
if [ "__DEL__" = 1 ]; then rm -rf "/var/vmail/$D"; fi
rebuild_maps; svc restart opendkim; svc reload postfix
echo ok
'''.replace('__D__', q).replace('__DEL__', '1' if delete_mail else '0'), timeout=60)
        try:
            rows = self._relay_load(server)
            if any(r['scope'] == d for r in rows):
                self._relay_apply(server, [r for r in rows if r['scope'] != d])
        except MailError:
            pass

    def dkim(self, server, domain):
        d = norm_domain(domain)
        out = self.run_ok(server,
            f'openssl rsa -in /etc/opendkim/keys/{d}/mail.private -pubout -outform DER 2>/dev/null | base64 -w0',
            timeout=20).strip()
        if not out:
            raise MailError('No DKIM key found for this domain.')
        return {'selector': SELECTOR, 'name': f'{SELECTOR}._domainkey.{d}', 'value': f'v=DKIM1; k=rsa; p={out}'}

    def _route_for(self, server, d):
        rows = self._relay_load(server)
        return next((r for r in rows if r['scope'] == d), None) or next((r for r in rows if r['scope'] == '*'), None)

    def dns_records(self, server, domain):
        d = norm_domain(domain)
        st = self.status(server)
        host = st.get('hostname') or ''
        ip = st.get('ip') or ''
        dk = self.dkim(server, d)
        rr = self._route_for(server, d)
        rip = rr['host'] if rr and rr.get('via') and rr['host'] != ip else ''
        recs = [
            {'type': 'MX', 'name': d, 'value': host, 'priority': 10, 'note': 'Where mail for the domain is delivered.'},
            {'type': 'TXT', 'name': d, 'value': f'v=spf1 mx{" ip4:" + ip if ip else ""}{" ip4:" + rip if rip else ""} ~all',
             'note': 'SPF: which servers may send for the domain.' + (f' Includes the relay server {rip}, because mail leaves from there.' if rip else '')},
            {'type': 'TXT', 'name': dk['name'], 'value': dk['value'], 'note': 'DKIM public key. Mail is signed with the private key on the server.'},
            {'type': 'TXT', 'name': f'_dmarc.{d}', 'value': f'v=DMARC1; p=none; rua=mailto:postmaster@{d}', 'note': 'DMARC policy. Start with none, tighten later.'},
        ]
        if ip and host:
            recs.insert(0, {'type': 'A', 'name': host, 'value': ip, 'note': 'Mail host. Must be DNS only (not proxied). Skip if it already exists.'})
        return recs

    # ------------------------------------------------------------------ mailboxes
    def add_mailbox(self, server, address, password):
        a = norm_address(address)
        if not password or len(password) > 200 or '\n' in password:
            raise MailError('Enter a password.')
        local, dom = a.split('@')
        out = self.run_ok(server, r'''
A=__A__; D=__D__; L=__L__
grep -Fqx "$D OK" /etc/postfix/shellman/vdomains || { echo "Add the domain $D first." >&2; exit 1; }
grep -Fq "$A:" /etc/dovecot/shellman-users && { echo "That mailbox already exists." >&2; exit 1; }
PW=$(echo __PW__ | base64 -d)
H="{SHA512-CRYPT}$(printf '%s' "$PW" | openssl passwd -6 -stdin)"
echo "$A:$H" >> /etc/dovecot/shellman-users
echo "$A $D/$L/" >> /etc/postfix/shellman/vmailbox
rebuild_maps; svc reload postfix
echo ok
'''.replace('__A__', shlex.quote(a)).replace('__D__', shlex.quote(dom)).replace('__L__', shlex.quote(local))
          .replace('__PW__', shlex.quote(_b64(password))), timeout=40)

    def set_password(self, server, address, password):
        a = norm_address(address)
        if not password or len(password) > 200 or '\n' in password:
            raise MailError('Enter a password.')
        self.run_ok(server, r'''
A=__A__
grep -q "^$(esc "$A"):" /etc/dovecot/shellman-users || { echo "No such mailbox." >&2; exit 1; }
PW=$(echo __PW__ | base64 -d)
H="{SHA512-CRYPT}$(printf '%s' "$PW" | openssl passwd -6 -stdin)"
sed -i "/^$(esc "$A"):/d" /etc/dovecot/shellman-users
echo "$A:$H" >> /etc/dovecot/shellman-users
doveadm kick "$A" >/dev/null 2>&1 || true
echo ok
'''.replace('__A__', shlex.quote(a)).replace('__PW__', shlex.quote(_b64(password))), timeout=30)

    def delete_mailbox(self, server, address, delete_mail=False):
        a = norm_address(address)
        local, dom = a.split('@')
        self.run_ok(server, r'''
A=__A__
sed -i "/^$(esc "$A"):/d" /etc/dovecot/shellman-users
sed -i "/^$(esc "$A") /d" /etc/postfix/shellman/vmailbox
doveadm kick "$A" >/dev/null 2>&1 || true
if [ "__DEL__" = 1 ]; then rm -rf "/var/vmail/__D__/__L__"; fi
rebuild_maps; svc reload postfix
echo ok
'''.replace('__A__', shlex.quote(a)).replace('__DEL__', '1' if delete_mail else '0')
          .replace('__D__', dom).replace('__L__', local), timeout=40)

    # ------------------------------------------------------------------ aliases
    def add_alias(self, server, source, targets):
        src = (source or '').strip().lower()
        if src.startswith('@'):
            src = '@' + norm_domain(src[1:])
        else:
            src = norm_address(src)
        tl = []
        for t in targets or []:
            t = (t or '').strip().lower()
            if not t:
                continue
            if t.count('@') != 1 or not re.match(r'^[a-z0-9._+%-]+@[a-z0-9.-]+\.[a-z]{2,}$', t):
                raise MailError(f'"{t}" is not a valid address.')
            tl.append(t)
        if not tl:
            raise MailError('Enter at least one address to forward to.')
        dom = src.split('@')[1]
        self.run_ok(server, r'''
S=__S__
grep -Fqx "__D__ OK" /etc/postfix/shellman/vdomains || { echo "Add the domain __D__ first." >&2; exit 1; }
grep -q "^$(esc "$S") " /etc/postfix/shellman/valias && { echo "That alias already exists." >&2; exit 1; }
echo "$S __T__" >> /etc/postfix/shellman/valias
rebuild_maps; svc reload postfix
echo ok
'''.replace('__S__', shlex.quote(src)).replace('__D__', dom).replace('__T__', ','.join(tl)), timeout=30)

    def delete_alias(self, server, source):
        src = (source or '').strip().lower()
        if not re.match(r'^@?[a-z0-9._+-]*@?[a-z0-9.-]+$', src):
            raise MailError('Invalid alias.')
        self.run_ok(server, r'''
S=__S__
grep -v "^$(esc "$S") " /etc/postfix/shellman/valias > /tmp/.sm_al.$$ ; cat /tmp/.sm_al.$$ > /etc/postfix/shellman/valias; rm -f /tmp/.sm_al.$$
rebuild_maps; svc reload postfix
echo ok
'''.replace('__S__', shlex.quote(src)), timeout=30)

    # ------------------------------------------------------------------ queue & logs
    def queue(self, server):
        out = self.run_ok(server, 'postqueue -j 2>/dev/null || true', timeout=30, read=True)
        items = []
        for line in out.splitlines():
            try:
                j = json.loads(line)
            except ValueError:
                continue
            items.append({
                'id': j.get('queue_id'), 'queue': j.get('queue_name'), 'time': j.get('arrival_time'),
                'size': j.get('message_size'), 'sender': j.get('sender'),
                'recipients': [{'to': r.get('address'), 'reason': r.get('delay_reason', '')} for r in j.get('recipients', [])],
            })
        items.sort(key=lambda x: x.get('time') or 0, reverse=True)
        return items

    def queue_action(self, server, action, qid=None):
        if action == 'flush':
            self.run_ok(server, 'postqueue -f; echo ok', timeout=30)
        elif action == 'delete':
            if not qid or not QID_RE.match(qid):
                raise MailError('Invalid queue id.')
            self.run_ok(server, f'postsuper -d {shlex.quote(qid)} >/dev/null 2>&1; echo ok', timeout=30)
        elif action == 'delete_all':
            self.run_ok(server, 'postsuper -d ALL >/dev/null 2>&1; echo ok', timeout=30)
        else:
            raise MailError('Unknown action.')

    def logs(self, server, lines=300):
        lines = max(20, min(int(lines or 300), 2000))
        out = self.run_ok(server, f'''
for f in /var/log/mail.log /var/log/maillog; do [ -s $f ] && {{ tail -n {lines} $f; exit 0; }}; done
journalctl -u postfix -u dovecot -u opendkim -n {lines} --no-pager 2>/dev/null || echo "No mail log found."
''', timeout=30, read=True)
        return out

    def delivery(self, server, query):
        query = query.strip()
        if not (re.fullmatch(r'[A-Za-z0-9]{5,40}', query)
                or (len(query) <= 254 and re.fullmatch(r'[^\s<>@]+@[^\s<>@]+', query))):
            raise MailError('Enter a full recipient address or a Postfix queue ID.')
        limit = 12000
        # Newest entries win when capped. Each source is read in chronological order.
        out = self.run_ok(server, fr'''
set -o pipefail
for f in /var/log/mail.log /var/log/maillog /var/log/postfix.log; do
  sources=()
  for n in 4 3 2 1; do
    if [ -r "$f.$n" ]; then sources+=("$f.$n")
    elif [ -r "$f.$n.gz" ] && command -v gzip >/dev/null; then sources+=("$f.$n.gz"); fi
  done
  if [ -r "$f" ] && [ -s "$f" ]; then sources+=("$f"); fi
  if [ "${{#sources[@]}}" -gt 0 ]; then
    printf '%s\n' "${{sources[*]}}"
    for source in "${{sources[@]}}"; do
      case "$source" in
        *.gz) gzip -cd -- "$source" | tail -n {limit};;
        *) tail -n {limit} -- "$source";;
      esac || exit 1
    done | tail -n {limit} | cut -c1-1600
    exit $?
  fi
done
printf '%s\n' 'System journal'
journalctl SYSLOG_FACILITY=2 -n {limit} --no-pager --quiet -o short-iso | cut -c1-1600
''', timeout=25, read=True)
        source, _, log = out.partition('\n')
        report = search_delivery(log, query)
        return {**report, 'source': source, 'lines': len(log.splitlines()), 'limit': limit}

    # ------------------------------------------------------------------ hostname
    @staticmethod
    def _mail_hostname(value):
        if not isinstance(value, str) or not HOST_RE.fullmatch(value.strip().lower().rstrip('.')):
            raise MailError('Enter a valid mail hostname, like mail.example.com.')
        return value.strip().lower().rstrip('.')

    _HOSTNAME_LOCK = r"""
set -euo pipefail
fail() { printf '%s\n' "$*" >&2; exit 1; }
D=/etc/shellman-mail
[ -f "$D/installed" ] || fail "This server does not have a ShellMan mail installation."
umask 077
exec 9>"$D/hostname.lock"
flock -n 9 || fail "Another mail hostname or certificate operation is running."
"""

    _HOSTNAME_DNS = r"""
# Compare both address families. Alias records are fine if their addresses agree.
addresses() {
    { getent ahostsv4 "$1" || true; getent ahostsv6 "$1" || true; } |
        awk '$2 == "STREAM" && $1 !~ /^::ffff:/ {print $1}' | sort -u
}
OLD_IPS=$(addresses "$OLD")
NEW_IPS=$(addresses "$NEW")
[ -n "$OLD_IPS" ] && [ "$OLD_IPS" = "$NEW_IPS" ] ||
    fail "Keep the old DNS record and point the new DNS-only name at the same server IP addresses first."
"""

    _HOSTNAME_FORCE_DNS = r"""
NEW_IPS=$({ getent ahostsv4 "$NEW" || true; getent ahostsv6 "$NEW" || true; } |
    awk '$2 == "STREAM" && $1 !~ /^::ffff:/ {print $1}' | sort -u)
[ -n "$NEW_IPS" ] || fail "The new hostname does not resolve. Publish its DNS-only VPS address first."
LOCAL_IPS=$(ip -o addr show scope global 2>/dev/null | awk '{split($4,a,"/"); print a[1]}' || true)
for ip in $NEW_IPS; do
    grep -qxF "$ip" <<<"$LOCAL_IPS" && continue
    family=-4
    [[ "$ip" != *:* ]] || family=-6
    public=$(curl "$family" -fsS --max-time 4 https://api64.ipify.org || true)
    [ "$ip" = "$public" ] || fail "The new hostname has an address ($ip) that ShellMan could not match to this VPS."
done
"""

    def change_hostname(self, server, old, new, *, apply=False, force=False):
        old, new = self._mail_hostname(old), self._mail_hostname(new)
        if old == new:
            raise MailError('Enter a different hostname.')
        prefix = f'OLD={shlex.quote(old)}; NEW={shlex.quote(new)}; APPLY={int(apply)}; FORCE={int(force)}\n'
        out = self.run_ok(server, prefix + self._HOSTNAME_LOCK + r"""
[ "$(cat "$D/hostname")" = "$OLD" ] || fail "The mail hostname changed. Refresh Mail and try again."
[ "$(postconf -h myhostname)" = "$OLD" ] || fail "Postfix and ShellMan disagree on the current hostname."
[ "$(postconf -h config_directory)" = /etc/postfix ] || fail "Custom Postfix configuration directories are not supported."
[ -f /etc/postfix/main.cf ] && [ ! -L /etc/postfix/main.cf ] &&
    [ ! -L "$D/hostname" ] || fail "Custom configuration symlinks are not supported for this operation."
postfix status >/dev/null 2>&1 || fail "Start Postfix before changing the mail hostname."
""" + (self._HOSTNAME_FORCE_DNS if force else self._HOSTNAME_DNS) + r"""
T="$D/tls"
CERT="$T/fullchain.pem"
KEY="$T/privkey.pem"
NAMES=("$OLD" "$NEW")
if [ "$FORCE" = 1 ]; then
    CERT="/etc/letsencrypt/live/shellman-mail-$NEW/fullchain.pem"
    KEY="/etc/letsencrypt/live/shellman-mail-$NEW/privkey.pem"
    NAMES=("$NEW")
    if [ ! -s "$CERT" ] || [ ! -s "$KEY" ]; then
        [ "$APPLY" = 0 ] && { echo cert_needed; exit 0; }
        fail "Prepare the new-hostname TLS certificate first."
    fi
    [ -s "$T/fullchain.pem" ] && [ -s "$T/privkey.pem" ] ||
        fail "The current mail TLS files are missing. Repair mail TLS before changing the hostname."
fi
[ -s "$CERT" ] && [ -s "$KEY" ] || fail "Install a TLS certificate for the old and new hostnames first."
verify_live() {
    local name=$1
    timeout 8 openssl s_client -connect 127.0.0.1:993 -servername "$name" -verify_hostname "$name" \
        -verify_return_error -brief -no_ign_eof </dev/null >/dev/null 2>&1 ||
        fail "Local IMAPS (993) did not present a trusted certificate for $name."
    timeout 8 openssl s_client -connect 127.0.0.1:587 -starttls smtp -servername "$name" -verify_hostname "$name" \
        -verify_return_error -brief -no_ign_eof </dev/null >/dev/null 2>&1 ||
        fail "Local SMTP submission (587) did not present a trusted certificate for $name."
}
for name in "${NAMES[@]}"; do
    if ! openssl verify -purpose sslserver -verify_hostname "$name" -untrusted "$CERT" "$CERT" >/dev/null 2>&1; then
        if [ "$FORCE" = 1 ]; then
            [ "$APPLY" = 0 ] && { echo cert_needed; exit 0; }
            fail "The staged certificate must be trusted and cover the new hostname."
        fi
        fail "The active mail certificate must be trusted and cover both names. Use Prepare TLS for new hostname first."
    fi
    if [ "$FORCE" = 0 ]; then verify_live "$name"; fi
done
CERT_KEY=$(openssl x509 -in "$CERT" -noout -pubkey 2>/dev/null) || fail "Cannot read the active certificate."
PRIVATE_KEY=$(openssl pkey -in "$KEY" -passin pass: -pubout 2>/dev/null) || fail "Cannot read the active certificate key."
[ "$CERT_KEY" = "$PRIVATE_KEY" ] || fail "The active mail certificate does not match its key."
[ "$APPLY" = 1 ] || exit 0

# Back up the hostname settings and, for forced cutover, the active TLS files.
B=$(mktemp -d "$D/hostname-backup.XXXXXXXX")
NEXT=''
rollback() {
    rc=$?
    trap - EXIT HUP INT TERM
    [ -z "$NEXT" ] || rm -f -- "$NEXT"
    if [ "$rc" -ne 0 ]; then
        tls_ok=1
        if [ "$FORCE" = 1 ]; then
            rm -f -- "$T/fullchain.pem" "$T/privkey.pem" &&
                cp -a -- "$B/fullchain.pem" "$B/privkey.pem" "$T/" &&
                doveadm reload >/dev/null 2>&1 || tls_ok=0
        fi
        if cp -a -- "$B/main.cf" /etc/postfix/main.cf &&
           cp -a -- "$B/hostname" "$D/hostname" &&
           postfix reload >/dev/null 2>&1 && [ "$tls_ok" = 1 ]; then
            rm -rf -- "$B"
            printf '%s\n' "Hostname change failed; previous configuration restored." >&2
        else
            printf '%s\n' "Automatic rollback could not finish. Configuration backup retained at $B." >&2
        fi
    else
        rm -rf -- "$B"
    fi
    exit "$rc"
}
cp -a -- /etc/postfix/main.cf "$D/hostname" "$B/"
if [ "$FORCE" = 1 ]; then cp -a -- "$T/fullchain.pem" "$T/privkey.pem" "$B/"; fi
trap rollback EXIT
trap 'exit 1' HUP INT TERM
NEXT=$(mktemp "$D/.hostname.XXXXXXXX")
cp -a -- "$B/hostname" "$NEXT"
printf '%s\n' "$NEW" > "$NEXT"
postconf -e "myhostname=$NEW"
[ "$(postconf -h myhostname)" = "$NEW" ]
if [ "$FORCE" = 1 ]; then
    ln -sfn -- "$CERT" "$T/fullchain.pem"
    ln -sfn -- "$KEY" "$T/privkey.pem"
    doveadm reload
fi
postfix reload
if [ "$FORCE" = 1 ]; then verify_live "$NEW"; fi
postfix status >/dev/null 2>&1
mv -f -- "$NEXT" "$D/hostname"
NEXT=''
if [ "$FORCE" = 1 ]; then rm -f -- "$T/selfsigned"; fi
""", timeout=85)
        return {'old_hostname': old, 'hostname': new, 'certificate_needed': 'cert_needed' in out.splitlines()}

    # ------------------------------------------------------------------ TLS
    def issue_cert(self, server, method, email_addr, additional_hostname=None, expected_hostname=None, *, force=False):
        m = {'standalone': '--standalone', 'nginx': '--nginx', 'apache': '--apache'}.get(method)
        if not m:
            raise MailError('Unknown method.')
        email_addr = email_addr.strip() if isinstance(email_addr, str) else ''
        if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[a-z]{2,}", email_addr, re.I):
            raise MailError("Enter an email address for Let's Encrypt notices.")
        old = self._mail_hostname(expected_hostname) if expected_hostname else ''
        new = self._mail_hostname(additional_hostname) if additional_hostname else ''
        if (new and (not old or old == new)) or (force and not new):
            raise MailError('Enter a different additional hostname.')
        prefix = ' '.join(f'{k}={shlex.quote(v)};' for k, v in
                          [('OLD', old), ('NEW', new), ('METHOD', m), ('EMAIL', email_addr), ('FORCE', str(int(force)))]) + '\n'
        out = self.run_ok(server, prefix + self._HOSTNAME_LOCK + r"""
HOST=$(cat "$D/hostname")
[[ "$HOST" =~ ^[a-z0-9.-]+$ ]] || fail "This installation has an invalid mail hostname."
[ -z "$OLD" ] || [ "$OLD" = "$HOST" ] || fail "The mail hostname changed. Refresh Mail and try again."
""" + (self._HOSTNAME_FORCE_DNS if force else self._HOSTNAME_DNS if new else '') + r"""
command -v certbot >/dev/null || { apt-get install -y -qq certbot >/dev/null 2>&1 || dnf install -y certbot >/dev/null 2>&1 || yum install -y certbot >/dev/null 2>&1; }
command -v certbot >/dev/null || fail "Certbot is not installed and could not be installed."
CERT="$D/tls/fullchain.pem"
LINEAGE="$HOST"
LINK=$(readlink "$CERT" || true)
if [[ "$LINK" =~ ^/etc/letsencrypt/live/([a-zA-Z0-9.-]+)/fullchain[.]pem$ ]]; then
    LINEAGE="${BASH_REMATCH[1]}"
fi

# Retain existing DNS names, including names still used by old clients.
declare -A SEEN=()
DOMAINS=()
add_name() {
    [ -z "${SEEN[$1]:-}" ] || return 0
    SEEN[$1]=1
    DOMAINS+=(-d "$1")
}
if [ "$FORCE" = 1 ]; then
    LINEAGE="shellman-mail-$NEW"
    add_name "$NEW"
else
    add_name "$HOST"
    [ -z "$NEW" ] || add_name "$NEW"
fi
if [ "$FORCE" = 0 ] && [ -s "$CERT" ]; then
    SAN=$(openssl x509 -in "$CERT" -noout -ext subjectAltName 2>/dev/null) ||
        fail "Cannot read the active certificate names."
    while IFS= read -r name; do
        name="${name#DNS:}"
        [[ "$name" =~ ^[a-zA-Z0-9.-]+$ ]] ||
            fail "This certificate has a wildcard or custom DNS name. Manage it with your existing certificate tooling."
        add_name "${name,,}"
    done < <(printf '%s\n' "$SAN" | grep -oE 'DNS:[^,[:space:]]+' || true)
fi

HOOKS=()
if [ "$METHOD" = --standalone ]; then
    P80=$(ss -ltnp 2>/dev/null | awk '$4 ~ /:80$/ { print }' | sed -nE 's/.*users:\(\("([^"]+)".*/\1/p' | sed -n '1p')
    case "$P80" in
        "") ;;
        nginx|apache2|httpd) HOOKS=(--pre-hook "systemctl stop $P80" --post-hook "systemctl start $P80") ;;
        *) fail "Port 80 is used by '$P80'. Free it before issuing a certificate." ;;
    esac
fi
if ! OUT=$(certbot certonly "$METHOD" "${HOOKS[@]}" --cert-name "$LINEAGE" --expand "${DOMAINS[@]}" \
    -m "$EMAIL" --agree-tos --non-interactive 2>&1); then
    fail "Certificate was not issued: $(printf '%s\n' "$OUT" | tail -n 6 | tr '\n' ' ' | cut -c1-700)"
fi
L="/etc/letsencrypt/live/$LINEAGE"
[ -s "$L/fullchain.pem" ] && [ -s "$L/privkey.pem" ] || fail "The issued certificate files could not be found."
for ((i=1; i<${#DOMAINS[@]}; i+=2)); do
    openssl verify -purpose sslserver -verify_hostname "${DOMAINS[i]}" \
        -untrusted "$L/fullchain.pem" "$L/fullchain.pem" >/dev/null 2>&1 ||
        fail "The issued certificate does not cover every required hostname."
done
CERT_KEY=$(openssl x509 -in "$L/fullchain.pem" -noout -pubkey)
PRIVATE_KEY=$(openssl pkey -in "$L/privkey.pem" -passin pass: -pubout)
[ "$CERT_KEY" = "$PRIVATE_KEY" ] || fail "The issued certificate does not match its key."

install_renewal_hook() {
    mkdir -p /etc/letsencrypt/renewal-hooks/deploy
    printf '#!/bin/sh\npostfix reload; doveadm reload\n' > /etc/letsencrypt/renewal-hooks/deploy/shellman-mail.sh
    chmod +x /etc/letsencrypt/renewal-hooks/deploy/shellman-mail.sh
}
if [ "$FORCE" = 1 ]; then
    install_renewal_hook
    echo "New-hostname certificate prepared. Current mail TLS is still active."
    exit 0
fi

T="$D/tls"
B=$(mktemp -d "$D/tls-backup.XXXXXXXX")
for name in fullchain.pem privkey.pem selfsigned; do
    if [ -e "$T/$name" ] || [ -L "$T/$name" ]; then cp -a -- "$T/$name" "$B/"; fi
done
restore_tls() {
    rc=$?
    trap - EXIT HUP INT TERM
    if [ "$rc" -ne 0 ]; then
        ok=1
        for name in fullchain.pem privkey.pem selfsigned; do
            rm -f -- "$T/$name" || ok=0
            if [ -e "$B/$name" ] || [ -L "$B/$name" ]; then cp -a -- "$B/$name" "$T/" || ok=0; fi
        done
        postfix reload >/dev/null 2>&1 || ok=0
        doveadm reload >/dev/null 2>&1 || ok=0
        if [ "$ok" = 0 ]; then
            printf '%s\n' "Certificate activation failed and rollback could not finish. Backup: $B" >&2
            exit "$rc"
        fi
        printf '%s\n' "Certificate activation failed; previous TLS configuration restored." >&2
    fi
    rm -rf -- "$B"
    exit "$rc"
}
trap restore_tls EXIT
trap 'exit 1' HUP INT TERM
ln -sfn "$L/fullchain.pem" "$CERT"
ln -sfn "$L/privkey.pem" "$T/privkey.pem"
postfix reload
doveadm reload
rm -f "$T/selfsigned"
install_renewal_hook
echo "Certificate installed."
""", timeout=240)
        return out.strip().splitlines()[-1] if out.strip() else 'Certificate installed.'

    # ------------------------------------------------------------------ health
    _port_names = {25: 'SMTP delivery', 465: 'SMTP submission over TLS',
                   587: 'SMTP submission with STARTTLS', 993: 'IMAP over TLS'}
    _outbound_hosts = {25: 'gmail-smtp-in.l.google.com', 465: 'smtp.gmail.com', 587: 'smtp.gmail.com'}

    def port_plan(self, server):
        def group(direction, title, sub, ports):
            checks = [{'port': p, 'name': f'{p} · {self._port_names[p]}',
                       'status': 'pending', 'detail': 'Checking...'} for p in ports]
            return {'direction': direction, 'title': title, 'sub': sub, 'checks': checks}
        return {'groups': [
            group('inbound', 'Inbound to the VPS', f'From ShellMan to {server.host}. '
                  'A private or same-host path only tests that network.', self._port_names),
            group('outbound', 'Outbound from the VPS', 'TCP connections to Google mail endpoints. '
                  'Availability can differ for other destinations. No mail is sent.', self._outbound_hosts),
        ]}

    def check_mail_port(self, server, direction, port):
        if direction == 'inbound' and port in self._port_names:
            host = server.host
            try:
                with socket.create_connection((host, port), timeout=4):
                    pass
                status, detail = 'ok', f'{host}:{port} accepted a TCP connection from ShellMan.'
            except socket.gaierror:
                status, detail = 'warn', f'ShellMan could not resolve {host}.'
            except OSError as exc:
                status, detail = 'fail', f'ShellMan could not connect to {host}:{port} ({exc}).'
        elif direction == 'outbound' and port in self._outbound_hosts:
            target = self._outbound_hosts[port]
            command = (f"command -v timeout >/dev/null || exit 125; "
                       f"timeout 5 bash -c 'exec 3<>/dev/tcp/{target}/{port}'")
            code, _, _ = ssh_manager.execute(server, command, timeout=10, use_lock=False)
            if code == 0:
                status, detail = 'ok', 'TCP connection succeeded.'
            elif code in (1, 124):
                status, detail = 'fail', 'TCP connection failed or timed out.'
            else:
                status, detail = 'warn', 'Probe unavailable. Check SSH access and the timeout utility.'
            detail = f'{target}:{port} — {detail}'
        else:
            raise MailError('Unknown mail port check.')
        return {'port': port, 'name': f'{port} · {self._port_names[port]}', 'status': status, 'detail': detail}

    def port_health(self, server):
        report = self.port_plan(server)
        incoming, outgoing = report['groups']
        with ThreadPoolExecutor(max_workers=len(incoming['checks'])) as pool:
            tasks = [pool.submit(self.check_mail_port, server, 'inbound', c['port']) for c in incoming['checks']]
            incoming['checks'] = [task.result() for task in tasks]
        outgoing['checks'] = [self.check_mail_port(server, 'outbound', c['port']) for c in outgoing['checks']]
        return report

    def health(self, server, domains=None):
        """Checks grouped by scope: the server itself, then one group per mail domain with its own sending route."""
        st = self.status(server)
        ip = st.get('ip') or ''
        host = st.get('hostname', '')
        if domains is not None and any(d not in st['domains'] for d in domains):
            raise MailError('The selected domain is no longer configured on this server.')
        doms = list(domains if domains is not None else st['domains'])
        relays = self._relay_load(server)
        by_scope = {r['scope']: r for r in relays}
        route = {d: (by_scope.get(d) or by_scope.get('*')) for d in doms}
        direct = [d for d in doms if not route[d]]
        need_direct = not doms or bool(direct)
        reach = self._reach(server, sorted({(r['host'], r['port']) for r in route.values() if r}))
        from models.server import Server
        _names = {}

        def vname(i):
            if i not in _names:
                t = Server.query.get(i)
                _names[i] = t.name if t else f'#{i} (removed)'
            return _names[i]

        def mk(name, ok, detail, fix=''):
            return {'name': name, 'status': 'ok' if ok is True else ('warn' if ok is None else 'fail'), 'detail': detail, 'fix': fix}

        server_checks = [mk('Services', st['run_postfix'] and st['run_dovecot'] and st['run_opendkim'],
                            'Postfix %s, Dovecot %s, OpenDKIM %s' % tuple('running' if st[k] else 'stopped' for k in ('run_postfix', 'run_dovecot', 'run_opendkim')),
                            'Press Restart services.')]
        out = self.run(server, r'''
for p in 25 587 993 465; do if (exec 3<>/dev/tcp/127.0.0.1/$p) 2>/dev/null; then echo "l$p=1"; else echo "l$p=0"; fi; done
if [ __DIRECT__ = 1 ]; then
  if timeout 8 bash -c 'exec 3<>/dev/tcp/gmail-smtp-in.l.google.com/25; head -c 40 <&3' 2>/dev/null | grep -q '^220'; then echo out25=1; else echo out25=0; fi
  IP=__IP__
  if [ -n "$IP" ]; then
    R=$(echo $IP | awk -F. '{print $4"."$3"."$2"."$1}')
    echo "ptr=$(getent hosts $IP 2>/dev/null | awk '{print $2}' | head -1)"
    for z in __ZONES__; do echo "bl_$z=$(getent ahostsv4 $R.$z 2>/dev/null | awk 'NR==1{print $1}')"; done
  fi
fi
'''.replace('__DIRECT__', '1' if need_direct else '0').replace('__IP__', shlex.quote(ip)).replace('__ZONES__', ' '.join(z for z, _ in DNSBLS)), timeout=40, read=True)[1]
        kv = dict(l.split('=', 1) for l in out.splitlines() if '=' in l)
        up25 = kv.get('l25', '0') != '0'
        server_checks.append(mk('Port 25 in (receiving)', up25, 'Postfix is listening on port 25.' if up25 else 'Nothing listens on port 25.',
                                'Start the services. Then open port 25 in the provider firewall.'))
        apps = kv.get('l587', '0') != '0' and kv.get('l993', '0') != '0'
        server_checks.append(mk('Ports 587 / 993 (mail apps)', apps, 'Submission 587 and IMAPS 993 are listening.' if apps else 'Port 587 or 993 is not listening.', 'Run the install again.'))
        if host:
            try:
                a_rec = self._doh(host, 'A')
                server_checks.append(mk('Mail host A record', bool(ip) and ip in a_rec, f'{host} -> {", ".join(a_rec) or "nothing"}',
                                        f'Point {host} to {ip or "this server IP"} (DNS only, not proxied).'))
            except Exception as e:
                server_checks.append(mk('Mail host A record', None, f'Could not check DNS from ShellMan: {e}'))
        groups = [{'title': 'This server', 'sub': (f'{host or "no host name"}' + (f'  ·  IP {ip}' if ip else '')), 'checks': server_checks}]

        for d in doms:
            r = route[d]
            if r:
                scope = 'default relay' if d not in by_scope else 'relay for this domain'
                if r.get('via'):
                    sub = f"Sends through your server {vname(r['via'])} ({r['host']}:{r['port']}) ({scope})"
                else:
                    sub = f"Sends through {r['host']}:{r['port']} as {r['user']} ({scope})"
                ok = reach.get(f"{r['host']}:{r['port']}", False)
                chk = [mk('Sending route', ok, f"Outgoing mail goes through {r['host']}:{r['port']} and it is reachable." if ok else
                          f"Outgoing mail is set to go through {r['host']}:{r['port']}, but this server cannot connect to it.",
                          'Check the host and port in the Sending tab, and that the provider firewall allows outbound connections.')]
            else:
                sub = 'Sends directly from this server (port 25)'
                chk = [mk('Sending route', kv.get('out25') == '1',
                          'This server can reach other mail servers on port 25.' if kv.get('out25') == '1' else 'The VPS could not confirm an SMTP greeting from gmail-smtp-in.l.google.com on port 25.',
                          'Ask the provider to unblock outbound port 25, or set up a relay for this domain in the Sending tab.')]
            chk += self._dns_checks(server, d, host, ip, bool(r), r['host'] if r and r.get('via') else '')
            groups.append({'title': d, 'sub': sub, 'checks': chk})

        for tid in sorted({r['via'] for r in route.values() if r and r.get('via')}):
            groups.append(self._via_group(tid, vname(tid), sorted({d for d in doms if route[d] and route[d].get('via') == tid})))

        if need_direct:
            ptr = kv.get('ptr', '')
            ipc = []
            if not ip:
                ipc.append(mk('Public IP', None, 'The server public IP could not be found, so PTR and blocklist checks were skipped.'))
            else:
                ipc.append(mk('Reverse DNS (PTR)', bool(ptr) and ptr.rstrip('.') == host, f'IP {ip} resolves back to "{ptr or "nothing"}". It should be {host}.',
                              f'Set the PTR / rDNS of {ip} to {host} in the provider panel. Big providers reject mail without it.'))
                for z, label in DNSBLS:
                    rr = kv.get('bl_' + z, '')
                    if rr.startswith('127.255.255') or rr.startswith('127.255.254'):
                        ipc.append(mk(f'Blocklist: {label}', None, 'The check was refused for this resolver. Result unknown.'))
                    elif rr.startswith('127.'):
                        ipc.append(mk(f'Blocklist: {label}', False, f'{ip} is listed ({rr}).', 'Request removal on the blocklist website.'))
                    else:
                        ipc.append(mk(f'Blocklist: {label}', True, f'{ip} is not listed.'))
            who = ', '.join(direct) if direct else 'mail sent from this server'
            groups.append({'title': 'Server IP reputation', 'sub': f'Matters only for domains that send directly: {who}', 'checks': ipc})
        else:
            groups.append({'title': 'Server IP reputation', 'sub': 'The checked domains send through a relay. Receivers see the relay IP.', 'checks': []})
        flat = [dict(c, group=g['title']) for g in groups for c in g['checks']]
        return {'groups': groups, 'checks': flat, 'status': st}

    def _via_group(self, tid, name, doms):
        """Checks on a server used as an outgoing relay: its port 25, reverse DNS and blocklists."""
        from models.server import Server
        t = Server.query.get(tid)
        title = f'Relay server: {name}'
        sub = 'Sends mail for ' + ', '.join(doms) + '. Its IP is what receivers see.'

        def mk(n, ok, detail, fix=''):
            return {'name': n, 'status': 'ok' if ok is True else ('warn' if ok is None else 'fail'), 'detail': detail, 'fix': fix}
        if not t:
            return {'title': title, 'sub': sub, 'checks': [mk('Relay server', False, 'This server was removed from ShellMan.', 'Set the Sending route again.')]}
        try:
            out = self.run(t, r'''
IP=$(curl -s4 --max-time 5 https://api.ipify.org 2>/dev/null)
echo "ip=$IP"
echo "myhost=$(postconf -h myhostname 2>/dev/null)"
echo "svc=$(postfix status >/dev/null 2>&1 && echo 1 || echo 0)"
if timeout 8 bash -c 'exec 3<>/dev/tcp/gmail-smtp-in.l.google.com/25; head -c 40 <&3' 2>/dev/null | grep -q '^220'; then echo out25=1; else echo out25=0; fi
if [ -n "$IP" ]; then
  R=$(echo $IP | awk -F. '{print $4"."$3"."$2"."$1}')
  echo "ptr=$(getent hosts $IP 2>/dev/null | awk '{print $2}' | head -1)"
  for z in __ZONES__; do echo "bl_$z=$(getent ahostsv4 $R.$z 2>/dev/null | awk 'NR==1{print $1}')"; done
fi
'''.replace('__ZONES__', ' '.join(z for z, _ in DNSBLS)), timeout=40, read=True)[1]
        except Exception as e:
            return {'title': title, 'sub': sub, 'checks': [mk('Relay server', None, f'Could not reach it over SSH: {e}')]}
        kv = dict(l.split('=', 1) for l in out.splitlines() if '=' in l)
        ip = kv.get('ip', '')
        ch = [mk('Postfix running', kv.get('svc') == '1', 'Postfix is running there.' if kv.get('svc') == '1' else 'Postfix is not running on that server.', 'Start Postfix there, or save the Sending route again.'),
              mk('Port 25 out', kv.get('out25') == '1', 'It can reach other mail servers on port 25.' if kv.get('out25') == '1' else 'Outbound port 25 is blocked there.', 'This server cannot deliver mail. Choose another relay server.')]
        if ip:
            ptr = kv.get('ptr', '').rstrip('.')
            want = kv.get('myhost', '')
            ch.append(mk('Reverse DNS (PTR)', bool(ptr) and ptr == want, f'{ip} resolves back to "{ptr or "nothing"}". Its mail name is "{want or "unknown"}".',
                         f'Set the PTR of {ip} to the name that server uses (for example {want or "its host name"}) in that provider panel.'))
            for z, label in DNSBLS:
                rr = kv.get('bl_' + z, '')
                if rr.startswith('127.255.255') or rr.startswith('127.255.254'):
                    ch.append(mk(f'Blocklist: {label}', None, 'The check was refused for this resolver. Result unknown.'))
                elif rr.startswith('127.'):
                    ch.append(mk(f'Blocklist: {label}', False, f'{ip} is listed ({rr}).', 'Request removal on the blocklist website.'))
                else:
                    ch.append(mk(f'Blocklist: {label}', True, f'{ip} is not listed.'))
        return {'title': title, 'sub': sub, 'checks': ch}

    def _doh(self, name, rtype):
        url = 'https://cloudflare-dns.com/dns-query?' + urllib.parse.urlencode({'name': name, 'type': rtype})
        req = urllib.request.Request(url, headers={'accept': 'application/dns-json'})
        with urllib.request.urlopen(req, timeout=8) as r:
            j = json.loads(r.read().decode())
        return [a.get('data', '') for a in j.get('Answer', []) if a.get('type') in (15, 16, 1)]

    def _dns_checks(self, server, d, host, ip, relayed=False, spf_ip=''):
        res = []
        soft = 'Optional while this domain sends through a relay, which signs mail itself. ' if relayed else ''

        def add(name, ok, detail, fix='', soft_fail=False):
            if ok is False and soft_fail and relayed:
                ok = None
            res.append({'name': name, 'status': 'ok' if ok is True else ('warn' if ok is None else 'fail'), 'detail': detail, 'fix': (soft + fix) if (soft_fail and relayed) else fix})
        try:
            mx = self._doh(d, 'MX')
            hosts = [m.split()[-1].rstrip('.').lower() for m in mx]
            add('MX (receiving)', host.lower() in hosts, 'MX: ' + (', '.join(hosts) or 'none'), f'Add an MX record pointing to {host}.')
            spf = [t.strip('"') for t in self._doh(d, 'TXT') if 'v=spf1' in t]
            if spf and spf_ip and f'ip4:{spf_ip}' not in spf[0]:
                add('SPF', False, f'{spf[0]} does not list the relay server {spf_ip}.', f'Add ip4:{spf_ip} to the SPF record. See DNS records in the Domains tab.')
            else:
                add('SPF', bool(spf), spf[0] if spf else 'No SPF record.', 'Add the SPF TXT record from DNS records.', soft_fail=not spf_ip)
            dk = self.dkim(server, d)
            got = ''.join(t.replace('"', '').replace(' ', '') for t in self._doh(dk['name'], 'TXT'))
            want = dk['value'].replace(' ', '')
            add('DKIM (this server key)', want in got, 'Public key found and matches.' if want in got else ('DKIM record is missing.' if not got else 'DKIM record does not match the server key.'),
                'Add the DKIM TXT record from DNS records.', soft_fail=True)
            dm = [t for t in self._doh('_dmarc.' + d, 'TXT') if 'v=DMARC1' in t]
            add('DMARC', bool(dm), dm[0].strip('"') if dm else 'No DMARC record.', 'Add the DMARC TXT record from DNS records.')
        except Exception as e:
            add('DNS lookup', None, f'Could not check DNS from ShellMan: {e}')
        return res

    # ------------------------------------------------------------------ Cloudflare
    def cloudflare_apply(self, cf, domain, records):
        """Create or update the records in the matching Cloudflare zone. Returns per-record results."""
        zone = None
        page = 1
        while page <= 10:
            zs = cf.list_zones(page=page, per_page=50)
            for z in zs:
                n = z.get('name', '')
                if (domain == n or domain.endswith('.' + n)) and (zone is None or len(n) > len(zone['name'])):
                    zone = z
            if len(zs) < 50:
                break
            page += 1
        if not zone:
            raise MailError(f'{domain} is not a zone in this Cloudflare account.')
        results = []
        for r in records:
            rec = {'type': r['type'], 'name': r['name'], 'content': r['value'], 'ttl': 1, 'proxied': False}
            if r['type'] == 'MX':
                rec['priority'] = r.get('priority', 10)
                rec['content'] = r['value'].rstrip('.')
            try:
                have = cf.list_dns_records(zone['id'], r['type'], r['name'])
                if r['type'] == 'TXT':
                    kind = r['value'].split(';')[0].split()[0] if r['value'] else ''
                    have = [h for h in have if h.get('content', '').strip('"').startswith(kind)]
                if have:
                    cf.update_dns_record(zone['id'], have[0]['id'], rec)
                    results.append({'record': f"{r['type']} {r['name']}", 'result': 'updated'})
                else:
                    cf.create_dns_record(zone['id'], rec)
                    results.append({'record': f"{r['type']} {r['name']}", 'result': 'created'})
            except Exception as e:
                results.append({'record': f"{r['type']} {r['name']}", 'result': 'failed', 'error': str(e)})
        return results

    # ------------------------------------------------------------------ webmail (IMAP over the SSH session)
    _secret_cache = {}

    def _master_secret(self, server):
        s = self._secret_cache.get(server.id)
        if not s:
            s = self.run_ok(server, 'cat /etc/shellman-mail/master-secret', timeout=15).strip()
            if not s:
                raise MailError('Mail is not installed on this server.')
            self._secret_cache[server.id] = s
        return s

    def imap(self, server, address):
        """Open an IMAP session for one mailbox. Close it with .logout()."""
        a = norm_address(address)
        secret = self._master_secret(server)
        client = ssh_manager.get_client(server)
        tr = client.get_transport()
        chan = tr.open_channel('direct-tcpip', ('127.0.0.1', 143), ('127.0.0.1', 0), timeout=15)
        chan.settimeout(60)
        M = _TunnelIMAP(chan)
        try:
            M.login(f'{a}*{MASTER_USER}', secret)
        except imaplib.IMAP4.error:
            self._secret_cache.pop(server.id, None)
            try:
                M.shutdown()
            except Exception:
                pass
            raise MailError('Could not open this mailbox. Check that it exists and that Dovecot is running.')
        return M

    @staticmethod
    def _dec(v):
        try:
            return str(make_header(decode_header(v or '')))
        except Exception:
            return v or ''

    @staticmethod
    def _q(name):
        return '"' + name.replace('\\', '\\\\').replace('"', '\\"') + '"'

    def folders(self, server, address, *, selectable_only=False):
        M = self.imap(server, address)
        try:
            typ, data = M.list()
            if typ != 'OK' and selectable_only:
                raise MailError('Could not list mailbox folders.')
            out = []
            for raw in data or []:
                if raw is None:
                    continue
                line = raw.decode('utf-8', 'replace') if isinstance(raw, bytes) else raw
                m = re.match(r'\((?P<f>[^)]*)\) "(?P<s>[^"]*)" (?P<n>.+)$', line)
                if not m:
                    continue
                name = m.group('n').strip()
                if name.startswith('"') and name.endswith('"'):
                    name = name[1:-1].replace('\\"', '"')
                flags = m.group('f')
                if selectable_only and r'\noselect' in flags.lower().split():
                    continue
                if selectable_only:
                    out.append({'name': name})
                    continue
                typ2, st = M.status(self._q(name), '(MESSAGES UNSEEN)')
                total = unseen = 0
                if typ2 == 'OK' and st and st[0]:
                    s = st[0].decode() if isinstance(st[0], bytes) else st[0]
                    mm = re.search(r'MESSAGES (\d+)', s)
                    uu = re.search(r'UNSEEN (\d+)', s)
                    total = int(mm.group(1)) if mm else 0
                    unseen = int(uu.group(1)) if uu else 0
                role = ''
                for r in ('Sent', 'Drafts', 'Trash', 'Junk'):
                    if '\\' + r in flags:
                        role = r.lower()
                if name.upper() == 'INBOX':
                    role = 'inbox'
                out.append({'name': name, 'role': role, 'total': total, 'unseen': unseen})
            order = {'inbox': 0, 'drafts': 1, 'sent': 2, 'junk': 3, 'trash': 4}
            out.sort(key=lambda f: (order.get(f.get('role'), 9), f['name'].lower()))
            return out
        finally:
            _close(M)

    def export_mailbox(self, server, address, output):
        """Write a mailbox archive to a seekable file without marking messages read."""
        folders = self.folders(server, address, selectable_only=True)
        M = self.imap(server, address)
        try:
            manifest = {'version': 1, 'folders': []}
            count = total = 0
            with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
                for folder in folders:
                    name = folder['name']
                    kind, _ = M.select(self._q(name), readonly=True)
                    if kind != 'OK':
                        raise MailError(f'Could not open folder {name}.')
                    kind, data = M.uid('SEARCH', 'ALL')
                    if kind != 'OK' or not data:
                        raise MailError(f'Could not list messages in {name}.')
                    entries = []
                    manifest['folders'].append({'name': name, 'messages': entries})
                    for uid in (data[0] or b'').split():
                        count += 1
                        if count > MAIL_ARCHIVE_MESSAGES:
                            raise MailError('Mailbox exceeds the 20,000-message export limit.')
                        kind, info = M.uid('FETCH', uid, '(RFC822.SIZE)')
                        size = re.search(rb'RFC822\.SIZE (\d+)', (info[0] or b'')) if info else None
                        if kind != 'OK' or not size:
                            raise MailError(f'A message in {name} changed during export. Try again.')
                        length = int(size[1])
                        total += length
                        if length > MAIL_MESSAGE_BYTES or total > MAIL_ARCHIVE_BYTES:
                            raise MailError('Export exceeds the 32 MiB per message or 512 MiB total limit.')
                        kind, data = M.uid('FETCH', uid, '(FLAGS INTERNALDATE BODY.PEEK[])')
                        item = next((entry for entry in data or [] if isinstance(entry, tuple)), None)
                        if kind != 'OK' or item is None or len(item[1]) != length:
                            raise MailError(f'A message in {name} changed during export. Try again.')
                        metadata, raw = item
                        stamp = re.search(rb'INTERNALDATE "([^"]+)"', metadata)
                        date = email.utils.parsedate_to_datetime(stamp[1].decode()).timestamp() if stamp else None
                        flags = [flag.decode('ascii') for flag in imaplib.ParseFlags(metadata) if flag in MAIL_ARCHIVE_FLAGS]
                        member = f'messages/{count}.eml'
                        archive.writestr(member, raw)
                        entries.append({'file': member, 'flags': flags, 'date': date})
                archive.writestr('mailbox.json', json.dumps(manifest))
        finally:
            _close(M)

    @staticmethod
    def _archive_folder(name):
        # IMAP LIST uses ASCII modified UTF-7. Quote printable names as one argument.
        if not isinstance(name, str) or not re.fullmatch(r'[ -~]{1,1024}', name):
            raise MailError('The archive contains an invalid IMAP folder name.')
        return name

    def import_mailbox(self, server, address, upload, filename, folder='INBOX'):
        if filename.lower().endswith('.eml'):
            raw = upload.read(MAIL_MESSAGE_BYTES + 1)
            if not raw or len(raw) > MAIL_MESSAGE_BYTES:
                raise MailError('Choose a nonempty .eml file of up to 32 MiB.')
            return self._append_mail_archive(server, address, [(self._archive_folder(folder), [
                {'file': None, 'flags': [], 'date': None}
            ])], lambda _: raw)
        try:
            with zipfile.ZipFile(upload) as archive:
                files = archive.infolist()
                manifest_info = archive.getinfo('mailbox.json')
                if (len(files) > MAIL_ARCHIVE_MESSAGES + 1 or manifest_info.file_size > 16 * 1024 * 1024
                        or sum(info.file_size for info in files if info is not manifest_info) > MAIL_ARCHIVE_BYTES
                        or any(info.file_size > MAIL_MESSAGE_BYTES for info in files)):
                    raise MailError('The archive exceeds the mailbox import limits.')
                manifest = json.loads(archive.read(manifest_info))
                if manifest['version'] != 1 or not isinstance(manifest['folders'], list):
                    raise ValueError
                names = set()
                members = {'mailbox.json'}
                folders = []
                for folder_data in manifest['folders']:
                    name = self._archive_folder(folder_data['name'])
                    entries = folder_data['messages']
                    key = 'INBOX' if name.upper() == 'INBOX' else name
                    if key in names or not isinstance(entries, list):
                        raise ValueError
                    names.add(key)
                    for entry in entries:
                        member, flags, date = entry['file'], entry['flags'], entry['date']
                        if (not re.fullmatch(r'messages/[1-9][0-9]*\.eml', member) or member in members
                                or not isinstance(flags, list)
                                or any(flag not in MAIL_ARCHIVE_FLAG_NAMES for flag in flags)
                                or (date is not None and (type(date) not in (int, float)
                                    or not -2208988800 <= date <= 253402214399))):
                            raise ValueError
                        members.add(member)
                    folders.append((name, entries))
                if (len(files) != len(members) or set(archive.namelist()) != members
                        or archive.testzip() is not None):
                    raise ValueError
                return self._append_mail_archive(server, address, folders, archive.read)
        except (zipfile.BadZipFile, KeyError, TypeError, ValueError, RuntimeError, NotImplementedError) as exc:
            raise MailError('Choose a valid ShellMan mailbox ZIP archive or an .eml file.') from exc

    def _append_mail_archive(self, server, address, folders, read):
        M = self.imap(server, address)
        imported = 0
        try:
            for name, entries in folders:
                quoted = self._q(name)
                kind, _ = M.status(quoted, '(MESSAGES)')
                if kind != 'OK':
                    kind, _ = M.create(quoted)
                    if kind != 'OK' and M.status(quoted, '(MESSAGES)')[0] != 'OK':
                        raise MailError(f'Could not create folder {name}.')
                for entry in entries:
                    flags = ' '.join(entry['flags']) or None
                    kind, _ = M.append(quoted, flags, entry['date'], read(entry['file']))
                    if kind != 'OK':
                        raise MailError(f'Server refused a message in {name}. Check mailbox quota and message size.')
                    imported += 1
        except Exception as exc:
            logger.warning('Mailbox import stopped after %s messages', imported, exc_info=True)
            detail = str(exc) if isinstance(exc, MailError) else 'The mail connection or archive failed.'
            raise MailError(f'Import stopped after confirming {imported} messages. {detail} '
                            'Check the destination before retrying to avoid duplicates.') from exc
        finally:
            _close(M)
        return imported

    def messages(self, server, address, mailbox, page=0, query='', per_page=40):
        M = self.imap(server, address)
        try:
            typ, _ = M.select(self._q(mailbox), readonly=True)
            if typ != 'OK':
                raise MailError('Folder not found.')
            if query:
                M._encoding = 'utf-8'
                typ, d = M.uid('SEARCH', 'CHARSET', 'UTF-8', 'TEXT', self._q(query))
            else:
                typ, d = M.uid('SEARCH', 'ALL')
            uids = (d[0] or b'').split()
            total = len(uids)
            uids.reverse()
            start = max(0, int(page)) * per_page
            sel = uids[start:start + per_page]
            msgs = []
            hints = {}
            if sel:
                typ, data = M.uid('FETCH', b','.join(sel).decode(),
                                  '(UID FLAGS RFC822.SIZE BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE CONTENT-TYPE CONTENT-TRANSFER-ENCODING)])')
                for item in data:
                    if not isinstance(item, tuple):
                        continue
                    meta = item[0].decode('utf-8', 'replace')
                    uid = re.search(r'UID (\d+)', meta)
                    fl = re.search(r'FLAGS \(([^)]*)\)', meta)
                    sz = re.search(r'RFC822.SIZE (\d+)', meta)
                    hdr = email.message_from_bytes(item[1])
                    flags = fl.group(1) if fl else ''
                    try:
                        dt = email.utils.parsedate_to_datetime(hdr.get('Date')).timestamp()
                    except Exception:
                        dt = 0
                    low = meta.lower()
                    has_att = '"attachment"' in low or bool(re.search(r'\("name" "', low)) or '"filename" "' in low
                    hints[int(uid.group(1)) if uid else 0] = (str(hdr.get('Content-Type') or ''), str(hdr.get('Content-Transfer-Encoding') or ''))
                    msgs.append({
                        'has_att': has_att,
                        'uid': int(uid.group(1)) if uid else 0,
                        'from': self._dec(hdr.get('From')), 'to': self._dec(hdr.get('To')),
                        'subject': self._dec(hdr.get('Subject')) or '(no subject)',
                        'date': dt, 'size': int(sz.group(1)) if sz else 0,
                        'seen': '\\Seen' in flags, 'starred': '\\Flagged' in flags,
                    })
                msgs.sort(key=lambda m: m['uid'], reverse=True)
                try:
                    snips = self._snippets(M, [m['uid'] for m in msgs], hints)
                    for m in msgs:
                        m['snippet'] = snips.get(m['uid'], '')
                except Exception:
                    logger.debug('snippet fetch failed', exc_info=True)
            return {'messages': msgs, 'total': total, 'page': int(page), 'per_page': per_page}
        finally:
            _close(M)

    def _snippet_text(self, raw, ctype, cte):
        """One short readable line from the first bytes of a message body. Best effort."""
        import quopri
        txt = raw.decode('utf-8', 'replace')
        ct = (ctype or '').lower()
        enc = (cte or '').strip().lower()
        m = re.search(r'boundary="?([^";\s]+)"?', ctype or '', re.I)
        if 'multipart' in ct and m:
            b = m.group(1)
            for chunk in txt.split('--' + b):
                head, _, rest = chunk.lstrip('\r\n').partition('\r\n\r\n') if '\r\n\r\n' in chunk else chunk.lstrip('\r\n').partition('\n\n')
                hl = head.lower()
                if 'multipart/' in hl and 'boundary' in hl:
                    inner = self._snippet_text(rest.encode('utf-8', 'replace'), head, '')
                    if inner:
                        return inner
                    continue
                if 'text/plain' in hl or ('text/html' in hl and 'text/plain' not in txt.lower()):
                    enc = re.search(r'content-transfer-encoding:\s*(\S+)', hl)
                    enc = enc.group(1) if enc else ''
                    txt = rest
                    ct = 'text/html' if 'text/html' in hl else 'text/plain'
                    break
            else:
                return ''
        try:
            if enc == 'quoted-printable':
                txt = quopri.decodestring(txt.encode('utf-8', 'replace')).decode('utf-8', 'replace')
            elif enc == 'base64':
                txt = base64.b64decode(re.sub(r'[^A-Za-z0-9+/=]', '', txt)[: len(re.sub(r'[^A-Za-z0-9+/=]', '', txt)) // 4 * 4]).decode('utf-8', 'replace')
        except Exception:
            return ''
        if 'html' in ct or re.search(r'<(html|body|div|p|br|table)\b', txt, re.I):
            txt = re.sub(r'(?is)<(style|script|head)\b.*?</\1>', ' ', txt)
            txt = re.sub(r'(?s)<[^>]*>', ' ', txt)
            import html as _h
            txt = _h.unescape(txt)
        txt = re.sub(r'^>.*$', ' ', txt, flags=re.M)
        txt = re.sub(r'\s+', ' ', txt).strip()
        return txt[:140]

    def _snippets(self, M, uids, hints):
        out = {}
        if not uids:
            return out
        typ, data = M.uid('FETCH', ','.join(str(u) for u in uids), '(UID BODY.PEEK[TEXT]<0.1500>)')
        if typ != 'OK':
            return out
        for item in data:
            if not isinstance(item, tuple):
                continue
            uid = re.search(r'UID (\d+)', item[0].decode('utf-8', 'replace'))
            if not uid:
                continue
            u = int(uid.group(1))
            ct, cte = hints.get(u, ('', ''))
            out[u] = self._snippet_text(item[1], ct, cte)
        return out

    def _fetch_raw(self, M, mailbox, uid, readonly=True):
        typ, _ = M.select(self._q(mailbox), readonly=readonly)
        if typ != 'OK':
            raise MailError('Folder not found.')
        typ, data = M.uid('FETCH', str(int(uid)), '(BODY.PEEK[])')
        raw = None
        for item in data or []:
            if isinstance(item, tuple):
                raw = item[1]
        if raw is None:
            raise MailError('Message not found.')
        return raw

    def read(self, server, address, mailbox, uid):
        M = self.imap(server, address)
        try:
            raw = self._fetch_raw(M, mailbox, uid, readonly=False)
            M.uid('STORE', str(int(uid)), '+FLAGS', '(\\Seen)')
        finally:
            _close(M)
        msg = email.message_from_bytes(raw, policy=email.policy.default)
        html_part = msg.get_body(preferencelist=('html',))
        text_part = msg.get_body(preferencelist=('plain',))
        html = text = ''
        try:
            html = html_part.get_content() if html_part else ''
        except Exception:
            html = ''
        try:
            text = text_part.get_content() if text_part else ''
        except Exception:
            text = ''
        if html:
            for part in msg.walk():
                cid = part.get('Content-ID')
                if cid and part.get_content_maintype() == 'image':
                    c = cid.strip('<>')
                    try:
                        data = base64.b64encode(part.get_payload(decode=True)).decode()
                        html = html.replace('cid:' + c, f'data:{part.get_content_type()};base64,{data}')
                    except Exception:
                        pass
        atts = []
        for i, part in enumerate(msg.iter_attachments()):
            if part.get_content_type() == 'message/rfc822' or part.get_filename() or part.get_content_disposition() == 'attachment':
                payload = part.get_payload(decode=True) or b''
                atts.append({'idx': i, 'name': part.get_filename() or f'attachment-{i + 1}', 'type': part.get_content_type(), 'size': len(payload)})
        def h(n):
            return self._dec(str(msg.get(n) or ''))
        return {
            'from': h('From'), 'to': h('To'), 'cc': h('Cc'), 'subject': h('Subject') or '(no subject)', 'date': h('Date'),
            'message_id': str(msg.get('Message-ID') or ''), 'references': str(msg.get('References') or ''),
            'reply_to': h('Reply-To'), 'text': text, 'html': html, 'attachments': atts, 'uid': int(uid),
        }

    def attachment(self, server, address, mailbox, uid, idx):
        M = self.imap(server, address)
        try:
            raw = self._fetch_raw(M, mailbox, uid)
        finally:
            _close(M)
        msg = email.message_from_bytes(raw, policy=email.policy.default)
        parts = list(msg.iter_attachments())
        if idx < 0 or idx >= len(parts):
            raise MailError('Attachment not found.')
        p = parts[idx]
        return (p.get_filename() or f'attachment-{idx + 1}'), p.get_content_type(), (p.get_payload(decode=True) or b'')

    def flag(self, server, address, mailbox, uids, action, dest=None):
        ids = ','.join(str(int(u)) for u in uids)
        if not ids:
            return
        M = self.imap(server, address)
        try:
            typ, _ = M.select(self._q(mailbox))
            if typ != 'OK':
                raise MailError('Folder not found.')
            if action in ('read', 'unread', 'star', 'unstar'):
                sign, f = {'read': ('+', '\\Seen'), 'unread': ('-', '\\Seen'), 'star': ('+', '\\Flagged'), 'unstar': ('-', '\\Flagged')}[action]
                M.uid('STORE', ids, f'{sign}FLAGS', f'({f})')
            elif action in ('move', 'delete'):
                if action == 'delete':
                    if mailbox.lower() == 'trash':
                        M.uid('STORE', ids, '+FLAGS', '(\\Deleted)')
                        M.expunge()
                        return
                    dest = 'Trash'
                if not dest:
                    raise MailError('Pick a folder.')
                typ, _ = M.uid('COPY', ids, self._q(dest))
                if typ != 'OK':
                    M.create(self._q(dest))
                    typ, _ = M.uid('COPY', ids, self._q(dest))
                    if typ != 'OK':
                        raise MailError('Could not move the message.')
                M.uid('STORE', ids, '+FLAGS', '(\\Deleted)')
                M.expunge()
            else:
                raise MailError('Unknown action.')
        finally:
            _close(M)

    def empty_folder(self, server, address, mailbox):
        if mailbox.lower() not in ('trash', 'junk'):
            raise MailError('Only Trash and Junk can be emptied.')
        M = self.imap(server, address)
        try:
            typ, _ = M.select(self._q(mailbox))
            if typ == 'OK':
                M.store('1:*', '+FLAGS', '(\\Deleted)')
                M.expunge()
        finally:
            _close(M)

    def send(self, server, sender, to, cc, bcc, subject, text, html=None, attachments=None, in_reply_to='', references=''):
        a = norm_address(sender)

        def addrs(v):
            out = []
            for name, addr in email.utils.getaddresses([v or ''] if isinstance(v, str) else v or []):
                addr = addr.strip().lower()
                if not addr:
                    continue
                if not re.match(r'^[^\s@<>,;"]+@[^\s@<>,;"]+\.[a-z]{2,}$', addr):
                    raise MailError(f'"{addr}" is not a valid address.')
                out.append((name, addr))
            return out
        t, c, b = addrs(to), addrs(cc), addrs(bcc)
        if not (t or c or b):
            raise MailError('Add at least one recipient.')
        msg = EmailMessage()
        msg['From'] = a
        if t:
            msg['To'] = ', '.join(email.utils.formataddr(x) for x in t)
        if c:
            msg['Cc'] = ', '.join(email.utils.formataddr(x) for x in c)
        msg['Subject'] = subject or ''
        msg['Date'] = email.utils.formatdate(localtime=False)
        msg['Message-ID'] = email.utils.make_msgid(domain=a.split('@')[1])
        if in_reply_to:
            msg['In-Reply-To'] = in_reply_to
            msg['References'] = (references + ' ' + in_reply_to).strip()
        msg.set_content(text or '')
        if html:
            msg.add_alternative(html, subtype='html')
        for name, ctype, data in attachments or []:
            mt, _, st = (ctype or 'application/octet-stream').partition('/')
            msg.add_attachment(data, maintype=mt or 'application', subtype=st or 'octet-stream', filename=name)
        raw = msg.as_bytes()
        rcpts = [x[1] for x in t + c + b]
        # Submit through the server's own port 25 (tunnelled), so OpenDKIM treats it as local mail and signs it.
        client = ssh_manager.get_client(server)
        chan = client.get_transport().open_channel('direct-tcpip', ('127.0.0.1', 25), ('127.0.0.1', 0), timeout=15)
        chan.settimeout(60)
        smtp = smtplib.SMTP()
        smtp._get_socket = lambda host, port, timeout: chan
        try:
            smtp.connect('127.0.0.1', 25)
            smtp.sendmail(a, rcpts, raw)
        except smtplib.SMTPRecipientsRefused as e:
            raise MailError('; '.join(f'{r}: {v[1].decode(errors="replace")}' for r, v in e.recipients.items()))
        except smtplib.SMTPException as e:
            raise MailError(f'The mail server refused the message: {e}')
        finally:
            try:
                smtp.quit()
            except Exception:
                try:
                    chan.close()
                except Exception:
                    pass
        try:
            M = self.imap(server, a)
            try:
                if M.select('Sent')[0] != 'OK':
                    M.create('Sent')
                M.append('Sent', '\\Seen', None, raw)
            finally:
                _close(M)
        except Exception as e:
            logger.warning(f'could not save sent copy: {e}')
        return {'message_id': msg['Message-ID'], 'recipients': len(rcpts)}


def _close(M):
    try:
        M.logout()
    except Exception:
        try:
            M.shutdown()
        except Exception:
            pass


class _TunnelIMAP(imaplib.IMAP4):
    """imaplib over an already-open paramiko channel."""

    def __init__(self, chan):
        self._chan = chan
        super().__init__('127.0.0.1', 143)

    # Newer Python versions make IMAP4.file a read-only property. This property accepts both reading and
    # assignment, so the class works on every version.
    @property
    def file(self):
        return self.__dict__.get('_sm_file')

    @file.setter
    def file(self, value):
        self.__dict__['_sm_file'] = value

    def _create_socket(self, timeout=None):
        return self._chan

    def open(self, host='', port=143, timeout=None):
        self.host = host
        self.port = port
        self.sock = self._create_socket(timeout)
        self.file = self.sock.makefile('rb')

    def shutdown(self):
        try:
            self.file.close()
        except Exception:
            pass
        try:
            self.sock.close()
        except Exception:
            pass


mail_service = MailService()
