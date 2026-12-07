"""Bounded archive work that outlives the initiating browser request."""
from collections import deque
from concurrent.futures import ThreadPoolExecutor
import logging
import threading
import uuid

from flask import current_app

from models.server import Server
from services.progress_tracker import ProgressTracker
from services.sftp import SFTPService

_lock = threading.Lock()
_pending = deque()
_active_servers = set()
_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix='archive')
_limit = 32


def enqueue(server_id, kind, label, destination, args, kwargs):
    with _lock:
        if len(_pending) >= _limit:
            return None
        task_id = uuid.uuid4().hex
        ProgressTracker.create_task(task_id, label, server_id=server_id, status='queued',
                                    kind=kind, destination=destination, background=True, cancellable=True)
        _pending.append((current_app._get_current_object(), server_id, task_id, kind, args, kwargs))
        _dispatch()
        return task_id


def _dispatch():
    while len(_active_servers) < 2:
        job = next((job for job in _pending if job[1] not in _active_servers), None)
        if job is None:
            return
        _pending.remove(job)
        _active_servers.add(job[1])
        _pool.submit(_run, *job)


def cancel_queued(server_id, task_id):
    with _lock:
        job = next((job for job in _pending if job[1:3] == (server_id, task_id)), None)
        if job is None:
            return False
        _pending.remove(job)
        ProgressTracker.cancel_done(task_id)
        return True


def _run(app, server_id, task_id, kind, args, kwargs):
    try:
        with app.app_context():
            try:
                if not ProgressTracker.start(task_id):
                    ProgressTracker.cancel_done(task_id)
                    return
                server = Server.query.get(server_id)
                if server is None:
                    ProgressTracker.complete(task_id, error='Server was removed.')
                    return
                execute = SFTPService.archive_multiple if kind == 'compress' else SFTPService.extract_archive
                ok, message = execute(server, *args, **kwargs, task_id=task_id)
                if message == 'Cancelled':
                    ProgressTracker.cancel_done(task_id)
                else:
                    ProgressTracker.complete(task_id, error=None if ok else (message or 'Archive operation failed.'))
            except Exception:
                logging.getLogger(__name__).exception('Archive job failed')
                ProgressTracker.complete(task_id, error='Archive job stopped unexpectedly. Check the ShellMan server log.')
    finally:
        with _lock:
            _active_servers.remove(server_id)
            _dispatch()
