from models import db


class TerminalLog(db.Model):
    """One recorded terminal session: who opened it, on which server, when. Its commands are TerminalLogEntry rows."""
    __tablename__ = 'terminal_logs'

    id = db.Column(db.Integer, primary_key=True)
    session_id = db.Column(db.String(40), index=True)
    user_id = db.Column(db.Integer, nullable=True)
    username = db.Column(db.String(80), index=True)
    server_id = db.Column(db.Integer, nullable=True)
    server_name = db.Column(db.String(120))
    ip = db.Column(db.String(64))
    started_at = db.Column(db.DateTime, index=True)
    last_at = db.Column(db.DateTime)
    ended_at = db.Column(db.DateTime, nullable=True)
    commands = db.Column(db.Integer, default=0)
    out_bytes = db.Column(db.Integer, default=0)
    with_output = db.Column(db.Boolean, default=False)       # was the screen output recorded for this session
    truncated = db.Column(db.Boolean, default=False)         # a size limit stopped the recording early


class TerminalLogEntry(db.Model):
    """One line the person submitted with Enter, what the screen showed for it, and what it printed."""
    __tablename__ = 'terminal_log_entries'

    id = db.Column(db.Integer, primary_key=True)
    log_id = db.Column(db.Integer, index=True)
    seq = db.Column(db.Integer, default=0)
    ts = db.Column(db.DateTime)
    command = db.Column(db.Text)
    echo = db.Column(db.Text)                                 # the prompt line as the screen showed it (has the full text after Tab / history)
    output = db.Column(db.Text)
    fullscreen = db.Column(db.Boolean, default=False)         # a full-screen program (vim, top...) ran: its screen is not stored
    cut = db.Column(db.Boolean, default=False)                # output longer than the per-command limit
