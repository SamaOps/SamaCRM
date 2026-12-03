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


MIGRATIONS = [
    ("001_ngo_partnership_model", _m001_ngo_model),
    ("002_dynamic_lookups_and_lossless_sheets", _m002_dynamic_and_lossless),
    ("003_canonical_outreach_channels", _m003_canonical_channels),
    ("004_meeting_held_milestone", _m004_meeting_held_milestone),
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
    for version, fn in MIGRATIONS:
        if version in applied:
            continue
        logger.info(f"Applying migration {version}")
        fn(conn, dialect)
        conn.execute("INSERT INTO schema_migrations (version) VALUES (?)", (version,))
        if dialect == "sqlite":
            conn.commit()
