from datetime import datetime, timezone
from models import db


class SyncSetup(db.Model):
    """File Sync (Rsync) setup remembered per user and server: the automatic "last used" one or a named one."""
    __tablename__ = 'sync_setups'
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, nullable=False, index=True)
    server_id = db.Column(db.Integer, nullable=False, index=True)
    name = db.Column(db.String(80), nullable=False)          # '' = last used
    data = db.Column(db.Text, nullable=False)                # JSON of the form fields
    updated_at = db.Column(db.DateTime, default=lambda: datetime.now(timezone.utc))
