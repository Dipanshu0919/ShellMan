import time
import threading
import uuid

class ProgressTracker:
    """
    Thread-safe global tracker for active transfer operations.
    Stores real byte counts, labels, and statuses in memory.
    """
    _tasks = {}
    _lock = threading.Lock()
    _cancel_flags = {}
    ACTIVE = ("queued", "running", "cancelling")

    @classmethod
    def create_task(cls, task_id: str, label: str, total_bytes: int = 0, server_id=None, status="running", **details):
        with cls._lock:
            now = time.time()
            for stale in [key for key, task in cls._tasks.items()
                          if now - task.get('finished', now) > 600]:
                cls._tasks.pop(stale, None)
            cls._tasks[task_id] = {
                **details,
                'server_id': server_id,
                'task_id': task_id,
                'label': label,
                'transferred': 0,
                'total': total_bytes,
                'status': 'cancelled' if task_id in cls._cancel_flags and not details.get('cancellable') else status,
                'error': None,
                'start_time': time.time()
            }

    @classmethod
    def start(cls, task_id):
        with cls._lock:
            task = cls._tasks[task_id]
            if task['status'] != 'queued':
                return False
            task.update(status='running', started=time.time())
            return True

    @classmethod
    def cancel_job(cls, server_id, task_id):
        with cls._lock:
            task = cls._tasks.get(task_id)
            if (not task or task['server_id'] != server_id or not task.get('cancellable')
                    or task['status'] not in cls.ACTIVE):
                return False
            cls._cancel_flags[task_id] = time.time()
            task['status'] = 'cancelling'
            return True

    @classmethod
    def update(cls, task_id: str, transferred: int, total: int = None):
        with cls._lock:
            if task_id in cls._tasks:
                cls._tasks[task_id]['transferred'] = transferred
                if total is not None:
                    cls._tasks[task_id]['total'] = total

    @classmethod
    def complete(cls, task_id: str, error: str = None):
        with cls._lock:
            if task_id in cls._tasks and cls._tasks[task_id]['status'] in cls.ACTIVE:
                cls._cancel_flags.pop(task_id, None)
                cls._tasks[task_id]['status'] = 'error' if error else 'done'
                cls._tasks[task_id]['finished'] = time.time()
                if error:
                    cls._tasks[task_id]['error'] = error
                snapshot = cls._tasks[task_id].copy()
            else:
                return
        cls._record(snapshot)

    @staticmethod
    def _record(task):
        if task.get('server_id') is not None:
            try:
                from services.job_log import finish
                finish(task)
            except Exception:
                import logging
                logging.getLogger(__name__).exception('Could not persist job history')

    @classmethod
    def live(cls, server_id):
        with cls._lock:
            return [task.copy() for task in cls._tasks.values()
                    if task.get('server_id') == server_id and task['status'] in cls.ACTIVE]

    @classmethod
    def get(cls, task_id: str):
        with cls._lock:
            task = cls._tasks.get(task_id)
            return task.copy() if task else None

    @classmethod
    def cleanup(cls, task_id: str):
        with cls._lock:
            cls._tasks.pop(task_id, None)

    @classmethod
    def generate_id(cls) -> str:
        return 'task_' + str(uuid.uuid4())[:8]

    @classmethod
    def request_cancel(cls, task_id: str):
        """Flag a task/request as cancelled. Workers poll is_cancelled() and stop."""
        now = time.time()
        with cls._lock:
            # drop stale flags so the dict cannot grow forever
            for k in [k for k, t in cls._cancel_flags.items() if now - t > 600]:
                cls._cancel_flags.pop(k, None)
            task = cls._tasks.get(task_id)
            if task and task.get('background'):
                return
            cls._cancel_flags[task_id] = now
            if task and task.get('cancellable') and task['status'] in cls.ACTIVE:
                task['status'] = 'cancelling'
                return
            if task and task['status'] in cls.ACTIVE:
                cls._tasks[task_id]['status'] = 'cancelled'
                cls._tasks[task_id]['finished'] = time.time()
                snapshot = cls._tasks[task_id].copy()
            else:
                return
        cls._record(snapshot)

    @classmethod
    def is_cancelled(cls, task_id) -> bool:
        if not task_id:
            return False
        with cls._lock:
            return task_id in cls._cancel_flags

    @classmethod
    def clear_cancel(cls, task_id):
        with cls._lock:
            cls._cancel_flags.pop(task_id, None)

    @classmethod
    def cancel_done(cls, task_id: str):
        with cls._lock:
            if task_id in cls._tasks and cls._tasks[task_id]['status'] in cls.ACTIVE:
                cls._cancel_flags.pop(task_id, None)
                cls._tasks[task_id]['status'] = 'cancelled'
                cls._tasks[task_id]['finished'] = time.time()
                snapshot = cls._tasks[task_id].copy()
            else:
                return
        cls._record(snapshot)
