"""SQLite-backed File Manager preferences scoped to an account and server."""
from functools import lru_cache

from models import db


@lru_cache(maxsize=1)
def init():
    db.isolated('''CREATE TABLE IF NOT EXISTS file_manager_state (
        user_id INTEGER NOT NULL, server_id INTEGER NOT NULL, last_directory TEXT,
        PRIMARY KEY (user_id, server_id)
    )''')
    db.isolated('''CREATE TABLE IF NOT EXISTS file_manager_favorites (
        user_id INTEGER NOT NULL, server_id INTEGER NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL,
        PRIMARY KEY (user_id, server_id, path)
    )''')
    for table, key in (('users', 'user_id'), ('servers', 'server_id')):
        db.isolated(f'''CREATE TRIGGER IF NOT EXISTS delete_file_preferences_on_{table}_removal
            AFTER DELETE ON {table} BEGIN
                DELETE FROM file_manager_state WHERE {key}=OLD.id;
                DELETE FROM file_manager_favorites WHERE {key}=OLD.id;
            END''')


def get(user_id, server_id):
    init()
    scope = (user_id, server_id)
    state = db.execute('SELECT last_directory FROM file_manager_state WHERE user_id=? AND server_id=?', scope).fetchone()
    favorites = db.rows('''SELECT path, name FROM file_manager_favorites
        WHERE user_id=? AND server_id=? ORDER BY rowid''', scope)
    return {'last_directory': state['last_directory'] if state else None,
            'favorites': [dict(row) for row in favorites]}


def _write_last(user_id, server_id, path, *, only_if_missing=False):
    sql = '''INSERT INTO file_manager_state (user_id, server_id, last_directory) VALUES (?, ?, ?)
             ON CONFLICT (user_id, server_id) DO UPDATE SET last_directory=excluded.last_directory'''
    if only_if_missing:
        sql += ' WHERE file_manager_state.last_directory IS NULL'
    db.execute(sql, (user_id, server_id, path))


def set_last(user_id, server_id, path, *, only_if_missing=False):
    init()
    _write_last(user_id, server_id, path, only_if_missing=only_if_missing)
    db.session.commit()


def _insert_favorite(user_id, server_id, path, name):
    return db.execute('''INSERT INTO file_manager_favorites (user_id, server_id, path, name)
        VALUES (?, ?, ?, ?) ON CONFLICT (user_id, server_id, path) DO NOTHING''',
        (user_id, server_id, path, name)).rowcount


def add_favorite(user_id, server_id, path, name):
    init()
    added = _insert_favorite(user_id, server_id, path, name)
    db.session.commit()
    return bool(added)


def remove_favorite(user_id, server_id, path):
    init()
    db.execute('DELETE FROM file_manager_favorites WHERE user_id=? AND server_id=? AND path=?',
               (user_id, server_id, path))
    db.session.commit()


def import_browser_preferences(user_id, server_id, last_directory, favorites):
    init()
    db.execute('BEGIN IMMEDIATE')
    try:
        if last_directory:
            _write_last(user_id, server_id, last_directory, only_if_missing=True)
        for path, name in favorites:
            _insert_favorite(user_id, server_id, path, name)
        db.execute('COMMIT')
    except Exception:
        db.execute('ROLLBACK')
        raise
