import json
from datetime import datetime, timezone
from models import db


class ProjectWorkspace(db.Model):
    """A saved working set: which server, which folder, which logs, one click to open them all."""
    __tablename__ = 'project_workspaces'

    id = db.Column(db.Integer, primary_key=True)
    created_by = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=True)
    name = db.Column(db.String(60), nullable=False)
    server_id = db.Column(db.Integer, db.ForeignKey('servers.id'), nullable=False)
    env = db.Column(db.String(20), default='custom')          # production | staging | development | custom
    color = db.Column(db.String(7), default='#38bdf8')        # #rrggbb
    root_path = db.Column(db.String(512), nullable=False)     # opened in the File Manager
    terminal_path = db.Column(db.String(512), default='')     # terminal starts here (defaults to root_path)
    log_files = db.Column(db.Text, default='')                # one absolute path per line, tailed live
    items = db.Column(db.Text, nullable=True)                 # JSON list of windows: {type: files|code|terminal|logs, path}
    created_at = db.Column(db.DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at = db.Column(db.DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    def item_list(self):
        try:
            data = json.loads(self.items) if self.items else None
        except ValueError:
            data = None
        if isinstance(data, list) and data:
            return data
        # saved before windows became a list: File Manager, a terminal, and one logs window per file
        out = [{'type': 'files', 'path': self.root_path}, {'type': 'terminal', 'path': self.terminal_path or self.root_path}]
        out += [{'type': 'logs', 'path': l.strip()} for l in (self.log_files or '').split('\n') if l.strip()]
        return out

    def to_dict(self):
        return {
            'items': self.item_list(),
            'id': self.id,
            'name': self.name,
            'server_id': self.server_id,
            'env': self.env or 'custom',
            'color': self.color or '#38bdf8',
            'root_path': self.root_path,
            'terminal_path': self.terminal_path or self.root_path,
            'log_files': [l for l in (self.log_files or '').split('\n') if l.strip()],
        }
