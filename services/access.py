"""Team Access rules.

Administrators can open everything. A member (role "member") can open an app on a server only when a rule says so:
a rule belongs to the member or to one of their teams, names one server and lists the apps allowed there.
Everything is checked here, on the server, before any route runs (see roles.py): the locks on the desktop are only
the friendly face of these rules.
"""
import re
from datetime import datetime, timezone

from flask import g

from models import db
from models.team_access import AccessGrant, Team, TeamMember

# apps that can be granted per server (ids are the desktop app ids in static/js/desktop/dock.js)
GRANTABLE = ['overview', 'terminal', 'files', 'code', 'media', 'docker', 'database', 'mail', 'firewall', 'ssh_diag', 'processes',
             'services', 'logs', 'hardware', 'network', 'nginx', 'apache', 'sync', 'cron', 'git', 'ports', 'privateapp',
             'packages', 'security', 'diskusage', 'logsearch']
# apps only an administrator can use: they act on the whole installation, not on one server
ADMIN_ONLY = ['domains', 'fleet', 'teamaccess', 'sshusers']
# apps every member can open (they only touch their own account, or only what the rules already allow)
ALWAYS_OPEN = ['settings', 'projects', 'jobs', 'runbooks', 'scratchpad']

# /api/servers/<id>/<first segment>/...  ->  apps whose grant opens it
_PREFIX = {
    'files': {'files', 'code'}, 'workspace': {'code'}, 'docker': {'docker'}, 'database': {'database'}, 'mail': {'mail'},
    'firewall': {'firewall'}, 'ssh': {'ssh_diag'}, 'processes': {'processes'}, 'services': {'services'}, 'logs': {'logs'},
    'network': {'network'}, 'ports': {'ports'}, 'tunnels': {'privateapp'}, 'packages': {'packages'},
    'security': {'security'}, 'diskusage': {'diskusage'}, 'logsearch': {'logsearch'}, 'nginx': {'nginx'}, 'apache': {'apache'}, 'sync': {'sync'}, 'cron': {'cron'}, 'git': {'git'},
}
_FILES_READ = {'list', 'read', 'view', 'stat', 'download', 'search'}      # what the Media Player may do with files
# any rule on the server lets the dashboard widgets read these
_BASE_GET = {'metrics', 'system/info', 'usage', 'history', 'time-limit', 'codespace'}
_OVERVIEW_GET = {'processes/list', 'services/list', 'network/info'}

_SERVER_PATH = re.compile(r'^/api/servers/(\d+)/(.+)$')
_TERMINAL_WS = re.compile(r'^/ws/terminal/(\d+)$')


def _now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def grants_for(user):
    """{server_id: set(app ids)} from the user's own rules and their teams' rules, expired ones left out."""
    cache = getattr(g, '_access_cache', None)
    if cache is not None and cache[0] == user.id:
        return cache[1]
    team_ids = [m.team_id for m in TeamMember.query.filter_by(user_id=user.id).all()]
    rows = AccessGrant.query.filter_by(subject_type='user', subject_id=user.id).all()
    for tid in team_ids:
        rows += AccessGrant.query.filter_by(subject_type='team', subject_id=tid).all()
    out = {}
    now = _now()
    for r in rows:
        if r.expires_at and r.expires_at <= now:
            continue
        apps = r.app_list()
        s = out.setdefault(r.server_id, set())
        s.update(GRANTABLE if '*' in apps else [a for a in apps if a in GRANTABLE])
    try:
        g._access_cache = (user.id, out)
    except RuntimeError:
        pass
    return out


def is_member(user):
    return bool(user) and (user.role or 'admin') == 'member'


def allowed_apps(user, server_id):
    if not is_member(user):
        return set(GRANTABLE) | set(ALWAYS_OPEN) | set(ADMIN_ONLY)
    return grants_for(user).get(server_id, set()) | set(ALWAYS_OPEN)


def can(user, server_id, app_id):
    if not is_member(user):
        return True
    return app_id in allowed_apps(user, server_id)


def visible_server_ids(user):
    """None means every server (administrators and viewers)."""
    if not is_member(user):
        return None
    return {sid for sid, apps in grants_for(user).items() if apps}


def server_path_allowed(user, method, server_id, rest):
    """Decide /api/servers/<id>/<rest> for a member."""
    apps = grants_for(user).get(server_id)
    if not apps:
        return False
    rest = rest.strip('/')
    first = rest.split('/')[0]
    get = method in ('GET', 'HEAD', 'OPTIONS')
    if get and (rest in _BASE_GET or first in ('codespace',)):
        return True
    if get and rest in _OVERVIEW_GET and 'overview' in apps:
        return True
    if first == 'files':
        sub = rest.split('/')[1] if '/' in rest else ''
        if apps & {'files', 'code'}:
            return True
        return 'media' in apps and sub in _FILES_READ
    if first == 'mail' and rest.startswith('mail/relay'):
        return False                       # sending mail through another server: administrators only
    need = _PREFIX.get(first)
    return bool(need and apps & need)


def member_path_allowed(user, method, path):
    m = _SERVER_PATH.match(path)
    if m:
        return server_path_allowed(user, method, int(m.group(1)), m.group(2))
    w = _TERMINAL_WS.match(path)
    if w:
        return can(user, int(w.group(1)), 'terminal')
    return None                           # not a server path: roles.py applies the general rules


def has_any_grant(user):
    return bool(visible_server_ids(user))


def access_info(user, server_id):
    """What the desktop needs to draw locks."""
    from models.team_access import AccessRequest
    if not is_member(user):
        return None
    pending = [r.app_id for r in AccessRequest.query.filter_by(user_id=user.id, server_id=server_id, status='pending').all()] if server_id else []
    return {'allowed': sorted(allowed_apps(user, server_id)) if server_id else sorted(ALWAYS_OPEN),
            'admin_only': ADMIN_ONLY, 'pending': pending, 'role': 'member'}


def clear_for_server(server_id):
    from models.team_access import AccessRequest
    AccessGrant.query.filter_by(server_id=server_id).delete()
    AccessRequest.query.filter_by(server_id=server_id).delete()


def clear_for_user(user_id):
    from models.team_access import AccessRequest
    AccessGrant.query.filter_by(subject_type='user', subject_id=user_id).delete()
    TeamMember.query.filter_by(user_id=user_id).delete()
    AccessRequest.query.filter_by(user_id=user_id).delete()
