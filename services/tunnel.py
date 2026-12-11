"""Public tunnel for Live Terminal Share (Cloudflare quick tunnel or ngrok).

ShellMan often runs on localhost. A teammate cannot open a localhost link, so the owner can start a tunnel that
gives ShellMan a temporary public https address. While the tunnel is up, requests that arrive through it may reach
ONLY the terminal share pages (see `blocked_for_tunnel`): the login page, the API and the desktop stay private.

The tunnel program (cloudflared or ngrok) must be installed on the machine that runs ShellMan.
Nothing here is stored: the ngrok auth token is passed to the child process by environment and never logged.
"""
import json
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.request
from urllib.parse import urlparse

PROVIDERS = ('cloudflared', 'ngrok')
START_TIMEOUT = 40
IDLE_STOP_SECONDS = 180          # stop by itself when no share link is active for this long
_PUBLIC_PATH = re.compile(r'^/(share/terminal/[A-Za-z0-9_-]+|ws/share/[A-Za-z0-9_-]+|static/.*|favicon\.ico)$')
_CF_URL = re.compile(r'https://[a-z0-9-]+\.trycloudflare\.com')

_lock = threading.RLock()
_state = {'proc': None, 'provider': None, 'url': None, 'host': None, 'target': None, 'error': None,
          'started': None, 'idle_since': None, 'starting': False}

INSTALL_HINT = {
    'cloudflared': 'cloudflared is not installed on the ShellMan machine. Install it from '
                   'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/ '
                   '(no account needed for quick tunnels).',
    'ngrok': 'ngrok is not installed on the ShellMan machine. Install it from https://ngrok.com/download and add a '
             'free auth token (ngrok config add-authtoken ..., or paste it here).',
}


def valid_ngrok_token(token):
    return bool(re.fullmatch(r'[A-Za-z0-9_\-]{10,200}', (token or '').strip()))


def find_binary(name):
    path = shutil.which(name)
    if path:
        return path
    for d in (os.path.expanduser('~/.local/bin'), '/usr/local/bin', '/opt/homebrew/bin', '/snap/bin'):
        p = os.path.join(d, name)
        if os.path.isfile(p) and os.access(p, os.X_OK):
            return p
    return None


def available():
    return {p: bool(find_binary(p)) for p in PROVIDERS}


def status():
    with _lock:
        proc = _state['proc']
        running = bool(proc and proc.poll() is None and _state['url'])
        if proc and proc.poll() is not None and not _state['error'] and _state['url']:
            _state['error'] = 'The tunnel stopped.'
            _clear()
            running = False
        return {'running': running, 'starting': _state['starting'], 'provider': _state['provider'] if running else None,
                'url': _state['url'] if running else None, 'error': _state['error'], 'available': available()}


def _clear():
    _state.update(proc=None, provider=None, url=None, host=None, target=None, started=None, idle_since=None)


def _kill(proc):
    if proc and proc.poll() is None:
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass


def stop():
    with _lock:
        _kill(_state['proc'])
        _clear()
        _state['error'] = None
        _state['starting'] = False


def _read_cloudflared(proc, out):
    for line in proc.stdout:
        m = _CF_URL.search(line)
        if m and not out.get('url'):
            out['url'] = m.group(0)
        if 'failed to' in line.lower() or 'error' in line.lower():
            out['last_err'] = line.strip()[-200:]
    out['eof'] = True


def _ngrok_url(timeout):
    end = time.time() + timeout
    while time.time() < end:
        try:
            with urllib.request.urlopen('http://127.0.0.1:4040/api/tunnels', timeout=2) as r:
                for t in json.loads(r.read().decode()).get('tunnels', []):
                    if str(t.get('public_url', '')).startswith('https://'):
                        return t['public_url']
        except Exception:
            pass
        time.sleep(0.5)
    return None


def start(provider, target, authtoken=''):
    """Start a tunnel to `target` (e.g. http://127.0.0.1:5000). Returns (ok, error)."""
    if provider not in PROVIDERS:
        return False, 'Unknown tunnel provider.'
    binary = find_binary(provider)
    if not binary:
        return False, INSTALL_HINT[provider]
    with _lock:
        if _state['starting']:
            return False, 'A tunnel is already starting.'
        if _state['proc'] and _state['proc'].poll() is None:
            return False, 'A tunnel is already running. Stop it first.'
        _state.update(error=None, starting=True)
    env = dict(os.environ)
    if provider == 'ngrok':
        authtoken = (authtoken or '').strip()
        if authtoken:
            if not valid_ngrok_token(authtoken):
                with _lock:
                    _state['starting'] = False
                return False, 'That does not look like an ngrok auth token.'
            env['NGROK_AUTHTOKEN'] = authtoken
        cmd = [binary, 'http', target, '--log=stdout']
    else:
        cmd = [binary, 'tunnel', '--url', target, '--no-autoupdate']
    try:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                text=True, env=env, bufsize=1)
    except Exception as e:
        with _lock:
            _state['starting'] = False
        return False, f'Could not start {provider}: {e}'
    out = {}
    threading.Thread(target=_read_cloudflared, args=(proc, out), daemon=True).start()
    url = None
    if provider == 'cloudflared':
        end = time.time() + START_TIMEOUT
        while time.time() < end and not out.get('url') and proc.poll() is None:
            time.sleep(0.3)
        url = out.get('url')
    else:
        url = _ngrok_url(START_TIMEOUT)
    if not url or proc.poll() is not None:
        detail = out.get('last_err') or ''
        _kill(proc)
        with _lock:
            _state['starting'] = False
        msg = f'{provider} did not give a public address.'
        if provider == 'ngrok':
            msg += ' ngrok needs a free auth token: paste it here or run: ngrok config add-authtoken <token>.'
        return False, (msg + (' ' + detail if detail else '')).strip()
    with _lock:
        _state.update(proc=proc, provider=provider, url=url, host=urlparse(url).netloc.lower(), target=target,
                      error=None, started=time.time(), idle_since=None, starting=False)
    threading.Thread(target=_watchdog, args=(proc,), daemon=True).start()
    return True, ''


def _watchdog(proc):
    """Close the tunnel when it died, or when nobody shares anything for a while: do not leave a door open."""
    from services import terminal_share
    while True:
        time.sleep(10)
        with _lock:
            if _state['proc'] is not proc:
                return
            if proc.poll() is not None:
                _state['error'] = 'The tunnel stopped.'
                _clear()
                return
            if terminal_share.active_count() > 0:
                _state['idle_since'] = None
            elif _state['idle_since'] is None:
                _state['idle_since'] = time.time()
            elif time.time() - _state['idle_since'] > IDLE_STOP_SECONDS:
                _kill(proc)
                _clear()
                _state['error'] = 'The tunnel closed itself: no share link was active.'
                return


def blocked_for_tunnel(host, path, headers):
    """True when the request came in through the tunnel and is not a terminal share page or its assets."""
    with _lock:
        if not _state['proc'] or not _state['host']:
            return False
        via_host = (host or '').lower() == _state['host']
    via_header = _state['provider'] == 'cloudflared' and bool(headers.get('Cf-Ray') or headers.get('Cf-Connecting-Ip'))
    if not (via_host or via_header):
        return False
    return not _PUBLIC_PATH.match(path or '')


def public_url():
    with _lock:
        return _state['url'] if _state['proc'] else None


import atexit
atexit.register(stop)
