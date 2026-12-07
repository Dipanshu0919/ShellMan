"""Encrypted, per-server versions of configuration files edited through ShellMan."""
import difflib
import hashlib
import re
import shlex
from functools import lru_cache

from models import db
from models.server import get_fernet
from services.apache_service import ApacheService
from services.command import LinuxCommandService
from services.nginx_service import NginxService
from services.ssh_manager import ssh_manager


@lru_cache(maxsize=1)
def init():
    db.isolated("""CREATE TABLE IF NOT EXISTS config_versions (
        id INTEGER PRIMARY KEY, server_id INTEGER NOT NULL, kind TEXT NOT NULL,
        name TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP, content BLOB NOT NULL)""")

    db.isolated("""CREATE TRIGGER IF NOT EXISTS delete_config_versions_on_server_removal
        AFTER DELETE ON servers BEGIN DELETE FROM config_versions WHERE server_id=OLD.id; END""")


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def remember(sid, kind, name, content):
    init()
    db.isolated('INSERT INTO config_versions(server_id,kind,name,content) VALUES (?,?,?,?)',
                (sid, kind, name, get_fernet().encrypt(content.encode())))
    db.isolated('''DELETE FROM config_versions WHERE server_id=? AND kind=? AND name=? AND id NOT IN
        (SELECT id FROM config_versions WHERE server_id=? AND kind=? AND name=? ORDER BY id DESC LIMIT 20)''',
                (sid, kind, name) * 2)


def list_versions(sid):
    init()
    return [dict(row) for row in db.isolated('SELECT id,kind,name,created FROM config_versions '
            'WHERE server_id=? ORDER BY id DESC LIMIT 200', (sid,)).fetchall()]


def read(server, kind, name):
    if not isinstance(name, str) or not name:
        return False, 'Enter a configuration filename.'
    if kind == 'nginx':
        return NginxService.get_config_content(server, name)
    if kind == 'apache':
        return ApacheService.get_config(server, name)
    if kind != 'systemd' or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,120}\.service', name):
        return False, 'Choose a local .service file, Nginx config or Apache config.'
    path = shlex.quote('/etc/systemd/system/' + name)
    rc, out, err = ssh_manager.execute_read(server, f'test ! -L {path} && test -f {path} && cat -- {path}')
    return (True, out) if rc == 0 else (False, err or 'Local unit unavailable.')


def proposal(server, data):
    init()
    if 'version' in data:
        row = db.isolated('SELECT * FROM config_versions WHERE server_id=? AND id=?',
                          (server.id, data['version'])).fetchone()
        if not row:
            raise ValueError('Revision unavailable on this server.')
        return row['kind'], row['name'], get_fernet().decrypt(row['content']).decode()
    return data['kind'], data['name'], data['content']


def change(server, kind, name, content, expected=None, preview=False):
    if not isinstance(content, str) or len(content.encode()) > 500000:
        return False, 'Configuration exceeds the editor limit.'
    with ssh_manager._get_server_lock(server.id):
        ok, old = read(server, kind, name)
        if not ok:
            return False, old
        if preview:
            lines = difflib.unified_diff(old.splitlines(True), content.splitlines(True),
                                         fromfile='Live configuration', tofile='Proposed configuration')
            diff = ''.join(line if line.endswith('\n') else line + '\n\\ No newline at end of file\n'
                           for line in lines)
            return True, {'diff': diff, 'expected': digest(old)}
        if expected is not None and expected != digest(old):
            return False, 'The live file changed. Review a new diff before applying.'
        if old == content:
            return True, 'Already up to date.'
        remember(server.id, kind, name, old)
        if kind == 'systemd':
            return LinuxCommandService.create_service(server, name, content, replace=True)
        if kind == 'apache':
            return ApacheService.save_config(server, name, content)
        return NginxService.save_config_content(server, name, content)
