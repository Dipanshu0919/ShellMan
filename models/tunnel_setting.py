from datetime import datetime, timezone
from models import db
from models.server import encrypt_value, decrypt_value


class TunnelSetting(db.Model):
    """Saved tunnel settings (the ngrok auth token), stored encrypted like server passwords.
    The token itself is never sent back to the browser, only its last four characters."""
    __tablename__ = 'tunnel_settings'

    id = db.Column(db.Integer, primary_key=True)
    ngrok_token_enc = db.Column(db.Text, nullable=True)
    updated_at = db.Column(db.DateTime, default=lambda: datetime.now(timezone.utc))

    @classmethod
    def row(cls):
        r = cls.query.first()
        if r is None:
            r = cls()
            db.session.add(r)
            db.session.commit()
        return r

    @classmethod
    def get_ngrok_token(cls) -> str:
        r = cls.query.first()
        return decrypt_value(r.ngrok_token_enc) if r and r.ngrok_token_enc else ''

    @classmethod
    def set_ngrok_token(cls, token: str):
        r = cls.row()
        r.ngrok_token_enc = encrypt_value(token) if token else None
        r.updated_at = datetime.now(timezone.utc)
        db.session.commit()

    @classmethod
    def ngrok_hint(cls) -> str:
        t = cls.get_ngrok_token()
        return ('…' + t[-4:]) if len(t) >= 8 else ''
