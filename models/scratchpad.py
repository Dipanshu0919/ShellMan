from models import db


class ScratchNote(db.Model):
    """A saved terminal command with a note. Private, shared with chosen accounts/teams, or with everyone."""
    __tablename__ = 'scratch_notes'
    id = db.Column(db.Integer, primary_key=True)
    owner_id = db.Column(db.Integer, nullable=False, index=True)
    title = db.Column(db.String(120), nullable=False)
    command = db.Column(db.Text, nullable=False)
    note = db.Column(db.Text, default='')
    share = db.Column(db.String(10), default='private')     # private | custom | all
    created_at = db.Column(db.DateTime)
    updated_at = db.Column(db.DateTime)


class ScratchShare(db.Model):
    __tablename__ = 'scratch_shares'
    id = db.Column(db.Integer, primary_key=True)
    note_id = db.Column(db.Integer, nullable=False, index=True)
    subject_type = db.Column(db.String(10), nullable=False)      # user | team
    subject_id = db.Column(db.Integer, nullable=False)
