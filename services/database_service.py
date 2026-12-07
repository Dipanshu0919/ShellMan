import json
import base64
import logging
import re
import shlex
from typing import Dict, Any, List, Optional
from services.ssh_manager import ssh_manager

logger = logging.getLogger('shellman.database')

class DatabaseService:
    """
    Agentless Database Explorer & Backup Manager.
    Supports SQLite (.db / .sqlite), MySQL/MariaDB, and PostgreSQL.
    Strictly read-only query execution to ensure zero data mutations.
    """

    # =========================================================================
    # SQLite (.db / .sqlite file viewer)
    # =========================================================================

    def inspect_sqlite(self, server, db_path: str) -> Dict[str, Any]:
        """Inspects an SQLite database file on the remote server and lists all tables."""
        clean_path = db_path.strip()
        b64_path = base64.b64encode(clean_path.encode('utf-8')).decode('ascii')

        py_script = (
            "import sqlite3, json, base64, os, sys\n"
            f"p = base64.b64decode('{b64_path}').decode('utf-8')\n"
            "if not os.path.exists(p):\n"
            "    print(json.dumps({'success': False, 'error': f'File not found: {p}'}))\n"
            "    sys.exit(0)\n"
            "size = os.path.getsize(p)\n"
            "try:\n"
            "    uri = f'file:{p}?mode=ro'\n"
            "    conn = sqlite3.connect(uri, uri=True, timeout=5)\n"
            "    cur = conn.cursor()\n"
            "    cur.execute(\"SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name\")\n"
            "    tables = [r[0] for r in cur.fetchall()]\n"
            "    cur.execute(\"SELECT sqlite_version()\")\n"
            "    ver = cur.fetchone()[0]\n"
            "    conn.close()\n"
            "    print(json.dumps({'success': True, 'path': p, 'size': size, 'sqlite_version': ver, 'tables': tables}))\n"
            "except Exception as e:\n"
            "    print(json.dumps({'success': False, 'error': str(e)}))\n"
        )
        b64_code = base64.b64encode(py_script.encode('utf-8')).decode('ascii')
        cmd = f"python3 -c \"import base64; exec(base64.b64decode('{b64_code}').decode('utf-8'))\""

        exit_code, stdout, stderr = ssh_manager.execute_read(server, cmd, timeout=12)
        try:
            return json.loads(stdout.strip())
        except Exception:
            return {'success': False, 'error': stderr.strip() or stdout.strip() or 'Failed to inspect SQLite database.'}

    def get_sqlite_table_data(self, server, db_path: str, table_name: str, limit: int = 100, offset: int = 0) -> Dict[str, Any]:
        """Fetches schema info, row count, and page of rows for an SQLite table."""
        clean_path = db_path.strip()
        clean_table = table_name.strip()
        b64_path = base64.b64encode(clean_path.encode('utf-8')).decode('ascii')
        b64_table = base64.b64encode(clean_table.encode('utf-8')).decode('ascii')
        lim = max(1, min(500, limit))
        off = max(0, offset)

        py_script = (
            "import sqlite3, json, base64, sys\n"
            f"p = base64.b64decode('{b64_path}').decode('utf-8')\n"
            f"tbl = base64.b64decode('{b64_table}').decode('utf-8')\n"
            "try:\n"
            "    uri = f'file:{p}?mode=ro'\n"
            "    conn = sqlite3.connect(uri, uri=True, timeout=5)\n"
            "    conn.row_factory = sqlite3.Row\n"
            "    cur = conn.cursor()\n"
            "    cur.execute(f'PRAGMA table_info(\"{tbl}\")')\n"
            "    columns = [{'cid': r[0], 'name': r[1], 'type': r[2], 'notnull': r[3], 'dflt_value': r[4], 'pk': r[5]} for r in cur.fetchall()]\n"
            "    cur.execute(f'SELECT count(*) FROM \"{tbl}\"')\n"
            "    total_rows = cur.fetchone()[0]\n"
            f"    cur.execute(f'SELECT * FROM \"{{tbl}}\" LIMIT {lim} OFFSET {off}')\n"
            "    rows = [list(r) for r in cur.fetchall()]\n"
            "    conn.close()\n"
            "    print(json.dumps({'success': True, 'table': tbl, 'columns': columns, 'total_rows': total_rows, 'limit': " + str(lim) + ", 'offset': " + str(off) + ", 'rows': rows}, default=str))\n"
            "except Exception as e:\n"
            "    print(json.dumps({'success': False, 'error': str(e)}))\n"
        )
        b64_code = base64.b64encode(py_script.encode('utf-8')).decode('ascii')
        cmd = f"python3 -c \"import base64; exec(base64.b64decode('{b64_code}').decode('utf-8'))\""

        exit_code, stdout, stderr = ssh_manager.execute_read(server, cmd, timeout=15)
        try:
            return json.loads(stdout.strip())
        except Exception:
            return {'success': False, 'error': stderr.strip() or stdout.strip()}

    def execute_sqlite_query(self, server, db_path: str, sql_query: str) -> Dict[str, Any]:
        """
        Executes a read-only query on an SQLite database.
        Enforces read-only mode and blocks data manipulation statements.
        """
        clean_path = db_path.strip()
        query = sql_query.strip()
        upper_q = query.upper()

        # Enforce read-only whitelist
        if not (upper_q.startswith('SELECT') or upper_q.startswith('EXPLAIN') or upper_q.startswith('PRAGMA')):
            return {'success': False, 'error': 'Only read-only queries (SELECT, EXPLAIN, PRAGMA) are allowed.'}

        forbidden = ['INSERT', 'UPDATE', 'DELETE', 'DROP', 'ALTER', 'CREATE', 'ATTACH', 'DETACH', 'VACUUM', 'REINDEX', 'REPLACE']
        for word in forbidden:
            # Check for forbidden keyword as a standalone token
            if f" {word} " in f" {upper_q} " or f";{word}" in upper_q:
                return {'success': False, 'error': f"Query contains forbidden mutation keyword '{word}'."}

        b64_path = base64.b64encode(clean_path.encode('utf-8')).decode('ascii')
        b64_sql = base64.b64encode(query.encode('utf-8')).decode('ascii')

        py_script = (
            "import sqlite3, json, base64, time\n"
            f"p = base64.b64decode('{b64_path}').decode('utf-8')\n"
            f"q = base64.b64decode('{b64_sql}').decode('utf-8')\n"
            "try:\n"
            "    uri = f'file:{p}?mode=ro'\n"
            "    conn = sqlite3.connect(uri, uri=True, timeout=8)\n"
            "    cur = conn.cursor()\n"
            "    t0 = time.perf_counter()\n"
            "    cur.execute(q)\n"
            "    cols = [d[0] for d in cur.description] if cur.description else []\n"
            "    rows = [list(r) for r in cur.fetchmany(250)]\n"
            "    elapsed = round((time.perf_counter() - t0) * 1000, 2)\n"
            "    conn.close()\n"
            "    print(json.dumps({'success': True, 'columns': cols, 'rows': rows, 'row_count': len(rows), 'elapsed_ms': elapsed}, default=str))\n"
            "except Exception as e:\n"
            "    print(json.dumps({'success': False, 'error': str(e)}))\n"
        )
        b64_code = base64.b64encode(py_script.encode('utf-8')).decode('ascii')
        cmd = f"python3 -c \"import base64; exec(base64.b64decode('{b64_code}').decode('utf-8'))\""

        exit_code, stdout, stderr = ssh_manager.execute(server, cmd, timeout=15)
        try:
            return json.loads(stdout.strip())
        except Exception:
            return {'success': False, 'error': stderr.strip() or stdout.strip()}

    def find_sqlite_files(self, server, search_path: Optional[str] = None) -> List[Dict[str, Any]]:
        """Finds SQLite database files in common directories (/var/www, /home, /opt, /etc, /tmp, /root)."""
        target = search_path.strip() if search_path else "/home /var/www /opt /tmp /root"
        cmd = (
            f"find {target} -maxdepth 6 -type f \\( -name \"*.db\" -o -name \"*.sqlite\" -o -name \"*.sqlite3\" \\) "
            "2>/dev/null | head -n 60"
        )
        exit_code, stdout, stderr = ssh_manager.execute(server, cmd, timeout=12)
        raw_paths = [p.strip() for p in stdout.strip().splitlines() if p.strip()]
        if not raw_paths:
            return []

        # Batch query file sizes and modification dates
        paths_quoted = ' '.join(f'"{p}"' for p in raw_paths[:60])
        size_cmd = f"ls -lh -d {paths_quoted} 2>/dev/null"
        _, size_out, _ = ssh_manager.execute(server, size_cmd, timeout=8)
        
        info_map = {}
        for s_line in size_out.strip().splitlines():
            parts = s_line.split()
            if len(parts) >= 9:
                f_size = parts[4]
                f_date = f"{parts[5]} {parts[6]} {parts[7]}"
                f_path = ' '.join(parts[8:])
                info_map[f_path] = {'size': f_size, 'date': f_date}

        found = []
        for p in raw_paths:
            meta = info_map.get(p, {})
            found.append({
                'path': p,
                'name': p.split('/')[-1],
                'size': meta.get('size', 'N/A'),
                'date': meta.get('date', '')
            })
        return found

    # MySQL / MariaDB and PostgreSQL live in services/sqlserver_service.py

    # =========================================================================
    # 1-Click Database Dump / Backup
    # =========================================================================

    DUMP_NAME_RE = re.compile(r'^(sqlite|mysql|pg)_[A-Za-z0-9_.\-]+_\d+\.(db|sql)(\.gz)?$')
    IMPORT_TMP_RE = re.compile(r'^/tmp/sm_import_\d+_[A-Za-z0-9_.\-]+$')
    SYSTEM_DBS = {'mysql': {'information_schema', 'mysql', 'performance_schema', 'sys'},
                  'postgres': {'postgres', 'template0', 'template1'}}

    @staticmethod
    def _clean_dir(dest_dir: Optional[str]):
        d = (dest_dir or '').strip() or '/tmp'
        if not d.startswith('/') or '\n' in d or '\x00' in d or '..' in d.split('/'):
            return None
        return d.rstrip('/') or '/'

    def dump_database(self, server, db_type: str, db_name_or_path: str, user: Optional[str] = None,
                      password: Optional[str] = None, dest_dir: Optional[str] = None,
                      content: str = 'both', compress: bool = True, fmt: Optional[str] = None) -> Dict[str, Any]:
        """
        Creates a database dump in dest_dir (default /tmp) and returns the file path and size.
        Default: compressed (.sql.gz, or .db.gz for the SQLite file itself). Export options: content =
        'both' | 'structure' | 'data', compress = False for a plain .sql, fmt = 'sql' to write SQLite as SQL text.
        """
        content = content if content in ('both', 'structure', 'data') else 'both'
        suffix = '' if content == 'both' else '_' + content
        ext = '.sql.gz' if compress else '.sql'
        import time
        ts = int(time.time())
        target = db_name_or_path.strip()
        out_dir = self._clean_dir(dest_dir)
        if out_dir is None:
            return {'success': False, 'error': 'Backup folder must be an absolute path.'}
        if out_dir != '/tmp':
            code, _, err = ssh_manager.execute(server, f"mkdir -p {shlex.quote(out_dir)} && test -w {shlex.quote(out_dir)}", timeout=15)
            if code != 0:
                return {'success': False, 'error': f"Cannot write to {out_dir}. Pick a folder you can write to."}

        if db_type == 'sqlite' and fmt == 'sql':
            safe_n = re.sub(r'[^A-Za-z0-9_.-]', '_', target.split('/')[-1])
            dump_file = f"{out_dir}/sqlite_{safe_n}{suffix}_{ts}{ext}"
            b = lambda t: base64.b64encode(t.encode('utf-8')).decode('ascii')
            py = (
                "import sqlite3, gzip, base64, os\n"
                f"p = base64.b64decode('{b(target)}').decode(); o = base64.b64decode('{b(dump_file)}').decode(); content = '{content}'\n"
                "c = sqlite3.connect('file:' + p + '?mode=ro', uri=True)\n"
                "f = gzip.open(o, 'wt', encoding='utf-8') if o.endswith('.gz') else open(o, 'w', encoding='utf-8')\n"
                "for l in c.iterdump():\n"
                "    ins = l.startswith('INSERT INTO')\n"
                "    if (content == 'structure' and ins) or (content == 'data' and not ins and l not in ('BEGIN TRANSACTION;', 'COMMIT;')):\n"
                "        continue\n"
                "    f.write(l + '\\n')\n"
                "f.close(); os.chmod(o, 0o600)\n"
            )
            cmd = f"python3 -c \"import base64; exec(base64.b64decode('{b(py)}').decode())\" && ls -lh {shlex.quote(dump_file)}"
        elif db_type == 'sqlite':
            safe_n = re.sub(r'[^A-Za-z0-9_.-]', '_', target.split('/')[-1])
            dump_file = f"{out_dir}/sqlite_{safe_n}_{ts}.db.gz"
            cmd = f"gzip -c {shlex.quote(target)} > {shlex.quote(dump_file)} && chmod 644 {shlex.quote(dump_file)} && ls -lh {shlex.quote(dump_file)}"
        elif db_type in ('mysql', 'postgres'):
            from services.sqlserver_service import MySql, Postgres, SAFE_USER_RE, SAFE_NAME_RE
            if not SAFE_NAME_RE.match(target) or not SAFE_USER_RE.match(user or ('root' if db_type == 'mysql' else 'postgres')):
                return {'success': False, 'error': 'The database or user name contains characters that are not allowed.'}
            import re as _re
            safe = _re.sub(r'[^A-Za-z0-9_.-]', '_', target)
            dump_file = f"{out_dir}/{'mysql' if db_type == 'mysql' else 'pg'}_{safe}{suffix}_{ts}{ext}"
            if db_type == 'mysql':
                code, o, e = MySql.dump(server, target, user or 'root', password, dump_file, content)
            else:
                code, o, e = Postgres.dump(server, target, user or 'postgres', password, dump_file, content)
            if code != 0:
                return {'success': False, 'error': f"Dump failed: {(e or o).strip().splitlines()[0] if (e or o).strip() else 'unknown error'}"}
            parts = o.strip().split()
            size_info = parts[4] if len(parts) >= 5 else 'Unknown'
            return {'success': True, 'dump_file': dump_file, 'size': size_info,
                    'message': f"Successfully created compressed backup of {target} ({size_info})."}
        else:
            return {'success': False, 'error': f"Unsupported database type '{db_type}'"}

        exit_code, stdout, stderr = ssh_manager.execute(server, cmd, timeout=60)
        if exit_code != 0:
            return {'success': False, 'error': f"Dump failed: {stderr.strip() or stdout.strip()}"}

        size_info = stdout.strip().split()[4] if len(stdout.strip().split()) >= 5 else 'Unknown'
        return {
            'success': True,
            'dump_file': dump_file,
            'size': size_info,
            'message': f"Successfully created compressed backup of {target} ({size_info})."
        }

    # =========================================================================
    # Delete and import (write actions; the routes require a typed confirmation / explicit choice)
    # =========================================================================
    @staticmethod
    def _py(server, script: str, timeout: int = 60):
        b64 = base64.b64encode(script.encode('utf-8')).decode('ascii')
        return ssh_manager.execute(server, f"python3 -c \"import base64; exec(base64.b64decode('{b64}').decode())\"", timeout=timeout)

    @staticmethod
    def _b(t: str) -> str:
        return base64.b64encode(t.encode('utf-8')).decode('ascii')

    @staticmethod
    def _abs_ok(path: str) -> bool:
        return path.startswith('/') and '..' not in path.split('/') and '\n' not in path and '\x00' not in path

    def _names_ok(self, db_type, target, user):
        from services.sqlserver_service import SAFE_USER_RE, SAFE_NAME_RE
        if not SAFE_NAME_RE.match(target or '') or not SAFE_USER_RE.match(user or ''):
            return 'The database or user name contains characters that are not allowed.'
        return None

    def drop_database(self, server, db_type: str, target: str, user: Optional[str] = None,
                      password: Optional[str] = None, confirm: str = '') -> Dict[str, Any]:
        """Delete a database. The caller must type the exact name. System databases are refused."""
        from services.sqlserver_service import MySql, Postgres, _first_error
        target = (target or '').strip()
        if not target or (confirm or '').strip() != target:
            return {'success': False, 'error': 'Type the database name exactly to confirm.'}
        if db_type == 'sqlite':
            if not self._abs_ok(target):
                return {'success': False, 'error': 'Use the full path of the SQLite file.'}
            script = (
                "import base64, os, sys\n"
                f"p = base64.b64decode('{self._b(target)}').decode()\n"
                "if not os.path.isfile(p): print('File not found.'); sys.exit(1)\n"
                "if open(p, 'rb').read(16)[:15] != b'SQLite format 3': print('This file is not an SQLite database, so it was not deleted.'); sys.exit(1)\n"
                "for sfx in ('', '-wal', '-shm', '-journal'):\n"
                "    if os.path.exists(p + sfx): os.remove(p + sfx)\n"
            )
            code, out, err = self._py(server, script, 30)
            return ({'success': True, 'message': f'Deleted {target}.'} if code == 0 else {'success': False, 'error': (out or err).strip()})
        if db_type not in ('mysql', 'postgres'):
            return {'success': False, 'error': f"Unsupported database type '{db_type}'"}
        user = user or ('root' if db_type == 'mysql' else 'postgres')
        bad = self._names_ok(db_type, target, user)
        if bad:
            return {'success': False, 'error': bad}
        if target.lower() in self.SYSTEM_DBS[db_type]:
            return {'success': False, 'error': f'"{target}" is a system database and cannot be deleted here.'}
        if db_type == 'mysql':
            code, out, err = MySql.admin(server, user, password, None, sql=f"DROP DATABASE `{target}`", timeout=120)
        else:
            code, out, err = Postgres.admin(server, user, password, 'postgres', sql=f'DROP DATABASE "{target}" WITH (FORCE)', timeout=120)
            if code != 0 and 'syntax' in (err or '').lower():      # PostgreSQL older than 13: no WITH (FORCE)
                Postgres.admin(server, user, password, 'postgres', timeout=60, sql=(
                    f"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '{target}' AND pid <> pg_backend_pid()"))
                code, out, err = Postgres.admin(server, user, password, 'postgres', sql=f'DROP DATABASE "{target}"', timeout=120)
        if code != 0:
            return {'success': False, 'error': _first_error(err, out)}
        return {'success': True, 'message': f'Deleted database {target}.'}

    def import_database(self, server, db_type: str, target: str, file_path: str, user: Optional[str] = None,
                        password: Optional[str] = None, create: bool = False, cleanup: bool = False) -> Dict[str, Any]:
        """Run a .sql or .sql.gz file (already on the server) into a database. create = make the database first
        (SQLite: the file must not exist yet). cleanup = delete the uploaded temp file afterwards."""
        from services.sqlserver_service import MySql, Postgres, _first_error
        target, file_path = (target or '').strip(), (file_path or '').strip()
        try:
            if not target:
                return {'success': False, 'error': 'Pick or name the target database.'}
            if not self._abs_ok(file_path) or not re.search(r'\.(sql|sql\.gz|gz)$', file_path, re.I):
                return {'success': False, 'error': 'Choose a .sql or .sql.gz file.'}
            code, _, _ = ssh_manager.execute(server, f"test -r {shlex.quote(file_path)}", timeout=15)
            if code != 0:
                return {'success': False, 'error': 'Cannot read that file on the server.'}
            if db_type == 'sqlite':
                if not self._abs_ok(target):
                    return {'success': False, 'error': 'Use the full path of the SQLite file.'}
                script = (
                    "import sqlite3, gzip, base64, os, sys\n"
                    f"p = base64.b64decode('{self._b(target)}').decode(); f = base64.b64decode('{self._b(file_path)}').decode()\n"
                    f"create = {bool(create)}\n"
                    "if create and os.path.exists(p): print('That database file already exists.'); sys.exit(1)\n"
                    "if not create and not os.path.isfile(p): print('Database file not found.'); sys.exit(1)\n"
                    "try:\n"
                    "    txt = (gzip.open(f, 'rt', encoding='utf-8') if f.endswith('.gz') else open(f, encoding='utf-8', errors='replace')).read()\n"
                    "    c = sqlite3.connect(p); c.executescript(txt); c.commit(); c.close()\n"
                    "except Exception as e:\n"
                    "    print(str(e)); sys.exit(1)\n"
                )
                code, out, err = self._py(server, script, 1800)
                if code != 0:
                    return {'success': False, 'error': (out or err).strip().splitlines()[-1] if (out or err).strip() else 'Import failed.'}
                return {'success': True, 'message': f'Imported into {target}.'}
            if db_type not in ('mysql', 'postgres'):
                return {'success': False, 'error': f"Unsupported database type '{db_type}'"}
            user = user or ('root' if db_type == 'mysql' else 'postgres')
            bad = self._names_ok(db_type, target, user)
            if bad:
                return {'success': False, 'error': bad}
            if target.lower() in self.SYSTEM_DBS[db_type]:
                return {'success': False, 'error': f'"{target}" is a system database. Import into another database.'}
            eng = MySql if db_type == 'mysql' else Postgres
            if create:
                sql = f"CREATE DATABASE `{target}`" if db_type == 'mysql' else f'CREATE DATABASE "{target}"'
                code, out, err = eng.admin(server, user, password, None if db_type == 'mysql' else 'postgres', sql=sql, timeout=60)
                if code != 0:
                    return {'success': False, 'error': _first_error(err, out)}
            code, out, err = eng.admin(server, user, password, target, in_file=file_path)
            if code != 0:
                note = ''
                if create:   # do not leave an empty half-made database behind
                    dsql = f"DROP DATABASE `{target}`" if db_type == 'mysql' else f'DROP DATABASE "{target}"'
                    eng.admin(server, user, password, None if db_type == 'mysql' else 'postgres', sql=dsql, timeout=60)
                    note = ' The new database was removed again.'
                return {'success': False, 'error': _first_error(err, out) + note}
            return {'success': True, 'message': f'Imported into {target}.'}
        finally:
            if cleanup and self.IMPORT_TMP_RE.match(file_path):
                ssh_manager.execute(server, f"rm -f -- {shlex.quote(file_path)}", timeout=15)

    def remove_dump(self, server, path: str) -> Dict[str, Any]:
        """Delete a backup file this app created (strict name check)."""
        path = (path or '').strip()
        if not path.startswith('/') or '..' in path.split('/') or not self.DUMP_NAME_RE.match(path.rsplit('/', 1)[-1]):
            return {'success': False, 'error': 'Not a ShellMan backup file.'}
        code, _, err = ssh_manager.execute(server, f"rm -f -- {shlex.quote(path)}", timeout=15)
        return {'success': code == 0, 'error': err.strip()}


database_service = DatabaseService()

