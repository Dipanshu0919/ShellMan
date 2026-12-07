"""Run with python -m unittest discover -s tests -p test_mail_hostname.py."""
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('_hostname_mail_service', ROOT / 'services/mail_service.py')
mail = importlib.util.module_from_spec(spec)
ssh_stub = types.ModuleType('services.ssh_manager')
ssh_stub.ssh_manager = None
with patch.dict(sys.modules, {'services.ssh_manager': ssh_stub}):
    spec.loader.exec_module(mail)


class HostnameTest(unittest.TestCase):
    old = 'mail.example.com'
    new = 'new.example.com'

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.mail = self.root / 'etc/shellman-mail'
        self.postfix = self.root / 'etc/postfix'
        self.sentinels = [self.root / name for name in (
            'var/vmail/example.com/inbox/cur/1', 'etc/dovecot/shellman-users',
            'etc/opendkim/keys/example.com/mail.private', 'etc/shellman-mail/relays',
            'etc/postfix/shellman/vmailbox', 'etc/postfix/shellman/valias',
            'var/spool/postfix/deferred/1')]
        for path in self.sentinels:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('do not change\n')
        for name in ('installed', 'tls/fullchain.pem', 'tls/privkey.pem'):
            path = self.mail / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('fixture\n')
        (self.mail / 'hostname').write_text(self.old + '\n')
        (self.postfix / 'main.cf').write_text('myhostname=' + self.old + '\n')
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        self.shim('getent', """
[ "$1" = ahostsv4 ] || exit 2
if [ "$NO_OLD_DNS" = 1 ] && [ "$2" = mail.example.com ]; then exit 2; fi
if [ "$2" = new.example.com ] && [ "$BAD_DNS" = 1 ]; then
    echo '203.0.113.2 STREAM new.example.com'
else
    echo '203.0.113.1 STREAM mail.example.com'
fi
""")
        self.shim('ip', 'echo "1: eth0 inet 203.0.113.1/24 scope global eth0"')
        self.shim('curl', 'exit 1')
        self.shim('doveadm', 'exit 0')
        self.shim('postconf', """
case "$*" in
    '-h myhostname') cut -d= -f2 "$TEST_POSTFIX/main.cf";;
    '-h config_directory') echo "$TEST_POSTFIX";;
    '-e '*) printf '%s\\n' "$2" > "$TEST_POSTFIX/main.cf";;
    *) exit 1;;
esac
""")
        self.shim('postfix', """
if [ "$1" = reload ]; then
    echo reload >> "$TEST_POSTFIX/events"
    if [ "$BAD_RELOAD" = 1 ] && grep -q 'new.example.com' "$TEST_POSTFIX/main.cf"; then
        exit 1
    fi
fi
""")
        self.shim('openssl', """
case "$1" in
    verify) [ "$BAD_TLS" != 1 ];;
    s_client) [ "$BAD_LIVE_TLS" != 1 ];;
    pkey|x509) echo public-key;;
    *) exit 1;;
esac
""")
        self.service = mail.MailService()
        self.service.run = self.run_script

    def shim(self, name, script):
        path = self.bin / name
        path.write_text('#!/bin/bash\n' + script)
        path.chmod(0o755)

    def run_script(self, server, script, timeout=60):
        env = dict(os.environ, PATH=f'{self.bin}:{os.environ["PATH"]}', TEST_POSTFIX=str(self.postfix),
                   BAD_DNS=getattr(self, 'bad_dns', '0'), NO_OLD_DNS=getattr(self, 'no_old_dns', '0'), BAD_TLS=getattr(self, 'bad_tls', '0'),
                   BAD_RELOAD=getattr(self, 'bad_reload', '0'), BAD_LIVE_TLS=getattr(self, 'bad_live_tls', '0'))
        script = script.replace('/etc/postfix', str(self.postfix)).replace('/etc/shellman-mail', str(self.mail))
        script = script.replace('/etc/letsencrypt', str(self.root / 'etc/letsencrypt'))
        result = subprocess.run(['bash'], input=script, capture_output=True, text=True, env=env)
        return result.returncode, result.stdout, result.stderr

    def assert_mail_untouched(self):
        for path in self.sentinels:
            self.assertEqual(path.read_text(), 'do not change\n', path)
        self.assertFalse(list(self.mail.glob('hostname-backup.*')))

    def assert_host(self, host):
        self.assertEqual((self.mail / 'hostname').read_text(), host + '\n')
        self.assertEqual((self.postfix / 'main.cf').read_text(), 'myhostname=' + host + '\n')

    def test_preview_and_apply(self):
        self.assertEqual(self.service.change_hostname(None, self.old, self.new)['hostname'], self.new)
        self.assert_host(self.old)
        self.assertFalse((self.postfix / 'events').exists())
        self.service.change_hostname(None, self.old, self.new, apply=True)
        self.assert_host(self.new)
        self.assertEqual((self.postfix / 'events').read_text(), 'reload\n')
        self.assert_mail_untouched()

    def test_dns_mismatch(self):
        self.bad_dns = '1'
        with self.assertRaisesRegex(mail.MailError, 'same server IP'):
            self.service.change_hostname(None, self.old, self.new, apply=True)
        self.assert_host(self.old)
        self.assert_mail_untouched()

    def test_missing_certificate_coverage(self):
        self.bad_tls = '1'
        with self.assertRaisesRegex(mail.MailError, 'cover both names'):
            self.service.change_hostname(None, self.old, self.new, apply=True)
        self.assert_host(self.old)
        self.assert_mail_untouched()

    def test_certificate_on_disk_is_not_enough(self):
        self.bad_live_tls = '1'
        with self.assertRaisesRegex(mail.MailError, 'Local IMAPS'):
            self.service.change_hostname(None, self.old, self.new, apply=True)
        self.assert_host(self.old)
        self.assert_mail_untouched()

    def test_reload_failure_restores_old_configuration(self):
        self.bad_reload = '1'
        with self.assertRaisesRegex(mail.MailError, 'previous configuration restored'):
            self.service.change_hostname(None, self.old, self.new, apply=True)
        self.assert_host(self.old)
        self.assertEqual((self.postfix / 'events').read_text(), 'reload\nreload\n')
        self.assert_mail_untouched()

    def test_conflicting_or_invalid_request(self):
        for old, new in [('other.example.com', self.new), (self.old, 'a;rm.example.com'), (self.old, self.old)]:
            with self.subTest(old=old, new=new), self.assertRaises(mail.MailError):
                self.service.change_hostname(None, old, new, apply=True)
        self.assert_host(self.old)
        self.assert_mail_untouched()

    def stage_new_tls(self):
        staged = self.root / 'etc/letsencrypt/live' / f'shellman-mail-{self.new}'
        staged.mkdir(parents=True)
        for name in ('fullchain.pem', 'privkey.pem'):
            (staged / name).write_text('new fixture\n')
        return staged

    def test_force_without_old_dns(self):
        self.no_old_dns = '1'
        with self.assertRaisesRegex(mail.MailError, 'same server IP'):
            self.service.change_hostname(None, self.old, self.new)
        self.assertTrue(self.service.change_hostname(None, self.old, self.new, force=True)['certificate_needed'])
        with self.assertRaisesRegex(mail.MailError, 'Prepare the new'):
            self.service.change_hostname(None, self.old, self.new, force=True, apply=True)
        staged = self.stage_new_tls()
        self.assertFalse(self.service.change_hostname(None, self.old, self.new, force=True)['certificate_needed'])
        self.assert_host(self.old)
        self.assertEqual((self.mail / 'tls/fullchain.pem').read_text(), 'fixture\n')
        self.service.change_hostname(None, self.old, self.new, force=True, apply=True)
        self.assert_host(self.new)
        self.assertEqual((self.mail / 'tls/fullchain.pem').resolve(), staged / 'fullchain.pem')
        self.assert_mail_untouched()

    def test_force_keeps_new_dns_and_tls_checks(self):
        self.stage_new_tls()
        self.bad_dns = '1'
        with self.assertRaisesRegex(mail.MailError, 'could not match'):
            self.service.change_hostname(None, self.old, self.new, force=True, apply=True)
        self.bad_dns = '0'
        self.bad_tls = '1'
        with self.assertRaisesRegex(mail.MailError, 'staged certificate'):
            self.service.change_hostname(None, self.old, self.new, force=True, apply=True)
        self.assert_host(self.old)
        self.assert_mail_untouched()

    def test_force_bad_live_tls_restores_old_hostname_and_certificate(self):
        self.stage_new_tls()
        self.bad_live_tls = '1'
        with self.assertRaisesRegex(mail.MailError, 'previous configuration restored'):
            self.service.change_hostname(None, self.old, self.new, force=True, apply=True)
        self.assert_host(self.old)
        self.assertEqual((self.mail / 'tls/fullchain.pem').read_text(), 'fixture\n')
        self.assertFalse((self.mail / 'tls/fullchain.pem').is_symlink())
        self.assert_mail_untouched()

    def test_force_certificate_prepares_only_the_new_name(self):
        self.no_old_dns = '1'
        self.stage_new_tls()
        self.shim('ss', 'exit 0')
        self.shim('certbot', 'printf "%s\\n" "$@" > "$TEST_POSTFIX/certbot-args"')
        self.service.issue_cert(None, 'standalone', 'test@example.com', self.new, self.old, force=True)
        args = (self.postfix / 'certbot-args').read_text().splitlines()
        self.assertEqual([args[i+1] for i, arg in enumerate(args) if arg == '-d'], [self.new])
        self.assert_host(self.old)
        self.assertFalse((self.postfix / 'events').exists())
        self.assertEqual((self.mail / 'tls/fullchain.pem').read_text(), 'fixture\n')

    def test_certificate_script_parses_for_both_modes(self):
        def check(server, script, timeout=60):
            result = subprocess.run(['bash', '-n'], input=script, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            return 'OK'
        self.service.run_ok = check
        self.service.issue_cert(None, 'standalone', 'test@example.com')
        self.service.issue_cert(None, 'standalone', 'test@example.com', self.new, self.old)
        self.service.issue_cert(None, 'standalone', 'test@example.com', self.new, self.old, force=True)


if __name__ == '__main__':
    unittest.main()
