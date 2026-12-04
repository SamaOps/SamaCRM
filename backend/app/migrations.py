"""
Versioned schema migrations for Sama CRM (SQLite for local dev, Postgres/Supabase in production).

Each migration runs once and is recorded in `schema_migrations`. Every step is written to be
safe to re-run (it checks for existing columns/tables first), so a partially applied database
can always be brought up to date.
"""
import json
import logging

from .constants import STAGE_DEFS, LEGACY_STAGE_MAP

logger = logging.getLogger("sama_migrations")


# ---------------------------------------------------------------- helpers
def _columns(conn, dialect, table):
    if dialect == "pg":
        rows = conn.execute(
            "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ?",
            (table,),
        ).fetchall()
        return {r["column_name"] for r in rows}
    rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    return {r["name"] for r in rows}


def _add_columns(conn, dialect, table, cols):
    """cols: list of (name, sqlite_type_sql, pg_type_sql)"""
    existing = _columns(conn, dialect, table)
    for name, sqlite_type, pg_type in cols:
        if name not in existing:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {pg_type if dialect == 'pg' else sqlite_type}")


def _bool(dialect, value):
    return bool(value)


# ---------------------------------------------------------------- migration 1
def _m001_ngo_model(conn, dialect):
    pg = dialect == "pg"

    # 1. Stages: allow "parked" (Not now) and add master-view grouping + contribution milestones
    _add_columns(conn, dialect, "stages", [
        ("master_group", "INTEGER", "INTEGER"),
        ("milestone", "TEXT", "TEXT"),
    ])
    if pg:
        conn.execute("ALTER TABLE stages DROP CONSTRAINT IF EXISTS stages_stage_type_check")
        conn.execute("ALTER TABLE stages ADD CONSTRAINT stages_stage_type_check CHECK (stage_type IN ('open', 'won', 'lost', 'parked'))")
    else:
        ddl = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='stages'").fetchone()
        if ddl and "'parked'" not in (ddl["sql"] or ""):
            conn.commit()
            conn.execute("PRAGMA foreign_keys=OFF")
            conn.execute("""
                CREATE TABLE stages_new (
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
                )
            """)
            conn.execute("""
                INSERT INTO stages_new (id, pipeline_id, name, color, probability, stage_order, stage_type, master_group, milestone)
                SELECT id, pipeline_id, name, color, probability, stage_order, stage_type, master_group, milestone FROM stages
            """)
            conn.execute("DROP TABLE stages")
            conn.execute("ALTER TABLE stages_new RENAME TO stages")
            conn.commit()
            conn.execute("PRAGMA foreign_keys=ON")

    # 2. Organisations
    _add_columns(conn, dialect, "companies", [
        ("category", "TEXT", "TEXT"),
        ("external_ref", "TEXT", "TEXT"),
    ])

    # 3. Contacts
    _add_columns(conn, dialect, "contacts", [
        ("location", "TEXT", "TEXT"),
        ("external_ref", "TEXT", "TEXT"),
    ])

    # 4. Partnerships (table name `deals` is kept for compatibility; the UI never says "deal")
    _add_columns(conn, dialect, "deals", [
        ("contribution_types", "TEXT DEFAULT '[]'", "JSONB DEFAULT '[]'::jsonb"),
        ("programmes", "TEXT DEFAULT '[]'", "JSONB DEFAULT '[]'::jsonb"),
        ("priority", "TEXT", "TEXT"),
        ("temperature", "TEXT", "TEXT"),
        ("category", "TEXT", "TEXT"),
        ("discussing", "TEXT", "TEXT"),
        ("current_status", "TEXT", "TEXT"),
        ("next_step", "TEXT", "TEXT"),
        ("next_step_due", "TEXT", "TEXT"),
        ("upcoming_meeting", "TEXT", "TEXT"),
        ("first_contact_at", "TEXT", "TEXT"),
        ("last_activity_at", "TEXT", "TEXT"),
        ("location", "TEXT", "TEXT"),
        ("needs_leadership", "BOOLEAN DEFAULT 0", "BOOLEAN DEFAULT FALSE"),
        ("leadership_ask", "TEXT", "TEXT"),
        ("sheet_timeline", "TEXT", "TEXT"),
        ("external_ref", "TEXT", "TEXT"),
        ("updated_at", "TEXT", "TEXT"),
        ("imported_at", "TEXT", "TEXT"),
    ])

    # 5. Activities / timeline entries
    _add_columns(conn, dialect, "touchpoints", [
        ("sama_side", "TEXT", "TEXT"),
        ("their_side", "TEXT", "TEXT"),
        ("source", "TEXT", "TEXT"),
        ("external_ref", "TEXT", "TEXT"),
    ])

    # 6. Contributions ledger: one row per donation / tranche / volunteering drive
    if pg:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS contributions (
                id TEXT PRIMARY KEY,
                deal_id TEXT NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
                company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
                contribution_type TEXT NOT NULL,
                description TEXT,
                quantity INTEGER,
                amount NUMERIC,
                volunteer_hours NUMERIC,
                received_on TEXT NOT NULL,
                location TEXT,
                programme TEXT,
                acknowledgement_sent BOOLEAN DEFAULT FALSE,
                receipt_ref TEXT,
                source TEXT DEFAULT 'Manual',
                external_ref TEXT,
                recorded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
                created_at TIMESTAMPTZ DEFAULT NOW()
            )
        """)
    else:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS contributions (
                id TEXT PRIMARY KEY,
                deal_id TEXT NOT NULL,
                company_id TEXT,
                contribution_type TEXT NOT NULL,
                description TEXT,
                quantity INTEGER,
                amount REAL,
                volunteer_hours REAL,
                received_on TEXT NOT NULL,
                location TEXT,
                programme TEXT,
                acknowledgement_sent BOOLEAN DEFAULT 0,
                receipt_ref TEXT,
                source TEXT DEFAULT 'Manual',
                external_ref TEXT,
                recorded_by TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (deal_id) REFERENCES deals(id) ON DELETE CASCADE,
                FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE SET NULL,
                FOREIGN KEY (recorded_by) REFERENCES users(id) ON DELETE SET NULL
            )
        """)

    # 7. Import / sync run log
    if pg:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS sync_runs (
                id TEXT PRIMARY KEY,
                source TEXT NOT NULL,
                status TEXT NOT NULL,
                summary JSONB,
                run_by TEXT,
                started_at TIMESTAMPTZ DEFAULT NOW()
            )
        """)
    else:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS sync_runs (
                id TEXT PRIMARY KEY,
                source TEXT NOT NULL,
                status TEXT NOT NULL,
                summary TEXT,
                run_by TEXT,
                started_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        """)

    # 8. NGO-language pipeline names and stages for all three pipelines (upsert by id)
    for pid, pname, pdesc in [
        ("corporate", "Corporate Outreach", "CSR funds, laptop/device donations and employee volunteering"),
        ("ngo", "NGO Implementation Partners", "Grassroots co-delivery partners, community organisations and MoUs"),
        ("grants", "Grants / Fundraising / Fellowships", "Foundations, institutional grant cycles and fellowship applications"),
    ]:
        conn.execute("UPDATE pipelines SET name = ?, description = ? WHERE id = ?", (pname, pdesc, pid))
    existing_pipes = {r["id"] for r in conn.execute("SELECT id FROM pipelines").fetchall()}
    for (sid, pipe, name, color, prob, order, stype, group, milestone) in STAGE_DEFS:
        if pipe not in existing_pipes:
            continue
        found = conn.execute("SELECT id FROM stages WHERE id = ?", (sid,)).fetchone()
        if found:
            conn.execute(
                "UPDATE stages SET pipeline_id = ?, name = ?, color = ?, probability = ?, stage_order = ?, stage_type = ?, master_group = ?, milestone = ? WHERE id = ?",
                (pipe, name, color, prob, order, stype, group, milestone, sid),
            )
        else:
            conn.execute(
                "INSERT INTO stages (id, pipeline_id, name, color, probability, stage_order, stage_type, master_group, milestone) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (sid, pipe, name, color, prob, order, stype, group, milestone),
            )

    # 9. Move records off the old corporate "temperature" stages; keep the temperature as its own field
    for old_id, (new_id, temperature) in LEGACY_STAGE_MAP.items():
        if not conn.execute("SELECT id FROM stages WHERE id = ?", (new_id,)).fetchone():
            continue
        if temperature:
            conn.execute(
                "UPDATE deals SET temperature = ? WHERE stage_id = ? AND (temperature IS NULL OR temperature = '')",
                (temperature, old_id),
            )
        conn.execute("UPDATE deals SET stage_id = ? WHERE stage_id = ?", (new_id, old_id))
        conn.execute("DELETE FROM stages WHERE id = ?", (old_id,))

    # Custom stages created by the team keep working; give them a master-view group from their type
    conn.execute("UPDATE stages SET master_group = 5 WHERE master_group IS NULL AND stage_type = 'won'")
    conn.execute("UPDATE stages SET master_group = 7 WHERE master_group IS NULL AND stage_type IN ('lost', 'parked')")
    conn.execute("UPDATE stages SET master_group = 3 WHERE master_group IS NULL")

    # 10. Backfill contribution_types from the old single donation_type field
    legacy_type_map = {
        "csr funds": ["CSR funds"],
        "laptops": ["Laptops & devices"],
        "laptops & hardware devices": ["Laptops & devices"],
        "both": ["Laptops & devices", "CSR funds"],
        "both (csr funds + laptops)": ["Laptops & devices", "CSR funds"],
        "employee volunteering / mentorship": ["Employee volunteering"],
        "pro bono / in-kind support": ["Pro bono services"],
    }
    rows = conn.execute("SELECT id, donation_type, contribution_types FROM deals").fetchall()
    for r in rows:
        ct = r.get("contribution_types")
        if isinstance(ct, str):
            try:
                ct = json.loads(ct)
            except Exception:
                ct = []
        if ct:
            continue
        mapped = legacy_type_map.get((r.get("donation_type") or "").strip().lower())
        if mapped:
            conn.execute("UPDATE deals SET contribution_types = ? WHERE id = ?", (json.dumps(mapped), r["id"]))

    # 11. Indexes for the hot query paths
    for ddl in [
        "CREATE INDEX IF NOT EXISTS idx_deals_pipeline ON deals(pipeline_id)",
        "CREATE INDEX IF NOT EXISTS idx_deals_stage ON deals(stage_id)",
        "CREATE INDEX IF NOT EXISTS idx_deals_owner ON deals(owner_id)",
        "CREATE INDEX IF NOT EXISTS idx_deals_company ON deals(company_id)",
        "CREATE INDEX IF NOT EXISTS idx_deals_external_ref ON deals(external_ref)",
        "CREATE INDEX IF NOT EXISTS idx_contacts_company ON contacts(company_id)",
        "CREATE INDEX IF NOT EXISTS idx_contacts_email ON contacts(email)",
        "CREATE INDEX IF NOT EXISTS idx_touchpoints_deal ON touchpoints(deal_id)",
        "CREATE INDEX IF NOT EXISTS idx_touchpoints_contact ON touchpoints(contact_id)",
        "CREATE INDEX IF NOT EXISTS idx_touchpoints_external_ref ON touchpoints(external_ref)",
        "CREATE INDEX IF NOT EXISTS idx_tasks_related ON tasks(related_id)",
        "CREATE INDEX IF NOT EXISTS idx_tasks_owner_due ON tasks(owner_id, due_at)",
        "CREATE INDEX IF NOT EXISTS idx_contributions_deal ON contributions(deal_id)",
        "CREATE INDEX IF NOT EXISTS idx_notes_related ON notes(related_type, related_id)",
        "CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity_id)",
    ]:
        conn.execute(ddl)

    # 12. Stock photos were used as avatars for real team members; show initials instead.
    conn.execute("UPDATE users SET avatar = NULL WHERE avatar LIKE '%unsplash.com%'")


# ---------------------------------------------------------------- migration 2
def _m002_dynamic_and_lossless(conn, dialect):
    """
    - lookups / app_settings tables: every list the UI shows is editable by admins (no hardcoded vocab)
    - sheet_rows: every original row of the outreach workbooks, kept verbatim (lossless import + audit)
    - fields the sheets carry that the CRM did not store yet
    """
    import uuid
    from .constants import LOOKUP_SEED, PROGRAMME_SEED, SETTINGS_SEED
    pg = dialect == "pg"
    jtype = "JSONB" if pg else "TEXT"
    ts = "TIMESTAMPTZ DEFAULT NOW()" if pg else "DATETIME DEFAULT CURRENT_TIMESTAMP"
    btrue = "BOOLEAN DEFAULT TRUE" if pg else "BOOLEAN DEFAULT 1"

    conn.execute(f"""
        CREATE TABLE IF NOT EXISTS lookups (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            value TEXT NOT NULL,
            color TEXT,
            sort_order INTEGER DEFAULT 0,
            is_active {btrue},
            meta {jtype},
            created_at {ts}
        )
    """)
    conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_lookups_kind_value ON lookups(kind, value)")
    conn.execute(f"""
        CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value {jtype},
            updated_by TEXT,
            updated_at {ts}
        )
    """)
    conn.execute(f"""
        CREATE TABLE IF NOT EXISTS sheet_rows (
            id TEXT PRIMARY KEY,
            workbook TEXT NOT NULL,
            tab TEXT NOT NULL,
            row_number INTEGER,
            company_name TEXT,
            owner_label TEXT,
            company_id TEXT,
            deal_id TEXT,
            data {jtype},
            imported_at TEXT
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_sheet_rows_deal ON sheet_rows(deal_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_sheet_rows_company ON sheet_rows(company_id)")

    _add_columns(conn, dialect, "deals", [
        ("sheet_stage", "TEXT", "TEXT"),             # stage exactly as written in the sheet (Hot, Parked...)
        ("meetings_summary", "TEXT", "TEXT"),        # "Meetings & calls held"
        ("lead_source", "TEXT", "TEXT"),             # sheet "Source" (Tracker + WhatsApp, ...)
        ("track", "TEXT", "TEXT"),                   # tracker "Track" (Corporate CSR, University...)
        ("outreach_channel", "TEXT", "TEXT"),        # tracker "Channel"
        ("owner_label", "TEXT", "TEXT"),             # owner text when it is not a CRM user ("(to confirm)")
        ("contacts_raw", "TEXT", "TEXT"),            # "Their contacts" exactly as written
        ("collaborators", "TEXT DEFAULT '[]'", "JSONB DEFAULT '[]'::jsonb"),  # other team members on it
    ])
    _add_columns(conn, dialect, "contacts", [("notes", "TEXT", "TEXT")])
    _add_columns(conn, dialect, "companies", [("also_known_as", "TEXT", "TEXT")])  # other spellings, e.g. "Eternal (Zomato)"
    _add_columns(conn, dialect, "users", [
        ("aliases", "TEXT", "TEXT"),                 # other names used in sheets, e.g. "Aritro, Aritra"
        ("is_active", btrue, btrue),
    ])
    _add_columns(conn, dialect, "pipelines", [
        ("sort_order", "INTEGER DEFAULT 0", "INTEGER DEFAULT 0"),
        ("record_label", "TEXT", "TEXT"),            # what one record is called: Partnership / Application...
        ("color", "TEXT", "TEXT"),
    ])
    _add_columns(conn, dialect, "products", [
        ("is_active", btrue, btrue),
        ("keywords", "TEXT", "TEXT"),                # extra words that mean this programme in free text
    ])

    # Seed lookups (only values not present yet; admins own them afterwards)
    order = {}
    for kind, value, color, meta in LOOKUP_SEED:
        order[kind] = order.get(kind, 0) + 1
        if conn.execute("SELECT id FROM lookups WHERE kind = ? AND value = ?", (kind, value)).fetchone():
            continue
        conn.execute("INSERT INTO lookups (id, kind, value, color, sort_order, is_active, meta) VALUES (?, ?, ?, ?, ?, ?, ?)",
                     (f"lk_{uuid.uuid4().hex[:10]}", kind, value, color, order[kind] * 10, True, json.dumps(meta or {})))
    for key, value in SETTINGS_SEED.items():
        if not conn.execute("SELECT key FROM app_settings WHERE key = ?", (key,)).fetchone():
            conn.execute("INSERT INTO app_settings (key, value) VALUES (?, ?)", (key, json.dumps(value)))
    existing_names = {(r["name"] or "").strip().lower() for r in conn.execute("SELECT name FROM products").fetchall()}
    for name, desc in PROGRAMME_SEED:
        if name.lower() not in existing_names:
            conn.execute("INSERT INTO products (id, name, price, description, is_active) VALUES (?, ?, 0, ?, ?)",
                         (f"prd_{uuid.uuid4().hex[:6]}", name, desc, True))

    # Pipelines: order + label
    for i, (pid, label, color) in enumerate([("corporate", "Partnership", "#2563eb"), ("ngo", "Partner", "#059669"), ("grants", "Application", "#7c3aed")]):
        conn.execute("UPDATE pipelines SET sort_order = ?, record_label = COALESCE(record_label, ?), color = COALESCE(color, ?) WHERE id = ?",
                     ((i + 1) * 10, label, color, pid))

    # Known sheet spellings of team names
    conn.execute("UPDATE users SET aliases = 'Aritro, Aritra' WHERE id = 'u_aritra' AND (aliases IS NULL OR aliases = '')")
    conn.execute("UPDATE users SET is_active = ? WHERE is_active IS NULL", (True,))


def _m003_canonical_channels(conn, dialect):
    """Store each partnership's outreach channel in one spelling, and fill it in where the sheet
    only recorded the channel on the contact (e.g. contact source "Google Sheet (LinkedIn)")."""
    from .services import channel_service as chs
    from .services import lookup_service as lk
    lists = (chs.channel_vocabulary(conn), lk.values(conn, "channel"))
    rows = conn.execute("""
        SELECT d.id, d.outreach_channel, ct.source AS contact_source
        FROM deals d LEFT JOIN contacts ct ON ct.id = d.contact_id
    """).fetchall()
    for r in rows:
        current = r["outreach_channel"]
        new = chs.canonical_for_record(conn, current, lists) if current else chs.canonical_for_record(conn, r["contact_source"], lists)
        if new != current and (new or current is None):
            conn.execute("UPDATE deals SET outreach_channel = ? WHERE id = ?", (new, r["id"]))


def _m004_meeting_held_milestone(conn, dialect):
    """Mark each pipeline's meeting stage, so logging a held meeting moves records there.
    Admins can change or clear this per stage in Settings → Pipelines."""
    stages = conn.execute("SELECT id, pipeline_id, name, stage_type FROM stages WHERE milestone IS NULL").fetchall()
    taken = {r["pipeline_id"] for r in conn.execute("SELECT pipeline_id FROM stages WHERE milestone = 'meeting_held'").fetchall()}
    for st in stages:
        name = (st["name"] or "").strip().lower()
        if st["pipeline_id"] in taken or st["stage_type"] != "open":
            continue
        if name in ("meeting held", "meeting done", "intro call", "intro call held", "first meeting"):
            conn.execute("UPDATE stages SET milestone = 'meeting_held' WHERE id = ?", (st["id"],))
            taken.add(st["pipeline_id"])


# ---------------------------------------------------------------- migration 5
# Hardening for production. Nothing is deleted or rewritten: rules that existing data might not meet
# are added for NEW writes only (Postgres "NOT VALID") and then checked; if old rows don't pass, the
# rule stays in force for new data and the health check (backend/db_health_check.py) lists it.

def _pg_try(conn, name, sql):
    """Run one statement inside a savepoint; a failure is logged and skipped, never fatal."""
    conn.execute(f"SAVEPOINT {name}")
    try:
        conn.execute(sql)
        conn.execute(f"RELEASE SAVEPOINT {name}")
        return True
    except Exception as e:
        conn.execute(f"ROLLBACK TO SAVEPOINT {name}")
        conn.execute(f"RELEASE SAVEPOINT {name}")
        logger.warning(f"migration 005: {name} skipped: {str(e).splitlines()[0]}")
        return False


def _pg_constraint(conn, table, name, definition):
    """Add a constraint for new writes, then try to validate it against existing rows."""
    exists = conn.execute("SELECT 1 FROM pg_constraint WHERE conname = ?", (name,)).fetchone()
    if not exists and not _pg_try(conn, f"sp_{name}", f"ALTER TABLE {table} ADD CONSTRAINT {name} {definition} NOT VALID"):
        return
    _pg_try(conn, f"spv_{name}", f"ALTER TABLE {table} VALIDATE CONSTRAINT {name}")


# Text columns that hold dates. They stay TEXT (the app reads them as 'YYYY-MM-DD' strings everywhere),
# and the database now refuses anything that is not a real date.
_DATE_COLUMNS = [
    ("deals", "closing_date"), ("deals", "next_step_due"), ("deals", "first_contact_at"), ("deals", "last_activity_at"),
    ("deals", "updated_at"), ("deals", "imported_at"), ("tasks", "due_at"), ("tasks", "reminder_at"),
    ("contributions", "received_on"), ("contacts", "last_contacted"), ("sheet_rows", "imported_at"),
]

# Columns used to join or filter that had no index
_INDEXES = [
    ("idx_stages_pipeline", "stages", "pipeline_id"), ("idx_deals_contact", "deals", "contact_id"),
    ("idx_companies_owner", "companies", "owner_id"), ("idx_contacts_owner", "contacts", "owner_id"),
    ("idx_contributions_company", "contributions", "company_id"), ("idx_contributions_received", "contributions", "received_on"),
    ("idx_touchpoints_user", "touchpoints", "user_id"), ("idx_touchpoints_occurred", "touchpoints", "occurred_at"),
    ("idx_tasks_status_due", "tasks", "status, due_at"), ("idx_emails_deal", "emails", "deal_id"),
    ("idx_emails_company", "emails", "company_id"), ("idx_emails_contact", "emails", "contact_id"),
    ("idx_emails_owner", "emails", "owner_id"), ("idx_documents_deal", "documents", "deal_id"),
    ("idx_documents_company", "documents", "company_id"), ("idx_documents_contact", "documents", "contact_id"),
    ("idx_audit_at", "audit_log", "at"), ("idx_deals_last_activity", "deals", "last_activity_at"),
]

# Kept for compatibility, not used by the CRM; documented in the database itself (Postgres comments).
_LEGACY = {
    "TABLE calls": "Legacy (pre-2026 app). Not used by the CRM; calls are touchpoints.",
    "TABLE notes": "Legacy. Not used by the CRM; notes are touchpoints with channel 'Note'.",
    "TABLE templates": "Legacy. Not used by the CRM.",
    "TABLE tracker_sync_log": "Used only by the SamaTracker sync (TRACKER_DATABASE_URL).",
    "COLUMN deals.amount": "Legacy expected value. Contributions are recorded in the contributions table.",
    "COLUMN deals.currency": "Legacy. See contributions.amount (INR).",
    "COLUMN deals.probability": "Legacy. Derived from the stage; not used in reports.",
    "COLUMN deals.tags": "Legacy. Programmes are in deals.programmes.",
    "COLUMN deals.donation_type": "Derived label of contribution_types, kept for older integrations. Source of truth: contribution_types.",
    "COLUMN deals.sheet_timeline": "Copy of the sheet's timeline text as imported. The timeline itself is the touchpoints table.",
    "COLUMN documents.content_b64": "Avoid for new uploads: store files in Supabase Storage and keep only file_url here.",
}


_SERVER_POLICY = "sama_crm_server_only"
_SERVER_ONLY = "current_user NOT IN ('anon', 'authenticated')"
_EXPECTED_RULES = len(_DATE_COLUMNS) + 6 + 3   # date checks + other checks + foreign keys added by migration 005


def _m005_production_hardening(conn, dialect):
    tables = [r["name"] for r in conn.execute(
        "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'"
        if dialect == "pg" else "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").fetchall()]

    # 1. Indexes (both databases)
    for name, table, cols in _INDEXES:
        if table in tables:
            if dialect == "pg":
                _pg_try(conn, f"sp_{name}", f"CREATE INDEX IF NOT EXISTS {name} ON {table} ({cols})")
            else:
                conn.execute(f"CREATE INDEX IF NOT EXISTS {name} ON {table} ({cols})")

    if dialect != "pg":
        # SQLite (local development) cannot add constraints to existing tables; the app validates instead.
        return

    # 2. Dates must be real dates (YYYY-MM-DD, optionally followed by a time)
    for table, col in _DATE_COLUMNS:
        if table in tables:
            _pg_constraint(conn, table, f"ck_{table}_{col}_date",
                           f"CHECK ({col} IS NULL OR {col} = '' OR ({col} ~ '^[0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}' AND LEFT({col}, 10)::date IS NOT NULL))")

    # 3. Rules the app already follows, now guaranteed by the database
    _pg_constraint(conn, "touchpoints", "ck_touchpoints_occurred_at", "CHECK (occurred_at IS NOT NULL)")
    _pg_constraint(conn, "contributions", "ck_contributions_non_negative",
                   "CHECK (COALESCE(quantity, 0) >= 0 AND COALESCE(amount, 0) >= 0 AND COALESCE(volunteer_hours, 0) >= 0)")
    _pg_constraint(conn, "deals", "ck_deals_title_not_blank", "CHECK (LENGTH(TRIM(title)) > 0)")
    _pg_constraint(conn, "companies", "ck_companies_name_not_blank", "CHECK (LENGTH(TRIM(name)) > 0)")
    _pg_constraint(conn, "users", "ck_users_role", "CHECK (role IN ('Admin', 'Member'))")
    _pg_constraint(conn, "lookups", "ck_lookups_value_not_blank", "CHECK (LENGTH(TRIM(value)) > 0)")
    # sheet rows belong to their record / organisation
    _pg_constraint(conn, "sheet_rows", "fk_sheet_rows_deal", "FOREIGN KEY (deal_id) REFERENCES deals(id) ON DELETE CASCADE")
    _pg_constraint(conn, "sheet_rows", "fk_sheet_rows_company", "FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE SET NULL")
    _pg_constraint(conn, "audit_log", "fk_audit_log_user", "FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL")
    # One organisation per name (case and spaces ignored). Skipped, and reported by the health check,
    # if the database already has duplicates; merge them first.
    _pg_try(conn, "sp_uq_companies_name", "CREATE UNIQUE INDEX IF NOT EXISTS uq_companies_name ON companies (LOWER(TRIM(name)))")

    # 4. Row-level security. Supabase's public REST API (anon / authenticated keys) can no longer read or write
    #    any table. The CRM's server connection is the table owner, which RLS does not restrict, so the app
    #    is unaffected. Only tables this connection owns are changed, and only if it can bypass RLS.
    me = conn.execute("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user").fetchone()
    can_bypass = bool(me and (me["rolsuper"] or me["rolbypassrls"]))
    owned = {r["relname"] for r in conn.execute(
        "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
        "WHERE n.nspname = 'public' AND c.relkind = 'r' AND pg_get_userbyid(c.relowner) = current_user").fetchall()}
    # Every server-side role keeps full access through one explicit policy; only Supabase's public API roles
    # (anon = no login, authenticated = Supabase Auth users) are refused. The CRM does not use either.
    have_policy = {r["tablename"] for r in conn.execute(
        "SELECT tablename FROM pg_policies WHERE schemaname = 'public' AND policyname = ?", (_SERVER_POLICY,)).fetchall()}
    for t in tables:
        if t in owned or can_bypass:
            if t not in have_policy:
                _pg_try(conn, f"sp_pol_{t}",
                        f"CREATE POLICY {_SERVER_POLICY} ON {t} AS PERMISSIVE FOR ALL TO PUBLIC "
                        f"USING ({_SERVER_ONLY}) WITH CHECK ({_SERVER_ONLY})")
            _pg_try(conn, f"sp_rls_{t}", f"ALTER TABLE {t} ENABLE ROW LEVEL SECURITY")

    # 5. Document legacy tables / columns in the database (no data removed)
    for target, text in _LEGACY.items():
        kind, obj = target.split(" ", 1)
        tbl = obj.split(".")[0]
        if tbl in tables:
            _pg_try(conn, f"sp_c_{obj.replace('.', '_')}", "COMMENT ON " + kind + " " + obj + " IS '" + text.replace("'", "''") + "'")



def retry_pending_rules(conn, dialect):
    """At start-up: finish migration 005 where it could not complete before, e.g. older rows broke a rule
    (fixed since) or the database user did not own the tables (owner connection used since).
    Costs one query when nothing is pending."""
    if dialect != "pg":
        return
    row = conn.execute("""
        SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '005_production_hardening') AS applied,
               (SELECT COUNT(*) FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND NOT convalidated
                  AND (conname LIKE 'ck\\_%' OR conname LIKE 'fk\\_%')) AS not_validated,
               (SELECT COUNT(*) FROM pg_constraint WHERE connamespace = 'public'::regnamespace
                  AND (conname LIKE 'ck\\_%' OR conname LIKE 'fk\\_%')) AS rules,
               EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_companies_name') AS uq,
               (SELECT COUNT(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity
                    AND pg_get_userbyid(c.relowner) = current_user) AS owned_without_rls,
               (SELECT COUNT(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = 'public' AND c.relkind = 'r' AND pg_get_userbyid(c.relowner) = current_user) AS owned,
               (SELECT COUNT(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = 'public' AND c.relkind = 'r' AND pg_get_userbyid(c.relowner) = current_user
                    AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname
                                    AND p.policyname = 'sama_crm_server_only')) AS owned_without_policy
    """).fetchone()
    if not row or not row["applied"]:
        return
    if not row["owned"]:
        return   # this connection cannot change the tables; the health check explains what to do
    if row["rules"] < _EXPECTED_RULES or row["owned_without_rls"] or row["owned_without_policy"]:
        _m005_production_hardening(conn, dialect)   # idempotent: adds only what is missing
        return
    if row["not_validated"] or not row["uq"]:
        for r in conn.execute("""SELECT conrelid::regclass::text AS tbl, conname FROM pg_constraint
                                 WHERE connamespace = 'public'::regnamespace AND NOT convalidated
                                   AND (conname LIKE 'ck\\_%' OR conname LIKE 'fk\\_%')""").fetchall():
            _pg_try(conn, f"spr_{r['conname']}", f"ALTER TABLE {r['tbl']} VALIDATE CONSTRAINT {r['conname']}")
        if not row["uq"]:
            _pg_try(conn, "spr_uq_companies_name", "CREATE UNIQUE INDEX IF NOT EXISTS uq_companies_name ON companies (LOWER(TRIM(name)))")



# ---------------------------------------------------------------- migration 6
_CONTACT_EMAIL_RULE = ("CREATE UNIQUE INDEX IF NOT EXISTS uq_contacts_email ON contacts (LOWER(TRIM(email))) "
                       "WHERE email IS NOT NULL AND TRIM(email) <> ''")


def _ensure_contact_email_rule(conn, dialect) -> bool:
    """One contact per email address (blank emails allowed). If contacts still share an email, the rule waits:
    merge them in Contacts → Review duplicates and it is added at the next start-up."""
    if dialect == "pg":
        exists = conn.execute("SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_contacts_email'").fetchone()
        if exists:
            return True
        owns = conn.execute("SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' "
                            "AND c.relname = 'contacts' AND pg_get_userbyid(c.relowner) = current_user").fetchone()
        dup = conn.execute("SELECT 1 FROM contacts WHERE email IS NOT NULL AND TRIM(email) <> '' "
                           "GROUP BY LOWER(TRIM(email)) HAVING COUNT(*) > 1 LIMIT 1").fetchone()
        if not owns or dup:
            return False   # the health check explains why (owner connection needed / duplicates to merge)
        return _pg_try(conn, "sp_uq_contacts_email", _CONTACT_EMAIL_RULE)
    exists = conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'uq_contacts_email'").fetchone()
    if exists:
        return True
    dup = conn.execute("SELECT 1 FROM contacts WHERE email IS NOT NULL AND TRIM(email) <> '' "
                       "GROUP BY LOWER(TRIM(email)) HAVING COUNT(*) > 1 LIMIT 1").fetchone()
    if dup:
        logger.warning("migration 006: contacts share an email; one-contact-per-email waits until they are merged")
        return False
    conn.execute(_CONTACT_EMAIL_RULE)
    return True


def _m006_unique_contact_email(conn, dialect):
    _ensure_contact_email_rule(conn, dialect)


# ---------------------------------------------------------------- migration 7
def _m007_undated_meetings(conn, dialect):
    """Meetings the sheet lists without a date are kept on their records but flagged, so date-based
    reports don't count them on a made-up day. The next sheet import sets the flag on existing rows."""
    _add_columns(conn, dialect, "touchpoints", [("date_unknown", "BOOLEAN DEFAULT 0", "BOOLEAN DEFAULT FALSE")])
    if dialect == "pg":
        _pg_try(conn, "sp_cmt_date_unknown", "COMMENT ON COLUMN touchpoints.date_unknown IS "
                "'TRUE when the source gave no date: shown as \"date not recorded\" and left out of date-based reports.'")


MIGRATIONS = [
    ("001_ngo_partnership_model", _m001_ngo_model),
    ("002_dynamic_lookups_and_lossless_sheets", _m002_dynamic_and_lossless),
    ("003_canonical_outreach_channels", _m003_canonical_channels),
    ("004_meeting_held_milestone", _m004_meeting_held_milestone),
    ("005_production_hardening", _m005_production_hardening),
    ("006_unique_contact_email", _m006_unique_contact_email),
    ("007_undated_meetings", _m007_undated_meetings),
]


def run_migrations(conn, dialect):
    if dialect == "pg":
        conn.execute("""
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version TEXT PRIMARY KEY,
                applied_at TIMESTAMPTZ DEFAULT NOW()
            )
        """)
        # Serialise concurrent cold starts (e.g. several serverless instances)
        conn.execute("LOCK TABLE schema_migrations IN EXCLUSIVE MODE")
    else:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version TEXT PRIMARY KEY,
                applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )
        """)
    applied = {r["version"] for r in conn.execute("SELECT version FROM schema_migrations").fetchall()}
    pending_versions = [v for v, _ in MIGRATIONS if v not in applied]
    for version, fn in MIGRATIONS:
        if version in applied:
            continue
        logger.info(f"Applying migration {version}")
        fn(conn, dialect)
        conn.execute("INSERT INTO schema_migrations (version) VALUES (?)", (version,))
        if dialect == "sqlite":
            conn.commit()
    if not pending_versions:
        retry_pending_rules(conn, dialect)
        _ensure_contact_email_rule(conn, dialect)   # one cheap check; adds the rule once duplicates are merged
