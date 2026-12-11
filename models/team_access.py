"""Team Access: who may open which app on which server (for a ShellMan shared by several people)."""
import json
from datetime import datetime, timezone
from models import db


class Team(db.Model):
    __tablename__ = 'access_teams'
    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(60), unique=True, nullable=False)
    created_at = db.Column(db.DateTime, default=lambda: datetime.now(timezone.utc))


class TeamMember(db.Model):
    __tablename__ = 'access_team_members'
    id = db.Column(db.Integer, primary_key=True)
    team_id = db.Column(db.Integer, db.ForeignKey('access_teams.id'), nullable=False)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False)


class AccessGrant(db.Model):
    """One rule: this user (or team) may open these apps on this server, optionally until `expires_at`."""
    __tablename__ = 'access_grants'
    id = db.Column(db.Integer, primary_key=True)
    subject_type = db.Column(db.String(10), nullable=False)        # user | team
    subject_id = db.Column(db.Integer, nullable=False)
    server_id = db.Column(db.Integer, db.ForeignKey('servers.id'), nullable=False)
    apps = db.Column(db.Text, nullable=False, default='[]')        # JSON list of app ids, or ["*"] for every app
    expires_at = db.Column(db.DateTime, nullable=True)
    created_by = db.Column(db.String(80), nullable=True)
    created_at = db.Column(db.DateTime, default=lambda: datetime.now(timezone.utc))

    def app_list(self):
        try:
            v = json.loads(self.apps or '[]')
        except ValueError:
            v = []
        return [a for a in v if isinstance(a, str)]

    def to_dict(self):
        return {'id': self.id, 'subject_type': self.subject_type, 'subject_id': self.subject_id, 'server_id': self.server_id,
                'apps': self.app_list(), 'expires_at': self.expires_at.isoformat() + 'Z' if self.expires_at else None}


class AccessRequest(db.Model):
    __tablename__ = 'access_requests'
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False)
    server_id = db.Column(db.Integer, db.ForeignKey('servers.id'), nullable=False)
    app_id = db.Column(db.String(40), nullable=False)
    note = db.Column(db.String(300), default='')
    status = db.Column(db.String(10), default='pending')            # pending | approved | denied
    decided_by = db.Column(db.String(80), nullable=True)
    decided_at = db.Column(db.DateTime, nullable=True)
    decision_note = db.Column(db.String(300), default='')
    created_at = db.Column(db.DateTime, default=lambda: datetime.now(timezone.utc))
