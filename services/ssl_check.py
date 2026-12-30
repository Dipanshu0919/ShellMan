"""Read a TLS certificate from a host (expiry, issuer, names) and keep a short-lived cache for the alert engine."""
import ipaddress
import socket
import ssl
import time
from datetime import datetime, timezone

_CACHE = {}
_TTL = 1800


def _is_private(host):
    try:
        infos = socket.getaddrinfo(host, None)
    except OSError:
        return False
    for i in infos:
        ip = ipaddress.ip_address(i[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
            return True
    return False


def _parse(der):
    from cryptography import x509
    from cryptography.x509.oid import NameOID
    c = x509.load_der_x509_certificate(der)
    end = getattr(c, 'not_valid_after_utc', None) or c.not_valid_after.replace(tzinfo=timezone.utc)

    def cn(name, oid=NameOID.COMMON_NAME):
        a = name.get_attributes_for_oid(oid)
        return a[0].value if a else ''
    try:
        san = c.extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(x509.DNSName)
    except Exception:       # noqa: BLE001
        san = []
    days = int((end - datetime.now(timezone.utc)).total_seconds() // 86400)
    return {'expires': end.isoformat(), 'days': days, 'subject': cn(c.subject),
            'issuer': cn(c.issuer) or cn(c.issuer, NameOID.ORGANIZATION_NAME), 'names': list(san)[:20]}


def probe(host, port=443, allow_private=False, timeout=6):
    """Connect to host:port and describe the certificate it presents."""
    res = {'host': host, 'port': port, 'ok': False}
    if not allow_private and _is_private(host):
        res['error'] = 'This address is on a private network. Only an administrator can check it.'
        return res
    der = None
    try:
        ctx = ssl.create_default_context()
        with socket.create_connection((host, port), timeout) as s, ctx.wrap_socket(s, server_hostname=host) as ss:
            der = ss.getpeercert(binary_form=True)
            res['trusted'] = True
    except ssl.SSLCertVerificationError as e:
        res['trusted'] = False
        res['verify_error'] = getattr(e, 'verify_message', str(e))
    except (OSError, ssl.SSLError) as e:
        res['error'] = str(e) or e.__class__.__name__
        return res
    if der is None:
        try:
            ctx = ssl.create_default_context()
            ctx.check_hostname = False
            ctx.verify_mode = ssl.CERT_NONE
            with socket.create_connection((host, port), timeout) as s, ctx.wrap_socket(s, server_hostname=host) as ss:
                der = ss.getpeercert(binary_form=True)
        except (OSError, ssl.SSLError) as e:
            res['error'] = str(e) or e.__class__.__name__
            return res
    try:
        res.update(_parse(der))
        res['ok'] = True
    except Exception as e:      # noqa: BLE001
        res['error'] = f'Could not read the certificate: {e}'
    return res


def cached_days(host, port):
    """Days left for host:port, using a 30 minute cache (for the alert engine). None when it cannot be read."""
    key = (host, port)
    hit = _CACHE.get(key)
    if hit and time.time() - hit[0] < _TTL:
        return hit[1]
    r = probe(host, port, allow_private=True)
    days = r.get('days') if r.get('ok') else None
    _CACHE[key] = (time.time(), days)
    return days
