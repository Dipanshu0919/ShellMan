"""SSH key pair helpers: make a key pair for key-only hosts and derive the public key from a private one."""
import io

import paramiko
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ed25519, rsa


def generate(kind='ed25519'):
    """Return (private_key_openssh, public_key_line). No passphrase on purpose: ShellMan stores it encrypted."""
    if kind == 'rsa':
        key = rsa.generate_private_key(public_exponent=65537, key_size=4096)
    else:
        key = ed25519.Ed25519PrivateKey.generate()
    priv = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.OpenSSH,
                             serialization.NoEncryption()).decode()
    pub = key.public_key().public_bytes(serialization.Encoding.OpenSSH,
                                        serialization.PublicFormat.OpenSSH).decode()
    return priv, pub + ' shellman'


def public_from_private(private_key, passphrase=None):
    """Public key line for a private key text. Raises ValueError when it cannot be read."""
    classes = [paramiko.RSAKey, paramiko.Ed25519Key, paramiko.ECDSAKey]
    last = None
    for cls in classes:
        try:
            k = cls.from_private_key(io.StringIO(private_key), password=passphrase or None)
            return f'{k.get_name()} {k.get_base64()} shellman'
        except Exception as e:  # try the next key type
            last = e
    raise ValueError(f'Cannot read this private key: {last}')
