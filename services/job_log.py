"""Store finished jobs once; frequent byte updates stay in memory."""
import json
from functools import lru_cache

from models import db


@lru_cache(maxsize=1)
def init():
    db.isolated('CREATE TABLE IF NOT EXISTS job_log (id INTEGER PRIMARY KEY, server_id INTEGER, task_id TEXT, '
                'data TEXT, UNIQUE(server_id,task_id))')

    db.isolated("""CREATE TRIGGER IF NOT EXISTS delete_job_log_on_server_removal
        AFTER DELETE ON servers BEGIN DELETE FROM job_log WHERE server_id=OLD.id; END""")


def finish(task):
    if task.get('server_id') is None:
        return
    init()
    sid = task['server_id']
    db.isolated('INSERT OR REPLACE INTO job_log(server_id,task_id,data) VALUES (?,?,?)',
                (sid, task['task_id'], json.dumps(task)))
    db.isolated('DELETE FROM job_log WHERE server_id=? AND id NOT IN '
                '(SELECT id FROM job_log WHERE server_id=? ORDER BY id DESC LIMIT 200)', (sid, sid))


def recent(sid):
    init()
    return [json.loads(row['data']) for row in db.isolated(
        'SELECT data FROM job_log WHERE server_id=? ORDER BY id DESC LIMIT 200', (sid,)).fetchall()]

def remove(sid, task_id=None):
    init()
    if task_id is None:
        return db.isolated('DELETE FROM job_log WHERE server_id=?', (sid,)).rowcount
    return db.isolated('DELETE FROM job_log WHERE server_id=? AND task_id=?', (sid, task_id)).rowcount
