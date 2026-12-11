from models import db


class Runbook(db.Model):
    """A button the administrator defines: a named command that runs on one server."""
    __tablename__ = 'runbooks'
    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(80), nullable=False)
    description = db.Column(db.Text, default='')
    server_id = db.Column(db.Integer, nullable=False, index=True)
    command = db.Column(db.Text, nullable=False)
    confirm = db.Column(db.Boolean, default=True)           # ask "Run it?" before running
    timeout = db.Column(db.Integer, default=60)             # seconds
    enabled = db.Column(db.Boolean, default=True)
    created_by = db.Column(db.String(80))
    created_at = db.Column(db.DateTime)
    updated_at = db.Column(db.DateTime)


class RunbookGrant(db.Model):
    """Who may press the button: one account or one team."""
    __tablename__ = 'runbook_grants'
    id = db.Column(db.Integer, primary_key=True)
    runbook_id = db.Column(db.Integer, nullable=False, index=True)
    subject_type = db.Column(db.String(10), nullable=False)      # user | team
    subject_id = db.Column(db.Integer, nullable=False)


class RunbookRun(db.Model):
    __tablename__ = 'runbook_runs'
    id = db.Column(db.Integer, primary_key=True)
    runbook_id = db.Column(db.Integer, index=True)
    runbook_name = db.Column(db.String(80))
    server_id = db.Column(db.Integer)
    server_name = db.Column(db.String(120))
    user_id = db.Column(db.Integer)
    username = db.Column(db.String(80))
    started_at = db.Column(db.DateTime, index=True)
    duration_ms = db.Column(db.Integer, default=0)
    exit_code = db.Column(db.Integer)
    ok = db.Column(db.Boolean, default=False)
    output = db.Column(db.Text, default='')
