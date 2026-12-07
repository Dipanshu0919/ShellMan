import os
import stat
import io
import shutil
import tempfile
import threading
import time
import shlex
import json
import re
import uuid
from typing import List, Dict, Any, Tuple

import logging
import paramiko

from services.ssh_manager import SSHReadBusy, ssh_manager
from services.progress_tracker import ProgressTracker


logger = logging.getLogger('shellman.sftp')


def format_bytes(size: int) -> str:
    for unit in ['B', 'KB', 'MB', 'GB', 'TB']:
        if abs(size) < 1024.0:
            return f"{size:3.1f} {unit}"
        size /= 1024.0
    return f"{size:.1f} PB"

class SFTPService:
    """
    Paramiko SFTP operations wrapper with real byte-counting progress tracking.
    """

    _HOME_CACHE: Dict[Any, Tuple[float, str]] = {}

    @staticmethod
    def _home_of(server) -> str:
        """Real home directory of the SSH user (shared hosts use paths like /home/sites/30a/5/abc,
        not /home/<user>). Looked up once per server and cached."""
        if not server:
            return '/'
        guess = '/root' if server.username == 'root' else f'/home/{server.username}'
        key = (getattr(server, 'id', None), getattr(server, 'host', None), getattr(server, 'port', None), server.username)
        hit = SFTPService._HOME_CACHE.get(key)
        if hit and time.time() < hit[0]:
            return hit[1]
        home, ttl = guess, 60
        try:
            code, out, _ = ssh_manager.execute(server, 'cd ~ 2>/dev/null && pwd', timeout=5, use_lock=False, strict_timeout=True)
            line = (out or '').strip().splitlines()[-1].strip() if (out or '').strip() else ''
            if code == 0 and line.startswith('/') and '\x00' not in line:
                home, ttl = os.path.normpath(line), 3600
        except Exception:
            pass
        SFTPService._HOME_CACHE[key] = (time.time() + ttl, home)
        return home

    @staticmethod
    def _passthrough_listing(server, path: str):
        """Shared hosts often let you walk through a parent folder (execute only) but not list it.
        When the folder leads to the user's home, show just the next folder on the way."""
        try:
            home = SFTPService._home_of(server)
            base = path.rstrip('/')
            if not home.startswith(base + '/'):
                return None
            nxt = home[len(base) + 1:].split('/')[0]
            if not nxt:
                return None
            item_path = (base + '/' + nxt) if base else '/' + nxt
            who = getattr(server, 'username', 'user')
            return True, {
                'current_path': path,
                'parent_path': os.path.dirname(path) if path != '/' else None,
                'items': [{
                    'name': nxt, 'path': item_path, 'is_dir': True, 'is_link': False,
                    'size': None, 'size_formatted': '-', 'permissions': 'd--x--x--x',
                    'mtime': '', 'owner': who, 'group': who,
                }],
                'note': 'This folder cannot be listed. Only the folder on the way to your home is shown.',
            }
        except Exception:
            return None

    @staticmethod
    def _normalize_path(path: str, server=None) -> str:
        if not path or not path.strip() or path in ('~', '~/'):
            if server:
                return SFTPService._home_of(server)
            return '/'
        path = path.strip()
        if path.startswith('~/'):
            home = SFTPService._home_of(server) if server else '/home/user'
            path = home.rstrip('/') + path[1:]
        elif path == '~':
            return SFTPService._home_of(server) if server else '/home/user'

        # Eliminate consecutive slashes (e.g. //home -> /home) which POSIX normpath preserves
        import re
        path = re.sub(r'/+', '/', path)
        path = os.path.normpath(path)
        if not path.startswith("/"):
            path = "/" + path
        return path

    @classmethod
    def _get_remote_size(cls, server, paths: List[str]) -> int:
        """Returns total size in bytes of given paths using du -sb -c."""
        if not paths:
            return 0
        quoted = " ".join(shlex.quote(p) for p in paths)
        cmd = f"du -sb -c -- {quoted} 2>/dev/null | tail -n 1 | cut -f 1"
        code, stdout, _ = ssh_manager.execute(server, cmd, timeout=15)
        if code == 0 and stdout.strip().isdigit():
            return int(stdout.strip())
        return 0

    @classmethod
    def _list_dir_via_ssh(cls, server, path: str) -> Tuple[bool, Any]:
        """
        Robust fallback directory listing via SSH shell command when SFTP fails
        (e.g., permission boundaries, broken SFTP channel, symlinks, or special paths).
        """
        py_script = (
            "import os, stat, time, json, sys\n"
            "p = sys.argv[1]\n"
            "try:\n"
            "    entries = list(os.scandir(p))\n"
            "except Exception as e:\n"
            "    sys.exit(2)\n"
            "items = []\n"
            "for e in entries:\n"
            "    try:\n"
            "        st = e.stat(follow_symlinks=False)\n"
            "        is_dir = e.is_dir(follow_symlinks=True)\n"
            "        is_link = e.is_symlink()\n"
            "        mode_str = stat.filemode(st.st_mode)\n"
            "        mtime_str = time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(st.st_mtime))\n"
            "        items.append({\n"
            "            'name': e.name,\n"
            "            'path': os.path.normpath(os.path.join(p, e.name)),\n"
            "            'is_dir': is_dir,\n"
            "            'is_link': is_link,\n"
            "            'size': st.st_size if not is_dir else None,\n"
            "            'size_formatted': '-' if is_dir else str(st.st_size),\n"
            "            'permissions': mode_str,\n"
            "            'mtime': mtime_str,\n"
            "            'owner': str(st.st_uid),\n"
            "            'group': str(st.st_gid)\n"
            "        })\n"
            "    except Exception:\n"
            "        pass\n"
            "items.sort(key=lambda x: (not x['is_dir'], x['name'].lower()))\n"
            "parent = os.path.dirname(p) if p != '/' else None\n"
            "print(json.dumps({'current_path': p, 'parent_path': parent, 'items': items}))\n"
        )
        quoted_path = shlex.quote(path)
        cmd = f"python3 -c {shlex.quote(py_script)} {quoted_path}"
        code, stdout, _ = ssh_manager.execute(server, cmd, timeout=8, use_lock=False, strict_timeout=True)
        if code == 0 and stdout.strip():
            try:
                data = json.loads(stdout.strip())
                for item in data.get('items', []):
                    if item.get('size') is not None:
                        item['size_formatted'] = format_bytes(item['size'])
                return True, data
            except Exception:
                pass

        # If python3 fails (or python3 is not available), fallback to standard POSIX ls
        ls_cmd = f"ls -la --time-style=+%Y-%m-%d\\ %H:%M:%S -- {quoted_path} 2>/dev/null || sudo -n ls -la --time-style=+%Y-%m-%d\\ %H:%M:%S -- {quoted_path} 2>/dev/null"
        code, stdout, _ = ssh_manager.execute(server, ls_cmd, timeout=8, use_lock=False, strict_timeout=True)
        if code == 0 and stdout.strip():
            items = []
            for line in stdout.strip().splitlines():
                parts = line.split()
                if len(parts) >= 8 and parts[0] != 'total':
                    perms = parts[0]
                    owner = parts[2]
                    group = parts[3]
                    size_str = parts[4]
                    date_str = f"{parts[5]} {parts[6]}"
                    name = " ".join(parts[7:])
                    if name in ('.', '..'):
                        continue
                    is_dir = perms.startswith('d')
                    is_link = perms.startswith('l')
                    clean_name = name.split(' -> ')[0] if is_link else name
                    item_path = os.path.normpath(os.path.join(path, clean_name))
                    try:
                        sz = int(size_str)
                    except ValueError:
                        sz = 0
                    items.append({
                        'name': clean_name,
                        'path': item_path,
                        'is_dir': is_dir,
                        'is_link': is_link,
                        'size': sz if not is_dir else None,
                        'size_formatted': format_bytes(sz) if not is_dir else '-',
                        'permissions': perms,
                        'mtime': date_str,
                        'owner': owner,
                        'group': group,
                    })
            items.sort(key=lambda x: (not x['is_dir'], x['name'].lower()))
            parent_path = os.path.dirname(path) if path != '/' else None
            return True, {
                'current_path': path,
                'parent_path': parent_path,
                'items': items
            }

        walk = cls._passthrough_listing(server, path)
        if walk:
            return walk
        return False, f"Cannot open directory {path}: Permission denied or directory not found"

    @classmethod
    def list_dir(cls, server, path: str = "/") -> Tuple[bool, Any]:
        path = cls._normalize_path(path, server)
        server_user = getattr(server, 'username', 'user') if server else 'user'
        try:
            with ssh_manager.browse_sftp(server) as sftp:
                entries = sftp.listdir_attr(path)

                items = []
                for attr in entries:
                    is_dir = stat.S_ISDIR(attr.st_mode)
                    is_link = stat.S_ISLNK(attr.st_mode)
                    mode_str = stat.filemode(attr.st_mode)
                    item_path = os.path.normpath(os.path.join(path, attr.filename))

                    # If symlink, resolve whether it targets a directory
                    if is_link:
                        try:
                            target_st = sftp.stat(item_path)
                            if stat.S_ISDIR(target_st.st_mode):
                                is_dir = True
                        except Exception:
                            pass

                    mtime_str = time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(attr.st_mtime))
                    owner_name = 'root' if attr.st_uid == 0 else server_user
                    group_name = 'root' if attr.st_gid == 0 else server_user

                    items.append({
                        'name': attr.filename,
                        'path': item_path,
                        'is_dir': is_dir,
                        'is_link': is_link,
                        'size': attr.st_size if not is_dir else None,
                        'size_formatted': format_bytes(attr.st_size) if not is_dir else '-',
                        'permissions': mode_str,
                        'mtime': mtime_str,
                        'owner': owner_name,
                        'group': group_name,
                    })

                items.sort(key=lambda x: (not x['is_dir'], x['name'].lower()))
                parent_path = os.path.dirname(path) if path != '/' else None
                return True, {
                    'current_path': path,
                    'parent_path': parent_path,
                    'items': items
                }
        except SSHReadBusy as e:
            return False, e
        except Exception as e:
            logger.warning(f"SFTP listing failed for {path}: {e}, falling back to SSH shell")
            try:
                with ssh_manager.file_read_slot(server):
                    return cls._list_dir_via_ssh(server, path)
            except SSHReadBusy as busy:
                return False, busy

    @classmethod
    def stat_item(cls, server, path: str) -> Tuple[bool, Any]:
        path = cls._normalize_path(path, server)
        server_user = getattr(server, 'username', 'user') if server else 'user'
        try:
            with ssh_manager.browse_sftp(server) as sftp:
                attr = sftp.stat(path)
                is_dir = stat.S_ISDIR(attr.st_mode)
                is_link = stat.S_ISLNK(attr.st_mode)
                mode_str = stat.filemode(attr.st_mode)
                name = os.path.basename(path) or '/'
                mtime_str = time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(attr.st_mtime))
                owner_name = 'root' if attr.st_uid == 0 else server_user
                group_name = 'root' if attr.st_gid == 0 else server_user

                items_count = None
                if is_dir:
                    try:
                        items_count = len(sftp.listdir(path))
                    except Exception:
                        items_count = None

                return True, {
                    'name': name,
                    'path': path,
                    'is_dir': is_dir,
                    'is_link': is_link,
                    'size': attr.st_size if not is_dir else None,
                    'size_formatted': format_bytes(attr.st_size) if not is_dir else '-',
                    'permissions': mode_str,
                    'mtime': mtime_str,
                    'owner': owner_name,
                    'group': group_name,
                    'items_count': items_count
                }
        except Exception as e:
            return False, f"Cannot stat {path}: {str(e)}"

    @classmethod
    def read_file(cls, server, file_path: str, max_bytes: int = 64 * 1024 * 1024) -> Tuple[bool, Any]:
        file_path = cls._normalize_path(file_path, server)
        try:
            with ssh_manager.sftp_context(server) as sftp:
                attr = sftp.stat(file_path)
                if stat.S_ISDIR(attr.st_mode):
                    return False, "Target is a directory, not a file"
                if attr.st_size > max_bytes:
                    return False, f"File size ({format_bytes(attr.st_size)}) exceeds editable limit ({format_bytes(max_bytes)})"

                with sftp.open(file_path, 'rb') as f:
                    if attr.st_size > 1024 * 1024:
                        f.prefetch(attr.st_size)
                    content_bytes = f.read()

                try:
                    content_str = content_bytes.decode('utf-8')
                except UnicodeDecodeError:
                    content_str = content_bytes.decode('latin1', errors='replace')

                return True, {
                    'path': file_path,
                    'name': os.path.basename(file_path),
                    'size': attr.st_size,
                    'content': content_str,
                    'permissions': stat.filemode(attr.st_mode)
                }
        except Exception as e:
            return False, f"Read error: {str(e)}"

    @classmethod
    def write_file(cls, server, file_path: str, content: str) -> Tuple[bool, str]:
        file_path = cls._normalize_path(file_path, server)
        try:
            with ssh_manager.sftp_context(server) as sftp:
                content_bytes = content.encode('utf-8')
                with sftp.open(file_path, 'wb') as f:
                    f.write(content_bytes)
                return True, f"File saved successfully ({len(content_bytes)} bytes)"
        except Exception as e:
            return False, f"Write error: {str(e)}"

    @classmethod
    def create_file(cls, server, file_path: str) -> Tuple[bool, str]:
        file_path = cls._normalize_path(file_path, server)
        try:
            with ssh_manager.sftp_context(server) as sftp:
                with sftp.open(file_path, 'wx') as f:
                    f.write(b"")
                return True, "File created"
        except Exception as e:
            return False, f"Failed to create file: {str(e)}"

    @classmethod
    def create_dir(cls, server, dir_path: str) -> Tuple[bool, str]:
        dir_path = cls._normalize_path(dir_path, server)
        try:
            with ssh_manager.sftp_context(server) as sftp:
                sftp.mkdir(dir_path)
                return True, "Directory created"
        except Exception as e:
            return False, f"Failed to create directory: {str(e)}"

    @classmethod
    def rename(cls, server, old_path: str, new_path: str) -> Tuple[bool, str]:
        old_path = cls._normalize_path(old_path, server)
        new_path = cls._normalize_path(new_path, server)
        try:
            with ssh_manager.sftp_context(server) as sftp:
                sftp.rename(old_path, new_path)
                return True, "Renamed successfully"
        except Exception:
            code, out, err = ssh_manager.execute(server, f"mv -- {shlex.quote(old_path)} {shlex.quote(new_path)}")
            if code == 0:
                return True, "Renamed successfully"
            return False, err or out or "Rename failed"

    @classmethod
    def delete(cls, server, path: str, is_dir: bool = False) -> Tuple[bool, str]:
        path = cls._normalize_path(path, server)
        if path == "/":
            return False, "Refusing to delete root directory"
        try:
            if is_dir:
                code, out, err = ssh_manager.execute(server, f"rm -rf -- {shlex.quote(path)}")
                if code == 0:
                    return True, "Directory deleted"
                return False, err or out
            else:
                with ssh_manager.sftp_context(server) as sftp:
                    sftp.remove(path)
                    return True, "File deleted"
        except Exception as e:
            return False, f"Delete failed: {str(e)}"

    @classmethod
    def delete_multiple(cls, server, paths: List[str]) -> Tuple[bool, str]:
        if not paths:
            return False, "No items selected to delete"
        clean_paths = []
        for p in paths:
            norm = cls._normalize_path(p, server)
            if norm in ('/', '/root', '/home', '/bin', '/usr', '/etc', '/lib', '/boot', '/var'):
                return False, f"Refusing to delete protected system directory: {norm}"
            clean_paths.append(norm)

        quoted = " ".join(shlex.quote(p) for p in clean_paths)
        code, out, err = ssh_manager.execute(server, f"rm -rf -- {quoted}")
        if code == 0:
            return True, f"Successfully deleted {len(clean_paths)} item(s)"
        return False, err or out or "Batch deletion failed"

    @classmethod
    def _run_task_cmd(cls, server, cmd: str, timeout: int, task_id: str = None):
        """Run a command that can be cancelled through its progress task id."""
        if not task_id:
            return ssh_manager.execute(server, cmd, timeout=timeout)
        return ssh_manager.execute(
            server, ssh_manager.mark_command(cmd, task_id), timeout=timeout,
            cancel_check=lambda: ProgressTracker.is_cancelled(task_id),
            on_cancel=lambda client: client.exec_command(ssh_manager.kill_script(task_id)))

    @classmethod
    def move_multiple(cls, server, paths: List[str], dest_dir: str, task_id: str = None) -> Tuple[bool, str]:
        if not paths:
            return False, "No items selected to move"
        dest_dir = cls._normalize_path(dest_dir, server)
        clean_paths = [cls._normalize_path(p, server) for p in paths]

        total_size = cls._get_remote_size(server, clean_paths)
        if task_id:
            ProgressTracker.create_task(task_id, f"Moving {len(paths)} items", total_size, server_id=server.id, cancellable=True)

        quoted_dest = shlex.quote(dest_dir)
        quoted_sources = " ".join(shlex.quote(p) for p in clean_paths)

        cmd = f"mv -t {quoted_dest} -- {quoted_sources} 2>&1"
        code, out, err = cls._run_task_cmd(server, cmd, 6 * 3600, task_id)
        if code == -2 and task_id:
            ProgressTracker.cancel_done(task_id)
            return False, "Cancelled"

        if task_id:
            if code == 0:
                ProgressTracker.update(task_id, total_size, total_size)
                ProgressTracker.complete(task_id)
            else:
                ProgressTracker.complete(task_id, error=err or out or "Move failed")

        if code == 0:
            return True, f"Successfully moved {len(clean_paths)} item(s) to {dest_dir}"
        return False, err or out or f"Failed to move items into destination {dest_dir}"

    @classmethod
    def copy_multiple(cls, server, paths: List[str], dest_dir: str, task_id: str = None) -> Tuple[bool, str]:
        if not paths:
            return False, "No items selected to copy"
        dest_dir = cls._normalize_path(dest_dir, server)
        clean_paths = [cls._normalize_path(p, server) for p in paths]

        total_size = cls._get_remote_size(server, clean_paths)
        if task_id:
            ProgressTracker.create_task(task_id, f"Copying {len(paths)} items", total_size, server_id=server.id, cancellable=True)

        quoted_dest = shlex.quote(dest_dir)
        quoted_sources = " ".join(shlex.quote(p) for p in clean_paths)

        cmd = (
            f"if command -v rsync >/dev/null 2>&1; then "
            f"rsync -a --info=progress2 -- {quoted_sources} {quoted_dest} 2>&1; "
            f"else cp -r --target-directory={quoted_dest} -- {quoted_sources} 2>&1; fi"
        )
        code, out, err = cls._run_task_cmd(server, cmd, 6 * 3600, task_id)
        if code == -2 and task_id:
            ProgressTracker.cancel_done(task_id)
            return False, "Cancelled"

        if task_id:
            if code == 0:
                ProgressTracker.update(task_id, total_size, total_size)
                ProgressTracker.complete(task_id)
            else:
                ProgressTracker.complete(task_id, error=err or out or "Copy failed")

        if code == 0:
            return True, f"Successfully copied {len(clean_paths)} item(s) to {dest_dir}"
        return False, err or out or f"Failed to copy items into destination {dest_dir}"

    @classmethod
    def chmod_multiple(cls, server, paths: List[str], mode: str, recursive: bool = False) -> Tuple[bool, str]:
        if not paths:
            return False, "No items selected"
        mode = mode.strip()
        if not mode.isalnum() or len(mode) not in (3, 4):
            return False, "Invalid permission mode (e.g. 644, 755)"
        clean_paths = [cls._normalize_path(p, server) for p in paths]
        rec_flag = "-R " if recursive else ""
        quoted_sources = " ".join(shlex.quote(p) for p in clean_paths)
        cmd = f"chmod {rec_flag}{shlex.quote(mode)} -- {quoted_sources}"
        code, out, err = ssh_manager.execute(server, cmd)
        if code == 0:
            return True, f"Permissions set to {mode} for {len(clean_paths)} item(s)"
        return False, err or out or "Failed to change permissions"

    # ── Archive exclusion helpers ─────────────────────────────────────────
    @staticmethod
    def _clean_excludes(patterns) -> List[str]:
        out = []
        for p in (patterns or []):
            if not isinstance(p, str):
                continue
            p = p.strip().replace('\\', '/')
            if not p or '\n' in p or '\0' in p or len(p) > 300 or p.startswith('..') or '/../' in p:
                continue
            p = p.lstrip('/')
            if p not in out:
                out.append(p)
        return out[:500]

    @staticmethod
    def _is_excluded(rel_path: str, excludes: List[str]) -> bool:
        """Same matching the zip/tar commands use: a pattern with no '/' matches any path
        component; a pattern with '/' matches a path prefix. '*' crosses '/' like tar and zip."""
        import fnmatch
        parts = [x for x in rel_path.strip('/').split('/') if x]
        for ex in excludes:
            ex = ex.rstrip('/')
            if not ex:
                continue
            anchored = '/' in ex
            for j in range(1, len(parts) + 1):
                if anchored:
                    if fnmatch.fnmatchcase('/'.join(parts[:j]), ex):
                        return True
                else:
                    for i in range(j):
                        if fnmatch.fnmatchcase('/'.join(parts[i:j]), ex):
                            return True
        return False

    @staticmethod
    def _parse_gitignore(text: str, rel_dir: str) -> Tuple[List[str], int]:
        """Convert .gitignore text to exclude patterns relative to the archive root."""
        out: List[str] = []
        skipped = 0
        for raw in text.splitlines():
            line = raw.rstrip()
            if not line.strip() or line.lstrip().startswith('#'):
                continue
            if line.startswith('!'):
                skipped += 1
                continue
            line = line.strip()
            anchored = line.startswith('/') or ('/' in line.rstrip('/'))
            line = line.strip('/')
            if line.startswith('**/'):
                line = line[3:]
                anchored = '/' in line
            if not line:
                continue
            prefix = f"{rel_dir}/" if rel_dir and rel_dir != '.' else ''
            out.append(f"{prefix}{line}")
            if not anchored:
                out.append(f"{prefix}*/{line}")
        return out, skipped

    @classmethod
    def _gitignore_excludes(cls, server, clean_paths: List[str], max_files: int = 40, cancel_id: str = None, diag: Dict[str, Any] = None) -> Tuple[List[str], int, List[str]]:
        """Find .gitignore files inside the selected folders with ONE bounded `find` (heavy dirs
        pruned, depth-limited, timed out) and read them in the same command. No per-directory
        SFTP round trips and no per-server lock, so it is fast and never blocks other requests.
        Returns (patterns, skipped_negation_rules, gitignore_files_used)."""
        excludes: List[str] = []
        skipped = 0
        used: List[str] = []
        base_dir = os.path.dirname(clean_paths[0])
        quoted = " ".join(shlex.quote(p) for p in clean_paths)
        diag = diag if diag is not None else {}

        def run(cmd, timeout):
            try:
                code, out, err = ssh_manager.execute(server, cmd, timeout=timeout, use_lock=False)
            except Exception as e:
                diag['error'] = str(e)
                return None
            if code == -2:
                return None
            if code not in (0, 1, 124) and not out:
                diag['error'] = (err or '').strip()[:200] or f"exit {code}"
            return out

        # Step 1: list candidate .gitignore files. The top-level one is checked directly (cheap and
        # certain); the rest come from one bounded `find` with heavy folders pruned.
        list_cmd = (
            "T=''; command -v timeout >/dev/null 2>&1 && T='timeout 20'; "
            f"for d in {quoted}; do "
            "if [ -d \"$d\" ]; then "
            "[ -f \"$d/.gitignore\" ] && printf '%s\\n' \"$d/.gitignore\"; "
            "$T find \"$d\" -maxdepth 5 \\( -name node_modules -o -name .git -o -name .venv -o -name venv "
            "-o -name __pycache__ \\) -prune -o -name .gitignore -type f -print 2>/dev/null; "
            "fi; done"
        )
        out = run(list_cmd, 40)
        if out is None or ProgressTracker.is_cancelled(cancel_id):
            return [], 0, []
        files: List[str] = []
        for line in out.split('\n'):
            line = line.strip()
            if line.endswith('/.gitignore') and line not in files:
                files.append(line)
        files = files[:max_files]
        if not files:
            return [], 0, []

        # Step 2: read them all in one command.
        qfiles = " ".join(shlex.quote(f) for f in files)
        read_cmd = (
            f"for f in {qfiles}; do printf '@@SMFILE@@%s\\n' \"$f\"; "
            "head -c 524288 -- \"$f\" 2>/dev/null; printf '\\n'; done"
        )
        out = run(read_cmd, 30)
        if out is None or ProgressTracker.is_cancelled(cancel_id):
            return [], 0, []
        for chunk in out.split('@@SMFILE@@')[1:]:
            path, _, text = chunk.partition('\n')
            path = path.strip()
            rel_dir = os.path.relpath(os.path.dirname(path), base_dir).replace('\\', '/')
            used.append(os.path.join(rel_dir, '.gitignore'))
            ex, sk = cls._parse_gitignore(text, rel_dir)
            excludes += ex
            skipped += sk
        return cls._clean_excludes(excludes), skipped, used

    @classmethod
    def archive_options(cls, server, paths: List[str], cancel_id: str = None) -> Tuple[bool, Any]:
        """Fast listing for the Compress dialog: first-level children of every selected folder
        (one `find`, no lock, capped) and which folders have a top-level .gitignore.
        The recursive .gitignore search is separate and opt-in (archive_gitignore)."""
        if not paths:
            return False, "No items selected"
        clean_paths = [cls._normalize_path(p, server) for p in paths]
        base_dir = os.path.dirname(clean_paths[0])
        quoted = " ".join(shlex.quote(p) for p in clean_paths)
        script = (
            f"for p in {quoted}; do "
            "if [ -d \"$p\" ]; then printf 'D\\t%s\\n' \"$p\"; "
            "find \"$p\" -mindepth 1 -maxdepth 1 -printf '%y\\t%s\\t%f\\n' 2>/dev/null | head -n 400; "
            "elif [ -e \"$p\" ]; then printf 'F\\t%s\\n' \"$p\"; fi; done"
        )
        code, out, err = ssh_manager.execute(server, script, timeout=20, use_lock=False)
        if code == -2 or ProgressTracker.is_cancelled(cancel_id):
            ProgressTracker.clear_cancel(cancel_id)
            return False, "Cancelled"
        if code != 0 and not out:
            return False, f"Cannot read selection: {err.strip() or code}"
        groups: List[Dict[str, Any]] = []
        cur = None
        for line in out.split('\n'):
            if not line:
                continue
            parts = line.split('\t')
            if parts[0] in ('D', 'F') and len(parts) == 2:
                cur = {'name': os.path.basename(parts[1].rstrip('/')), 'path': parts[1], 'is_dir': parts[0] == 'D',
                       'children': [], 'truncated': False, 'has_gitignore': False}
                groups.append(cur)
            elif cur is not None and len(parts) >= 3:
                kind, size, name = parts[0], parts[1], '\t'.join(parts[2:])
                is_dir = kind == 'd'
                cur['children'].append({
                    'name': name, 'rel': f"{cur['name']}/{name}", 'is_dir': is_dir,
                    'size': 0 if is_dir else (int(size) if size.isdigit() else 0), 'gitignored': False,
                })
                if name == '.gitignore' and not is_dir:
                    cur['has_gitignore'] = True
        for g in groups:
            g['children'].sort(key=lambda c: (not c['is_dir'], c['name'].lower()))
            if len(g['children']) >= 400:
                g['truncated'] = True
        return True, {'groups': groups, 'base_dir': base_dir,
                      'has_gitignore': any(g['has_gitignore'] for g in groups)}

    @classmethod
    def archive_gitignore(cls, server, paths: List[str], rels: List[str] = None, cancel_id: str = None) -> Tuple[bool, Any]:
        """Opt-in .gitignore lookup. Returns the files used, rule count and which of `rels`
        (children shown in the dialog) the rules would skip."""
        if not paths:
            return False, "No items selected"
        clean_paths = [cls._normalize_path(p, server) for p in paths]
        diag: Dict[str, Any] = {}
        git_ex, skipped, used = cls._gitignore_excludes(server, clean_paths, cancel_id=cancel_id, diag=diag)
        if ProgressTracker.is_cancelled(cancel_id):
            ProgressTracker.clear_cancel(cancel_id)
            return False, "Cancelled"
        if diag.get('error') and not used:
            return False, f"Could not search for .gitignore: {diag['error']}"
        flagged = [r for r in (rels or [])[:5000] if cls._is_excluded(r, git_ex)]
        return True, {'gitignore_files': used, 'gitignore_rules': len(git_ex),
                      'skipped_negations': skipped, 'flagged': flagged}

    @staticmethod
    def _run_archive(server, command, task_id, label):
        background = task_id and (ProgressTracker.get(task_id) or {}).get('background')
        if task_id and not background:
            ProgressTracker.create_task(task_id, label, server_id=server.id, cancellable=True)
        buffers = {True: b'', False: b''}
        tar_total = re.compile(rb'Total bytes written: (\d+).*')

        def progress(chunk, stderr):
            lines = (buffers[stderr] + chunk).split(b'\n')
            buffers[stderr] = lines.pop()[-4096:]
            for line in lines:
                tar = re.fullmatch(rb'tar: SHELLMAN_TAR:(\d+)', line.strip())
                if tar:
                    ProgressTracker.update(task_id, int(tar[1]) * 10240)
                    continue
                written = tar_total.fullmatch(line.strip())
                if written:
                    actual = int(written[1])
                    ProgressTracker.update(task_id, actual, actual)
                    continue
                custom = re.fullmatch(rb'SHELLMAN_ARCHIVE:(\d+):(\d+)', line.strip())
                if custom:
                    ProgressTracker.update(task_id, int(custom[1]), int(custom[2]))
                    continue
                parts = re.match(rb'^\[ *([0-9.]+)([KMGT]?) */ *([0-9.]+)([KMGT]?) *\]', line)
                if parts:
                    def size(value, unit):
                        return int(float(value) * (1024 ** b' KMGT'.index(unit or b' ')))
                    done = size(parts[1], parts[2])
                    ProgressTracker.update(task_id, done, done + size(parts[3], parts[4]))

        def cancel(client):
            stdin, stdout, stderr = client.exec_command(ssh_manager.kill_script(marker), timeout=5)
            try:
                deadline = time.monotonic() + 5
                while not stdout.channel.exit_status_ready() and time.monotonic() < deadline:
                    time.sleep(0.05)
            finally:
                stdout.channel.close()
                stdin.close()
                stdout.close()
                stderr.close()

        marker = uuid.uuid4().hex
        try:
            with ssh_manager.archive_slot(server):
                code, out, err = ssh_manager.execute(
                    server, ssh_manager.mark_command(
                        'if command -v ionice >/dev/null && ionice -c3 true 2>/dev/null; then '
                        'ionice -c3 nice -n 10 sh -c ' + shlex.quote(command) +
                        '; else nice -n 10 sh -c ' + shlex.quote(command) + '; fi; result=$?; exit "$result"', marker),
                    timeout=6 * 3600,
                    use_lock=False, strict_timeout=True,
                    cancel_check=(lambda: ProgressTracker.is_cancelled(task_id)) if task_id else None,
                    on_cancel=cancel, on_output=progress if task_id else None)
        except SSHReadBusy as exc:
            code, out, err = -1, '', str(exc)
        if task_id and code == -2:
            ProgressTracker.cancel_done(task_id)
            ProgressTracker.clear_cancel(task_id)
            return False, 'Cancelled'
        error_lines = [line for line in (err or out).splitlines()
                       if not line.startswith(('tar: SHELLMAN_TAR:', 'SHELLMAN_ARCHIVE:', 'Total bytes written:'))]
        error = None if code == 0 else '\n'.join(error_lines[-20:]) or 'Archive operation failed.'
        if task_id and not background:
            ProgressTracker.complete(task_id, error=error)
        return code == 0, error

    @classmethod
    def archive_multiple(cls, server, paths: List[str], dest_dir: str, archive_name: str, task_id: str = None,
                         exclude: List[str] = None, use_gitignore: bool = False) -> Tuple[bool, str]:
        if not paths:
            return False, "No items selected to archive"
        dest_dir = cls._normalize_path(dest_dir, server)
        clean_paths = [cls._normalize_path(p, server) for p in paths]
        if not archive_name or not archive_name.strip():
            archive_name = f"archive_{int(time.time())}.tar.gz"
        archive_name = archive_name.strip()
        if not archive_name.endswith(('.zip', '.tar.gz', '.tgz', '.tar')):
            archive_name += '.tar.gz'
        archive_path = os.path.normpath(os.path.join(dest_dir, archive_name))
        temp_dir = os.path.join(os.path.dirname(archive_path), '.shellman-archive-' + uuid.uuid4().hex)
        temp_archive = os.path.join(temp_dir, archive_name.rsplit('/', 1)[-1])

        base_dir = os.path.dirname(clean_paths[0])
        sources = " ".join(shlex.quote(os.path.basename(p)) for p in clean_paths)

        # Exclusions: user checkboxes / patterns + optional .gitignore rules.
        excludes = cls._clean_excludes(exclude)
        git_note = ""
        if use_gitignore:
            git_ex, git_skipped, git_used = cls._gitignore_excludes(server, clean_paths, cancel_id=task_id)
            for g in git_ex:
                if g not in excludes:
                    excludes.append(g)
            if git_used:
                git_note = f" (.gitignore: {len(git_ex)} rules from {len(git_used)} file(s)" + (f", {git_skipped} '!' rules ignored)" if git_skipped else ")")
        # The archive itself must never end up inside itself.
        arc_rel = os.path.relpath(archive_path, base_dir)
        if not arc_rel.startswith('..'):
            excludes.append(arc_rel)
        temp_rel = os.path.relpath(temp_dir, base_dir)
        if not temp_rel.startswith('../'):
            excludes.append(temp_rel)

        tar_excl = " ".join(f"--exclude={shlex.quote(e)}" for e in excludes)
        zip_pats = []
        for e in excludes:
            e = e.rstrip('/')
            zip_pats += [e, e + '/*']
            if '/' not in e:
                zip_pats += ['*/' + e, '*/' + e + '/*']
        zip_excl = ("-x " + " ".join(shlex.quote(x) for x in zip_pats)) if zip_pats else ""
        py_excl = json.dumps(excludes)

        if archive_name.endswith('.zip'):
            # Count original bytes so the bar works for both small files and one large file.
            qa = shlex.quote(temp_archive)
            py_zip = (
                "import sys, os, zipfile, fnmatch, json\n"
                f"EX = json.loads({py_excl!r})\n"
                "def skip(rel):\n"
                "    parts = [x for x in rel.split('/') if x]\n"
                "    for ex in EX:\n"
                "        ex = ex.rstrip('/')\n"
                "        for j in range(1, len(parts) + 1):\n"
                "            if '/' in ex:\n"
                "                if fnmatch.fnmatchcase('/'.join(parts[:j]), ex): return True\n"
                "            else:\n"
                "                for i in range(j):\n"
                "                    if fnmatch.fnmatchcase('/'.join(parts[i:j]), ex): return True\n"
                "    return False\n"
                "import time, stat\n"
                "def entries():\n"
                "    for src in sys.argv[2:]:\n"
                "        if skip(src): continue\n"
                "        yield src\n"
                "        if os.path.isdir(src) and not os.path.islink(src):\n"
                "            for r, ds, fs in os.walk(src):\n"
                "                ds[:] = [d for d in ds if not skip(os.path.join(r, d))]\n"
                "                for n in ds + fs:\n"
                "                    path = os.path.join(r, n)\n"
                "                    if not skip(path): yield path\n"
                "items = []\n"
                "for path in entries():\n"
                "    info = zipfile.ZipInfo.from_file(path, strict_timestamps=False)\n"
                "    if info.is_dir() or stat.S_ISREG(info.external_attr >> 16): items.append((path, info))\n"
                "total = sum(info.file_size for _, info in items)\n"
                "done = 0\n"
                "last = 0\n"
                "print(f'SHELLMAN_ARCHIVE:0:{total}', flush=True)\n"
                "with zipfile.ZipFile(sys.argv[1], 'w', allowZip64=True) as z:\n"
                "    for path, info in items:\n"
                "        if info.is_dir():\n"
                "            z.writestr(info, b'')\n"
                "            continue\n"
                "        info.compress_type = zipfile.ZIP_DEFLATED\n"
                "        info._compresslevel = 1\n"
                "        with open(path, 'rb') as source, z.open(info, 'w', force_zip64=info.file_size > 2**31-1) as target:\n"
                "            while True:\n"
                "                chunk = source.read(256 * 1024)\n"
                "                if not chunk: break\n"
                "                target.write(chunk)\n"
                "                done += len(chunk)\n"
                "                now = time.monotonic()\n"
                "                if now - last >= 0.2:\n"
                "                    print(f'SHELLMAN_ARCHIVE:{done}:{total}', flush=True)\n"
                "                    last = now\n"
                "print(f'SHELLMAN_ARCHIVE:{done}:{done}', flush=True)\n"
            )
            cmd = (
                f"cd {shlex.quote(base_dir)} && rm -f {qa} && "
                f"if command -v python3 >/dev/null 2>&1; then python3 -c {shlex.quote(py_zip)} {qa} {sources}; "
                f"elif command -v zip >/dev/null 2>&1; then zip -1r -db {qa} {sources} {zip_excl}; "
                f"else echo 'Cannot create .zip: install zip (sudo apt install zip) or python3, or choose .tar.gz' >&2; exit 127; fi"
            )
        else:
            mode = '-cf' if archive_name.endswith('.tar') else '-czf'
            tar_inputs = f"{tar_excl} -- {sources}"
            measure = ""
            if task_id:
                # GNU tar's /dev/null pass accounts for headers, padding, hard links,
                # and excludes without reading regular-file payloads.
                measure = (
                    f"total=$(LC_ALL=C tar --blocking-factor=20 --totals -cf /dev/null {tar_inputs} 2>&1) && "
                    r"""total=$(printf '%s\n' "$total" | sed -n 's/^Total bytes written: \([0-9][0-9]*\).*/\1/p') && """
                    r"""[ -n "$total" ] && printf 'SHELLMAN_ARCHIVE:0:%s\n' "$total"; """
                )
            cmd = (f"cd {shlex.quote(base_dir)} && ( {measure}LC_ALL=C GZIP=-1 tar --blocking-factor=20 "
                   f"--totals --checkpoint=64 --checkpoint-action=echo=SHELLMAN_TAR:%u "
                   f"{mode} {shlex.quote(temp_archive)} {tar_inputs} )")

        tmp = shlex.quote(temp_dir)
        cleanup = shlex.quote(f'rm -rf -- {tmp}')
        command = (f"mkdir -- {tmp} && trap {cleanup} EXIT && trap 'exit 143' TERM HUP INT && "
                   f"( {cmd} ) && mv -fT -- {shlex.quote(temp_archive)} {shlex.quote(archive_path)}")
        ok, error = cls._run_archive(server, command, task_id, f'Compressing {archive_name}')
        if not ok:
            return False, error
        return True, f"Created archive: {archive_name}" + git_note

    @classmethod
    def extract_archive(cls, server, archive_path: str, dest_dir: str = None, task_id: str = None) -> Tuple[bool, str]:
        archive_path = cls._normalize_path(archive_path, server)
        dest_dir = cls._normalize_path(dest_dir or os.path.dirname(archive_path), server)
        source = shlex.quote(archive_path)
        dest = shlex.quote(dest_dir)
        lower = archive_path.lower()
        if lower.endswith('.zip'):
            # Copy each entry in chunks so even a single large file reports progress.
            script = r"""
import os, sys, time, zipfile
from pathlib import Path, PurePosixPath

root = Path(sys.argv[2]).resolve()
with zipfile.ZipFile(sys.argv[1]) as archive:
    entries = archive.infolist()
    total = sum(info.file_size for info in entries if not info.is_dir())
    done = 0
    last = 0
    print(f'SHELLMAN_ARCHIVE:0:{total}', flush=True)
    for info in entries:
        name = PurePosixPath(info.filename)
        path = root.joinpath(*name.parts)
        if name.is_absolute() or '..' in name.parts or os.path.commonpath((path.resolve(), root)) != str(root):
            raise ValueError('ZIP entry is outside the destination folder.')
        if info.is_dir():
            path.mkdir(parents=True, exist_ok=True)
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        with archive.open(info) as source, path.open('wb') as target:
            while True:
                chunk = source.read(256 * 1024)
                if not chunk:
                    break
                target.write(chunk)
                done += len(chunk)
                now = time.monotonic()
                if now - last >= 0.2:
                    print(f'SHELLMAN_ARCHIVE:{done}:{total}', flush=True)
                    last = now
    print(f'SHELLMAN_ARCHIVE:{done}:{total}', flush=True)
"""
            cmd = (f"if command -v python3 >/dev/null 2>&1; then python3 -c {shlex.quote(script)} {source} {dest}; "
                   f"else unzip -o {source} -d {dest}; fi")
        elif lower.endswith(('.tar', '.tar.gz', '.tgz', '.gz')):
            mode = '-xf' if lower.endswith('.tar') else '-xzf'
            direct = (f"LC_ALL=C tar --blocking-factor=20 --checkpoint=64 --checkpoint-action=echo=SHELLMAN_TAR:%u "
                      f"{mode} {source} -C {dest}")
            if task_id:
                meter = r"""
import os, subprocess, sys, time

path, destination, mode = sys.argv[1:]
with open(path, 'rb') as archive:
    total = os.fstat(archive.fileno()).st_size
    print(f'SHELLMAN_ARCHIVE:0:{total}', flush=True)
    with subprocess.Popen(['tar', mode, '-', '-C', destination], stdin=subprocess.PIPE) as tar:
        done = 0
        last = 0
        try:
            with tar.stdin:
                while True:
                    chunk = archive.read(256 * 1024)
                    if not chunk:
                        break
                    tar.stdin.write(chunk)
                    done += len(chunk)
                    now = time.monotonic()
                    if now - last >= 0.2:
                        print(f'SHELLMAN_ARCHIVE:{done}:{total}', flush=True)
                        last = now
        except BrokenPipeError:
            # tar can stop reading when it reaches the archive end markers.
            pass
    if tar.returncode == 0:
        print(f'SHELLMAN_ARCHIVE:{total}:{total}', flush=True)
    sys.exit(tar.returncode)
"""
                cmd = (f"if command -v python3 >/dev/null 2>&1; then "
                       f"python3 -c {shlex.quote(meter)} {source} {dest} {mode}; else {direct}; fi")
            else:
                cmd = direct
        else:
            return False, "Unsupported archive format (supports .zip, .tar.gz, .tgz, .tar, .gz)"
        ok, error = cls._run_archive(server, f"mkdir -p -- {dest} && ( {cmd} )", task_id,
                                     f'Extracting {os.path.basename(archive_path)}')
        return (True, f"Extracted {os.path.basename(archive_path)} to {dest_dir}") if ok else (False, error)

    @classmethod
    def _ensure_remote_dir(cls, server, sftp, dir_path: str):
        if not dir_path or dir_path == '/':
            return
        try:
            sftp.stat(dir_path)
            return
        except Exception:
            pass
        try:
            code, _, _ = ssh_manager.execute(server, f"mkdir -p -- {shlex.quote(dir_path)}")
            if code == 0:
                return
        except Exception:
            pass
        parts = [p for p in dir_path.split('/') if p]
        curr = ""
        for p in parts:
            curr += "/" + p
            try:
                sftp.stat(curr)
            except Exception:
                try:
                    sftp.mkdir(curr)
                except Exception:
                    pass

    @classmethod
    def _open_fast_sftp(cls, server):
        """
        Opens a DEDICATED SFTP channel with a large window for uploads.
        Caller must close it. Falls back to a plain client.open_sftp().
        """
        client = ssh_manager.get_client(server)
        try:
            transport = client.get_transport()
            fast = paramiko.SFTPClient.from_transport(
                transport,
                window_size=16 * 1024 * 1024,
                max_packet_size=32768,
            )
            if fast is not None:
                return fast, True
        except Exception:
            pass
        return client.open_sftp(), True

    @staticmethod
    def _upload_size(stream):
        stream.seek(0, os.SEEK_END)
        size = stream.tell()
        stream.seek(0)
        return size

    @staticmethod
    def _upload_progress(task_id, base, current):
        if task_id:
            if ProgressTracker.is_cancelled(task_id):
                raise InterruptedError('Upload cancelled')
            ProgressTracker.update(task_id, base + current)

    @classmethod
    def _upload_batch_via_tar(
        cls,
        server,
        dest_dir: str,
        files_data: List[Tuple[str, Any]],
        overwrite: bool = True,
        task_id: str = None
    ) -> Tuple[bool, int, List[str]]:
        import tarfile

        dest_dir = cls._normalize_path(dest_dir, server)
        total_files = len(files_data)
        uploaded_count = 0
        sent_bytes = 0
        errors = []

        lock = ssh_manager._get_server_lock(server.id)
        with lock:
            session = None
            try:
                cls._upload_progress(task_id, 0, 0)
                client = ssh_manager.get_client(server)
                transport = client.get_transport()
                if not transport or not transport.is_active():
                    client = ssh_manager.get_client(server, force_new=True)
                    transport = client.get_transport()

                quoted_dest = shlex.quote(dest_dir)
                tar_flags = "-xf - -C" if overwrite else "-xkf - -C"
                remote_cmd = f"mkdir -p -- {quoted_dest} && tar --no-same-owner {tar_flags} {quoted_dest}"

                session = transport.open_session(timeout=120)
                session.exec_command(remote_cmd)
                stdin = session.makefile('wb', 1024 * 1024)

                with tarfile.open(fileobj=stdin, mode='w|') as tar:
                    for rel_path, file_obj in files_data:
                        if task_id and ProgressTracker.is_cancelled(task_id):
                            errors.append("Cancelled")
                            break
                        try:
                            clean_rel = rel_path.lstrip('/\\').replace('\\', '/')
                            sz = cls._upload_size(file_obj)

                            ti = tarfile.TarInfo(name=clean_rel)
                            ti.size = sz
                            ti.mtime = int(time.time())
                            ti.mode = 0o644

                            class TrackedReader:
                                def read(self, count):
                                    nonlocal sent_bytes
                                    data = file_obj.read(count)
                                    sent_bytes += len(data)
                                    cls._upload_progress(task_id, 0, sent_bytes)
                                    return data

                            tar.addfile(ti, TrackedReader() if task_id else file_obj)
                            uploaded_count += 1
                        except InterruptedError:
                            raise
                        except Exception as e:
                            errors.append(f"{rel_path}: {e}")

                stdin.close()
                exit_code = session.recv_exit_status()
                session.close()

                if exit_code != 0:
                    logger.warning(f"Tar stream returned exit code {exit_code}, falling back to SFTP batch")
                    for _, f_obj in files_data:
                        try:
                            f_obj.seek(0)
                        except Exception:
                            pass
                    return cls._upload_batch_via_sftp(server, dest_dir, files_data, overwrite, task_id)

                if task_id:
                    ProgressTracker.complete(task_id)

                return True, uploaded_count, errors

            except InterruptedError:
                return False, uploaded_count, ['Cancelled']
            except Exception as e:
                logger.warning(f"Tar stream failed ({e}), falling back to SFTP batch")
                for _, f_obj in files_data:
                    try:
                        f_obj.seek(0)
                    except Exception:
                        pass
                return cls._upload_batch_via_sftp(server, dest_dir, files_data, overwrite, task_id)
            finally:
                if session is not None:
                    session.close()

    @classmethod
    def _upload_batch_via_sftp(
        cls,
        server,
        dest_dir: str,
        files_data: List[Tuple[str, Any]],
        overwrite: bool = True,
        task_id: str = None
    ) -> Tuple[bool, int, List[str]]:
        dest_dir = cls._normalize_path(dest_dir, server)
        uploaded_count = 0
        sent_bytes = 0
        errors = []
        known_dirs = {dest_dir}

        try:
            with ssh_manager.sftp_context(server) as sftp:
                try:
                    sftp.stat(dest_dir)
                except Exception:
                    cls._ensure_remote_dir(server, sftp, dest_dir)

                cls._upload_progress(task_id, 0, 0)
                for rel_path, file_obj in files_data:
                    cls._upload_progress(task_id, sent_bytes, 0)
                    clean_rel = rel_path.lstrip('/\\')
                    target_path = os.path.normpath(os.path.join(dest_dir, clean_rel))
                    target_dir = os.path.dirname(target_path)

                    if target_dir and target_dir not in known_dirs:
                        parts = [p for p in target_dir.split('/') if p]
                        cur = ""
                        for part in parts:
                            cur += "/" + part
                            if cur not in known_dirs:
                                try:
                                    sftp.stat(cur)
                                except Exception:
                                    try:
                                        sftp.mkdir(cur)
                                    except Exception:
                                        pass
                                known_dirs.add(cur)

                    try:
                        if not overwrite:
                            try:
                                sftp.stat(target_path)
                                continue
                            except Exception:
                                pass

                        sz = cls._upload_size(file_obj)
                        callback = (lambda count, _: cls._upload_progress(task_id, sent_bytes, count)) if task_id else None
                        sftp.putfo(file_obj, target_path, file_size=sz, callback=callback, confirm=False)
                        sent_bytes += sz
                        uploaded_count += 1
                    except InterruptedError:
                        raise
                    except Exception as e:
                        errors.append(f"{clean_rel}: {str(e)}")

        except InterruptedError:
            return False, uploaded_count, ['Cancelled']
        except Exception as exc:
            errors.append(f"SFTP session failure: {str(exc)}")

        if task_id:
            if errors:
                ProgressTracker.complete(task_id, error=f"{len(errors)} error(s)")
            else:
                ProgressTracker.complete(task_id)

        all_ok = (len(errors) == 0)
        return all_ok, uploaded_count, errors

    @classmethod
    def upload_batch(
        cls,
        server,
        dest_dir: str,
        files_data: List[Tuple[str, Any]],
        overwrite: bool = True,
        task_id: str = None
    ) -> Tuple[bool, int, List[str]]:
        dest_dir = cls._normalize_path(dest_dir, server)
        total_files = len(files_data)
        if total_files == 0:
            return True, 0, []

        if task_id:
            ProgressTracker.create_task(task_id, f"Uploading {total_files} file(s)",
                                        sum(cls._upload_size(stream) for _, stream in files_data), server_id=server.id)

        # For batches or any upload with nested subdirectories, use ultra-fast SSH Tar pipeline
        has_subdirs = any('/' in rel.lstrip('/\\') or '\\' in rel for rel, _ in files_data)
        if total_files > 1 or has_subdirs:
            return cls._upload_batch_via_tar(server, dest_dir, files_data, overwrite=overwrite, task_id=task_id)

        return cls._upload_batch_via_sftp(server, dest_dir, files_data, overwrite=overwrite, task_id=task_id)

    @classmethod
    def upload_file(cls, server, remote_dir: str, filename: str, file_stream, overwrite: bool = True, task_id: str = None) -> Tuple[bool, str]:
        remote_dir = cls._normalize_path(remote_dir, server)
        clean_rel = filename.lstrip('/\\')
        target_path = os.path.normpath(os.path.join(remote_dir, clean_rel))

        try:
            # Step 1: Drain uploaded file to a local temp file (1 MB buffer).
            fd, temp_path = tempfile.mkstemp(prefix='shellman_upl_')
            os.close(fd)

            t_drain = time.monotonic()
            with open(temp_path, 'wb') as tmp:
                shutil.copyfileobj(file_stream, tmp, length=1024 * 1024)
            drain_s = max(time.monotonic() - t_drain, 1e-6)

            # Real total: exact byte size of the local temp file.
            total_size = os.path.getsize(temp_path)
            logger.info(f"[upload] drain {total_size/1e6:.1f} MB in {drain_s:.1f}s ({total_size/1e6/drain_s:.2f} MB/s)")

            if task_id:
                ProgressTracker.create_task(task_id, f"Uploading {filename}", total_size, server_id=server.id)

            # Step 2: Background thread does the actual SFTP write.
            def _background_sftp_upload():
                sftp = None
                owns_channel = False
                try:
                    sftp, owns_channel = cls._open_fast_sftp(server)

                    target_dir = os.path.dirname(target_path)
                    if target_dir and target_dir != remote_dir:
                        cls._ensure_remote_dir(server, sftp, target_dir)

                    if not overwrite:
                        exists = True
                        try:
                            sftp.stat(target_path)
                        except IOError:
                            exists = False
                        if exists:
                            raise FileExistsError(f"File '{filename}' already exists on remote server")

                    # Throttled progress: always uses the real local size as total.
                    last_push = [0.0]

                    def progress_callback(transferred, _paramiko_total):
                        if not task_id:
                            return
                        if ProgressTracker.is_cancelled(task_id):
                            raise InterruptedError("Cancelled")
                        now = time.monotonic()
                        if transferred >= total_size or (now - last_push[0]) >= 0.25:
                            last_push[0] = now
                            ProgressTracker.update(task_id, min(transferred, total_size), total_size)

                    t_sftp = time.monotonic()
                    with open(temp_path, 'rb') as local_f:
                        sftp.putfo(
                            local_f,
                            target_path,
                            file_size=total_size,
                            callback=progress_callback,
                            confirm=False,
                        )

                    sftp_s = max(time.monotonic() - t_sftp, 1e-6)
                    logger.info(f"[upload] sftp {total_size/1e6:.1f} MB in {sftp_s:.1f}s ({total_size/1e6/sftp_s:.2f} MB/s)")

                    if task_id:
                        ProgressTracker.update(task_id, total_size, total_size)
                        ProgressTracker.complete(task_id)

                except InterruptedError:
                    if task_id:
                        ProgressTracker.cancel_done(task_id)
                        ProgressTracker.clear_cancel(task_id)
                    try:
                        if sftp is not None:
                            sftp.remove(target_path)
                    except Exception:
                        pass
                except Exception as e:
                    if task_id:
                        ProgressTracker.complete(task_id, error=str(e))
                finally:
                    if sftp is not None and owns_channel:
                        try:
                            sftp.close()
                        except Exception:
                            pass
                    try:
                        os.remove(temp_path)
                    except Exception:
                        pass

            threading.Thread(target=_background_sftp_upload, daemon=True).start()

            return True, f"File {filename} queued for upload"

        except Exception as e:
            if task_id:
                ProgressTracker.complete(task_id, error=str(e))
            return False, f"Upload error: {str(e)}"

    @classmethod
    def download_file(cls, server, file_path: str):
        file_path = cls._normalize_path(file_path, server)
        _, sftp = ssh_manager.open_sftp(server)
        return sftp.open(file_path, 'rb')

    @classmethod
    def search_files(cls, server, base_path: str, query: str) -> Tuple[bool, Any]:
        base_path = cls._normalize_path(base_path, server)
        if not query or not query.strip():
            return False, "Query cannot be empty"
        query = query.strip().replace("'", "").replace('"', "").replace(';', '')
        quoted_path = shlex.quote(base_path)
        cmd = f"find {quoted_path} -maxdepth 4 -iname '*{query}*' 2>/dev/null | head -n 100"
        code, stdout, _ = ssh_manager.execute(server, cmd, timeout=6)
        results = []
        for line in stdout.splitlines():
            line = line.strip()
            if line:
                is_dir = line.endswith('/') or False
                results.append({
                    'name': os.path.basename(line.rstrip('/')),
                    'path': line,
                    'is_dir': is_dir
                })
        return True, results

    @classmethod
    def search_content(cls, server, base_path: str, query: str, file_pattern: str = None) -> Tuple[bool, Any]:
        base_path = cls._normalize_path(base_path, server)
        if not query or not query.strip():
            return False, "Query cannot be empty"

        safe_query = shlex.quote(query.strip())
        quoted_path = shlex.quote(base_path)

        excludes = "--exclude-dir=.git --exclude-dir=node_modules --exclude-dir=venv --exclude-dir=.venv --exclude-dir=__pycache__ --exclude-dir=.cache"
        include_flag = f"--include={shlex.quote(file_pattern)}" if file_pattern and file_pattern.strip() else ""

        cmd = f"grep -rnI {excludes} {include_flag} -m 50 {safe_query} {quoted_path} 2>/dev/null | head -n 100"
        code, stdout, _ = ssh_manager.execute(server, cmd, timeout=8)

        results = []
        for line in stdout.splitlines():
            line = line.strip()
            if not line:
                continue
            parts = line.split(':', 2)
            if len(parts) >= 3:
                fpath = parts[0]
                line_no = parts[1]
                match_text = parts[2]
                results.append({
                    'path': fpath,
                    'line': line_no,
                    'text': match_text.strip()
                })
        return True, results

def shlex_quote(s: str) -> str:
    return shlex.quote(s)
