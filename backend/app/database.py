import sqlite3
import json
from contextlib import contextmanager
from pathlib import Path
from .config import settings

try:
    import psycopg2
    from psycopg2.extras import RealDictCursor
    HAS_PSYCOPG2 = True
except ImportError:
    HAS_PSYCOPG2 = False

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

class PGConnWrapper:
    def __init__(self, conn):
        self.conn = conn

    def execute(self, sql, params=None):
        cur = self.conn.cursor(cursor_factory=RealDictCursor)
        if params is not None:
            sql = sql.replace("?", "%s")
            if not isinstance(params, (tuple, list, dict)):
                params = (params,)
            cur.execute(sql, tuple(params))
        else:
            cur.execute(sql)
        return CursorWrapper(cur)

    def executemany(self, sql, seq_of_params):
        cur = self.conn.cursor(cursor_factory=RealDictCursor)
        sql = sql.replace("?", "%s")
        cur.executemany(sql, seq_of_params)
        return CursorWrapper(cur)

    def executescript(self, script):
        cur = self.conn.cursor()
        cur.execute(script)
        return cur

    def commit(self):
        self.conn.commit()

    def rollback(self):
        self.conn.rollback()

    def close(self):
        self.conn.close()

@contextmanager
def get_db():
    if settings.DATABASE_URL:
        if not HAS_PSYCOPG2:
            raise RuntimeError("psycopg2 is required when DATABASE_URL is set. Please run: pip install psycopg2-binary")
        raw_conn = psycopg2.connect(settings.DATABASE_URL)
        conn = PGConnWrapper(raw_conn)
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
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


def resolve_scoped_actor(x_user_id: str = None):
    """
    Looks up the signed-in user from X-User-Id header.
    Returns dict with id, name, email, role, is_member, or None if unauthenticated/missing.
    """
    if not x_user_id:
        return None
    with get_db() as conn:
        u = conn.execute("SELECT id, name, email, role FROM users WHERE id = ?", (x_user_id,)).fetchone()
        if not u:
            return None
        d = dict(u)
        d["is_member"] = (d.get("role") == "Member")
        return d

def init_db():
    if settings.DATABASE_URL:
        schema_path = Path(__file__).resolve().parent.parent.parent / "supabase_schema.sql"
        with get_db() as conn:
            # Fast check: skip full DDL script if latest schema tables already exist
            try:
                reg = conn.execute("SELECT to_regclass('public.email_ignore_rules') AS tbl").fetchone()
                if reg and reg["tbl"]:
                    return
            except Exception:
                pass
            # Ensure tables exist from supabase_schema.sql if needed
            if schema_path.exists():
                try:
                    with open(schema_path, "r") as f:
                        schema_sql = f.read()
                    conn.executescript(schema_sql)
                except Exception as e:
                    print(f"[Supabase Init] Notice applying schema: {e}")
            try:
                conn.execute("ALTER TABLE deals ADD COLUMN IF NOT EXISTS donation_type TEXT DEFAULT 'CSR Funds';")
            except Exception:
                pass
            try:
                conn.execute("ALTER TABLE touchpoints ADD COLUMN IF NOT EXISTS tracker_slot_id INTEGER;")
            except Exception:
                pass
            try:
                conn.execute("""
                    CREATE TABLE IF NOT EXISTS tracker_sync_log (
                        slot_entry_id INTEGER PRIMARY KEY,
                        work_date TEXT NOT NULL,
                        user_email TEXT,
                        slot_updated_at TEXT,
                        extracted_count INTEGER DEFAULT 0,
                        sync_status TEXT DEFAULT 'synced',
                        raw_summary TEXT,
                        synced_at TIMESTAMPTZ DEFAULT NOW()
                    );
                """)
            except Exception:
                pass
            for ddl in [
                """CREATE TABLE IF NOT EXISTS documents (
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
                    deal_id TEXT REFERENCES deals(id) ON DELETE SET NULL,
                    company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
                    contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
                    owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
                    created_at TIMESTAMPTZ DEFAULT NOW()
                );""",
                """CREATE TABLE IF NOT EXISTS email_accounts (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    email_address TEXT NOT NULL,
                    display_name TEXT,
                    provider TEXT DEFAULT 'gmail',
                    imap_host TEXT DEFAULT 'imap.gmail.com',
                    imap_port INTEGER DEFAULT 993,
                    smtp_host TEXT DEFAULT 'smtp.gmail.com',
                    smtp_port INTEGER DEFAULT 465,
                    app_password TEXT,
                    is_active BOOLEAN DEFAULT TRUE,
                    last_synced_at TIMESTAMPTZ,
                    created_at TIMESTAMPTZ DEFAULT NOW()
                );""",
                """CREATE TABLE IF NOT EXISTS emails (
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
                    deal_id TEXT REFERENCES deals(id) ON DELETE SET NULL,
                    company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
                    contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
                    owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
                    is_read BOOLEAN DEFAULT FALSE,
                    has_attachments BOOLEAN DEFAULT FALSE,
                    sent_at TIMESTAMPTZ DEFAULT NOW(),
                    created_at TIMESTAMPTZ DEFAULT NOW()
                );""",
                """CREATE TABLE IF NOT EXISTS email_ignore_rules (
                    id TEXT PRIMARY KEY,
                    pattern TEXT NOT NULL UNIQUE,
                    rule_type TEXT DEFAULT 'sender',
                    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
                    created_at TIMESTAMPTZ DEFAULT NOW()
                );""",
            ]:
                try:
                    conn.execute(ddl)
                except Exception as e:
                    print(f"[Supabase Init] Notice creating table: {e}")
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
            stage_type TEXT CHECK (stage_type IN ('open', 'won', 'lost')) DEFAULT 'open',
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

        # Migrations
        try:
            conn.execute("ALTER TABLE deals ADD COLUMN donation_type TEXT DEFAULT 'CSR Funds'")
        except Exception:
            pass
        try:
            conn.execute("ALTER TABLE touchpoints ADD COLUMN tracker_slot_id INTEGER")
        except Exception:
            pass

        # Check if users table is empty; if so, populate initial seed
        res = conn.execute("SELECT COUNT(*) as count FROM users").fetchone()
        if res["count"] == 0:
            from .seed import populate_seed_data
            populate_seed_data(conn)
