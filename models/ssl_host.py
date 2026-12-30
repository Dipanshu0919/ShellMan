from models import db


class SslHost(db.Model):
    """A domain whose certificate expiry ShellMan keeps an eye on (SSL Manager, SSL alerts)."""
    __tablename__ = 'ssl_hosts'
    id = db.Column(db.Integer, primary_key=True)
    server_id = db.Column(db.Integer, nullable=False, index=True)
    host = db.Column(db.String(253), nullable=False)
    port = db.Column(db.Integer, default=443)
    note = db.Column(db.String(120), default='')
