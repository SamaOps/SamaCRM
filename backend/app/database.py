import sqlite3
import json
from contextlib import contextmanager
from pathlib import Path
from .config import settings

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

@contextmanager
def get_db():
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

def init_db():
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
        """)

        # Migration: ensure donation_type column exists
        try:
            conn.execute("ALTER TABLE deals ADD COLUMN donation_type TEXT DEFAULT 'CSR Funds'")
        except Exception:
            pass

        # Check if users table is empty; if so, populate initial seed
        res = conn.execute("SELECT COUNT(*) as count FROM users").fetchone()
        if res["count"] == 0:
            from .seed import populate_seed_data
            populate_seed_data(conn)
