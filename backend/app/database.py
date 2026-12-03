import sqlite3
import json
import threading
import time
import logging
from contextlib import contextmanager
from pathlib import Path
from .config import settings
from .migrations import run_migrations

try:
    import psycopg2
    from psycopg2.extras import RealDictCursor
    HAS_PSYCOPG2 = True
except ImportError:
    HAS_PSYCOPG2 = False

logger = logging.getLogger("sama.db")

def dict_factory(cursor, row):
    d = {}
    for idx, col in enumerate(cursor.description):
        val = row[idx]
        if isinstance(val, str) and (val.startswith("[") or val.startswith("{")):
            try:
                val = json.loads(val)
            except Exception:
                pass
        d[col[0]] = val
    return d

class RowWrapper(dict):
    def __init__(self, d):
        super().__init__(d)
        for k, v in self.items():
            if isinstance(v, str) and (v.startswith("[") or v.startswith("{")):
                try:
                    self[k] = json.loads(v)
                except Exception:
                    pass

class CursorWrapper:
    def __init__(self, cursor):
        self.cursor = cursor

    def fetchone(self):
        if self.cursor.description is None:
            return None
        row = self.cursor.fetchone()
        if row is None:
            return None
        return RowWrapper(dict(row))

    def fetchall(self):
        if self.cursor.description is None:
            return []
        rows = self.cursor.fetchall()
        return [RowWrapper(dict(r)) for r in rows]

    @property
    def rowcount(self):
        return self.cursor.rowcount

    @property
    def description(self):
        return self.cursor.description

import re as _re

# Statements that only read can run outside a transaction (one network round trip each).
# Anything else opens a transaction first, so every write in a request is still atomic.
_READ_ONLY_RE = _re.compile(r"^\s*(select|show|values)\b", _re.I)
_WITH_WRITE_RE = _re.compile(r"\b(insert|update|delete|merge)\b", _re.I)
_CACHED_TABLES_RE = _re.compile(r"\b(lookups|app_settings|products)\b", _re.I)
_LOCKING_RE = _re.compile(r"\bfor\s+(update|share|no\s+key\s+update|key\s+share)\b", _re.I)


def _is_read_only(sql: str) -> bool:
    head = sql.lstrip()[:12].lower()
    if head.startswith("with"):
        return not _WITH_WRITE_RE.search(sql) and not _LOCKING_RE.search(sql)
    return bool(_READ_ONLY_RE.match(sql)) and not _LOCKING_RE.search(sql)


class PGConnWrapper:
    """sqlite3-style wrapper over a psycopg2 connection.

    The connection runs in autocommit mode: plain reads go straight to the server in one round
    trip (instead of BEGIN + query + COMMIT = three). The first write of a request opens a
    transaction ("BEGIN; <write>" in the same round trip) and commit() / rollback() end it,
    so multi-statement writes keep the same all-or-nothing behaviour as before."""

    def __init__(self, conn, reused=False):
        self.conn = conn
        self.in_tx = False
        self.touches_cache = False
        # A connection taken from the pool may have been dropped by the server while idle.
        # If its very first statement fails for that reason, reconnect once and retry.
        self._may_retry = reused

    def _prepare(self, sql, params):
        if params is not None:
            sql = sql.replace("?", "%s")
            if not isinstance(params, (tuple, list, dict)):
                params = (params,)
            if not isinstance(params, dict):
                params = tuple(params)
        return sql, params

    def execute(self, sql, params=None):
        cur = self.conn.cursor(cursor_factory=RealDictCursor)
        sql, params = self._prepare(sql, params)
        if not _is_read_only(sql) and _CACHED_TABLES_RE.search(sql):
            self.touches_cache = True
        if not self.in_tx and not _is_read_only(sql):
            self.in_tx = True
            if params is not None and not isinstance(params, dict):
                # "%" in the BEGIN prefix is not a placeholder, so this is safe with params
                sql = "BEGIN; " + sql
            else:
                cur.execute("BEGIN")
        try:
            if params is not None:
                cur.execute(sql, params)
            else:
                cur.execute(sql)
        except (psycopg2.OperationalError, psycopg2.InterfaceError):
            if not self._may_retry:
                raise
            self._may_retry = False
            try:
                self.conn.close()
            except Exception:
                pass
            self.conn = _pg_connect()
            cur = self.conn.cursor(cursor_factory=RealDictCursor)
            if params is not None:
                cur.execute(sql, params)
            else:
                cur.execute(sql)
        self._may_retry = False
        return CursorWrapper(cur)

    def executemany(self, sql, seq_of_params):
        cur = self.conn.cursor(cursor_factory=RealDictCursor)
        sql = sql.replace("?", "%s")
        if not self.in_tx:
            cur.execute("BEGIN")
            self.in_tx = True
        cur.executemany(sql, seq_of_params)
        return CursorWrapper(cur)

    def executescript(self, script):
        cur = self.conn.cursor()
        if not self.in_tx:
            cur.execute("BEGIN")
            self.in_tx = True
        cur.execute(script)
        return cur

    def commit(self):
        if self.in_tx:
            self.conn.cursor().execute("COMMIT")
            self.in_tx = False
        if self.touches_cache:
            # lists / settings / programmes changed: drop the in-memory copies once the change is committed
            self.touches_cache = False
            from .services.lookup_service import invalidate_cache
            invalidate_cache()

    def rollback(self):
        if self.in_tx:
            self.in_tx = False
            self.conn.cursor().execute("ROLLBACK")

    def close(self):
        self.conn.close()

# ---------------------------------------------------------------------------
# Postgres connection pool.
# Opening a fresh TLS connection to Supabase costs ~0.3-0.6 s from India, and a
# page load makes a dozen API calls, so connections are kept open and reused.
# Works with both the Supabase session pooler (5432) and transaction pooler
# (6543): psycopg2 never uses server-side prepared statements.
# ---------------------------------------------------------------------------
import os as _os

_POOL_MAX = int(_os.getenv("DB_POOL_MAX", "10"))
_POOL_IDLE_MAX = 120          # seconds; older idle connections are replaced (poolers drop idle clients)
_idle = []                    # [(raw_conn, last_used)] most recently used last
_idle_lock = threading.Lock()
_slots = threading.BoundedSemaphore(_POOL_MAX)


def _pg_connect():
    raw = psycopg2.connect(
        settings.DATABASE_URL,
        connect_timeout=10,
        keepalives=1, keepalives_idle=30, keepalives_interval=10, keepalives_count=3,
        application_name="sama-crm",
    )
    raw.autocommit = True
    return raw


def _pg_checkout():
    if not _slots.acquire(timeout=20):
        raise RuntimeError("Database is busy (connection pool exhausted). Try again.")
    try:
        now = time.time()
        with _idle_lock:
            while _idle:
                raw, used = _idle.pop()
                if raw.closed or now - used > _POOL_IDLE_MAX:
                    try:
                        raw.close()
                    except Exception:
                        pass
                    continue
                return raw, True
        return _pg_connect(), False
    except Exception:
        _slots.release()
        raise


def _pg_release(raw, broken=False):
    try:
        if broken or raw.closed:
            try:
                raw.close()
            except Exception:
                pass
        else:
            with _idle_lock:
                _idle.append((raw, time.time()))
    finally:
        _slots.release()


@contextmanager
def get_db():
    if settings.DATABASE_URL:
        if not HAS_PSYCOPG2:
            raise RuntimeError("psycopg2 is required when DATABASE_URL is set. Please run: pip install psycopg2-binary")
        raw_conn, reused = _pg_checkout()
        conn = PGConnWrapper(raw_conn, reused)
        broken = False
        try:
            yield conn
            conn.commit()
        except Exception as e:
            broken = isinstance(e, (psycopg2.OperationalError, psycopg2.InterfaceError))
            try:
                conn.rollback()
            except Exception:
                broken = True
            raise
        finally:
            _pg_release(conn.conn, broken or conn.in_tx)
    else:
        conn = sqlite3.connect(settings.DB_PATH, check_same_thread=False)
        conn.row_factory = dict_factory
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()


_READ_POOL = None


def parallel_reads(queries):
    """Run independent read-only queries at the same time, each on its own pooled connection.
    queries: [(sql, params)] -> [rows]. Over a long network link this turns N round trips into ~1."""
    global _READ_POOL
    if not settings.DATABASE_URL or len(queries) < 2:
        with get_db() as conn:
            return [conn.execute(q, p).fetchall() for q, p in queries]
    if _READ_POOL is None:
        from concurrent.futures import ThreadPoolExecutor
        _READ_POOL = ThreadPoolExecutor(max_workers=6, thread_name_prefix="dbread")

    def run(q, p):
        with get_db() as conn:
            return conn.execute(q, p).fetchall()
    futures = [_READ_POOL.submit(run, q, p) for q, p in queries]
    return [f.result() for f in futures]


# ---------------------------------------------------------------------------
# Signed-in user lookups are cached for a short time: every API call needs the
# caller's role, and asking the database each time adds a round trip per call.
# Changes to a user (role, deactivation) call invalidate_actor().
# ---------------------------------------------------------------------------
_ACTOR_CACHE = {}
_ACTOR_TTL = 30


def get_actor_row(user_id: str):
    hit = _ACTOR_CACHE.get(user_id)
    if hit and time.time() - hit[0] < _ACTOR_TTL:
        return hit[1]
    with get_db() as conn:
        u = conn.execute("SELECT id, name, email, role, is_active FROM users WHERE id = ?", (user_id,)).fetchone()
    row = dict(u) if u else None
    _ACTOR_CACHE[user_id] = (time.time(), row)
    return row


def invalidate_actor(user_id: str = None):
    if user_id:
        _ACTOR_CACHE.pop(user_id, None)
    else:
        _ACTOR_CACHE.clear()


def resolve_scoped_actor(x_user_id: str = None):
    """
    Looks up the signed-in user from X-User-Id header (set by AuthMiddleware from the session token).
    Returns dict with id, name, email, role, is_member, or None if unauthenticated/missing.
    """
    if not x_user_id:
        return None
    u = get_actor_row(x_user_id)
    if not u:
        return None
    d = {k: u[k] for k in ("id", "name", "email", "role")}
    d["is_member"] = (d.get("role") == "Member")
    return d

def init_db():
    if settings.DATABASE_URL:
        schema_path = Path(__file__).resolve().parent.parent.parent / "supabase_schema.sql"
        with get_db() as conn:
            base_ready = False
            try:
                reg = conn.execute("SELECT to_regclass('public.email_ignore_rules') AS tbl").fetchone()
                base_ready = bool(reg and reg["tbl"])
            except Exception:
                base_ready = False
            if not base_ready and schema_path.exists():
                # Fresh database: create the base schema + seed (team, pipelines, stages)
                with open(schema_path, "r") as f:
                    conn.executescript(f.read())
        # Versioned, idempotent migrations (always checked; cheap when up to date)
        with get_db() as conn:
            run_migrations(conn, "pg")
        return

    Path(settings.DB_PATH).parent.mkdir(parents=True, exist_ok=True)
    with get_db() as conn:
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE,
            role TEXT NOT NULL DEFAULT 'Member',
            avatar TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS pipelines (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT,
            is_default BOOLEAN DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS stages (
            id TEXT PRIMARY KEY,
            pipeline_id TEXT NOT NULL,
            name TEXT NOT NULL,
            color TEXT NOT NULL,
            probability INTEGER DEFAULT 0,
            stage_order INTEGER NOT NULL,
            stage_type TEXT CHECK (stage_type IN ('open', 'won', 'lost', 'parked')) DEFAULT 'open',
            master_group INTEGER,
            milestone TEXT,
            FOREIGN KEY (pipeline_id) REFERENCES pipelines(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS companies (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            website TEXT,
            industry TEXT,
            size TEXT,
            location TEXT,
            owner_id TEXT,
            tags TEXT DEFAULT '[]',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS contacts (
            id TEXT PRIMARY KEY,
            first_name TEXT NOT NULL,
            last_name TEXT NOT NULL,
            email TEXT,
            phone TEXT,
            whatsapp TEXT,
            linkedin TEXT,
            title TEXT,
            company_id TEXT,
            source TEXT DEFAULT 'Inbound',
            owner_id TEXT,
            status TEXT DEFAULT 'New Lead',
            tags TEXT DEFAULT '[]',
            outreach_touches INTEGER DEFAULT 0,
            last_contacted TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE SET NULL,
            FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS deals (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            contact_id TEXT,
            company_id TEXT,
            pipeline_id TEXT NOT NULL,
            stage_id TEXT NOT NULL,
            amount REAL DEFAULT 0,
            currency TEXT DEFAULT '₹',
            probability INTEGER DEFAULT 10,
            closing_date TEXT NOT NULL,
            owner_id TEXT,
            source TEXT DEFAULT 'Outreach',
            donation_type TEXT DEFAULT 'CSR Funds',
            lost_reason TEXT,
            lost_note TEXT,
            tags TEXT DEFAULT '[]',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE SET NULL,
            FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE SET NULL,
            FOREIGN KEY (pipeline_id) REFERENCES pipelines(id) ON DELETE CASCADE,
            FOREIGN KEY (stage_id) REFERENCES stages(id) ON DELETE RESTRICT,
            FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS products (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            price REAL NOT NULL,
            description TEXT
        );

        CREATE TABLE IF NOT EXISTS touchpoints (
            id TEXT PRIMARY KEY,
            contact_id TEXT,
            deal_id TEXT,
            channel TEXT NOT NULL,
            direction TEXT NOT NULL,
            outcome TEXT NOT NULL,
            note TEXT,
            user_id TEXT,
            occurred_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE CASCADE,
            FOREIGN KEY (deal_id) REFERENCES deals(id) ON DELETE SET NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS tasks (
            id TEXT PRIMARY KEY,
            subject TEXT NOT NULL,
            due_at TEXT NOT NULL,
            priority TEXT CHECK (priority IN ('High', 'Medium', 'Low')) DEFAULT 'Medium',
            status TEXT CHECK (status IN ('Pending', 'Completed')) DEFAULT 'Pending',
            owner_id TEXT,
            related_type TEXT DEFAULT 'deal',
            related_id TEXT,
            reminder_at TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS calls (
            id TEXT PRIMARY KEY,
            subject TEXT NOT NULL,
            outcome TEXT NOT NULL,
            duration TEXT NOT NULL,
            notes TEXT,
            owner_id TEXT,
            related_type TEXT,
            related_id TEXT,
            occurred_at TEXT,
            FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS notes (
            id TEXT PRIMARY KEY,
            body TEXT NOT NULL,
            related_type TEXT NOT NULL,
            related_id TEXT NOT NULL,
            user_id TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS templates (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            channel TEXT NOT NULL,
            subject TEXT,
            body TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS audit_log (
            id TEXT PRIMARY KEY,
            entity TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            action TEXT NOT NULL,
            diff TEXT,
            user_id TEXT,
            at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS tracker_sync_log (
            slot_entry_id INTEGER PRIMARY KEY,
            work_date TEXT NOT NULL,
            user_email TEXT,
            slot_updated_at TEXT,
            extracted_count INTEGER DEFAULT 0,
            sync_status TEXT DEFAULT 'synced',
            raw_summary TEXT,
            synced_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS documents (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            doc_type TEXT DEFAULT 'Proposal / Deck',
            source_type TEXT DEFAULT 'link',
            file_url TEXT,
            file_name TEXT,
            mime_type TEXT,
            file_size INTEGER DEFAULT 0,
            content_b64 TEXT,
            description TEXT,
            related_type TEXT,
            related_id TEXT,
            deal_id TEXT,
            company_id TEXT,
            contact_id TEXT,
            owner_id TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS email_accounts (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            email_address TEXT NOT NULL,
            display_name TEXT,
            provider TEXT DEFAULT 'gmail',
            imap_host TEXT DEFAULT 'imap.gmail.com',
            imap_port INTEGER DEFAULT 993,
            smtp_host TEXT DEFAULT 'smtp.gmail.com',
            smtp_port INTEGER DEFAULT 465,
            app_password TEXT,
            is_active BOOLEAN DEFAULT 1,
            last_synced_at DATETIME,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS emails (
            id TEXT PRIMARY KEY,
            thread_id TEXT NOT NULL,
            message_id TEXT UNIQUE,
            in_reply_to TEXT,
            direction TEXT NOT NULL DEFAULT 'inbound',
            status TEXT DEFAULT 'received',
            from_email TEXT NOT NULL,
            from_name TEXT,
            to_emails TEXT NOT NULL,
            cc_emails TEXT,
            subject TEXT,
            body_text TEXT,
            body_html TEXT,
            snippet TEXT,
            deal_id TEXT,
            company_id TEXT,
            contact_id TEXT,
            owner_id TEXT,
            is_read BOOLEAN DEFAULT 0,
            has_attachments BOOLEAN DEFAULT 0,
            sent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS email_ignore_rules (
            id TEXT PRIMARY KEY,
            pattern TEXT NOT NULL UNIQUE,
            rule_type TEXT DEFAULT 'sender',
            created_by TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        """)

        # Legacy column additions (kept for very old local databases)
        for ddl in ("ALTER TABLE deals ADD COLUMN donation_type TEXT DEFAULT 'CSR Funds'",
                    "ALTER TABLE touchpoints ADD COLUMN tracker_slot_id INTEGER"):
            try:
                conn.execute(ddl)
            except Exception:
                pass

        # Seed team, pipelines and templates on a brand-new database
        res = conn.execute("SELECT COUNT(*) as count FROM users").fetchone()
        if res["count"] == 0:
            from .seed import populate_seed_data
            populate_seed_data(conn)
        conn.commit()

    with get_db() as conn:
        run_migrations(conn, "sqlite")
