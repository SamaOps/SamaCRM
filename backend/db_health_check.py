"""
Read-only health check of the CRM database (Supabase Postgres or local SQLite).

    cd backend
    python3 db_health_check.py            # uses DATABASE_URL from .env (or DB_PATH for SQLite)

It only runs SELECT queries, and on Postgres the session is opened READ ONLY, so it cannot change
anything. It reports: row counts, sheet coverage, integrity, duplicates, date formats, values that
are not in Settings lists, completeness, and (Postgres) row-level security.
"""
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    from dotenv import load_dotenv  # optional
    load_dotenv(Path(__file__).resolve().parent / ".env")
except Exception:
    pass

from app.config import settings  # noqa: E402

PG = bool(settings.DATABASE_URL)
ISO = "~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'" if PG else "GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'"
EMPTY_LIST = "'[]'::jsonb" if PG else "'[]'"


def connect():
    if PG:
        import psycopg2
        from psycopg2.extras import RealDictCursor
        conn = psycopg2.connect(settings.DATABASE_URL, cursor_factory=RealDictCursor)
        conn.set_session(readonly=True, autocommit=True)
        return conn
    import sqlite3
    uri = f"file:{settings.DB_PATH}?mode=ro"
    from app.database import dict_factory  # same row format as the app (JSON columns decoded)
    conn = sqlite3.connect(uri, uri=True)
    conn.row_factory = dict_factory
    return conn


def one(conn, sql):
    cur = conn.cursor()
    cur.execute(sql)
    row = cur.fetchone()
    return list(dict(row).values())[0] if row is not None else None


CHECKS = [
    # (section, label, sql, expected) expected: 0 = should be zero, None = information only
    ("Integrity", "records whose stage belongs to another pipeline",
     "SELECT COUNT(*) FROM deals d JOIN stages s ON s.id = d.stage_id WHERE s.pipeline_id <> d.pipeline_id", 0),
    ("Integrity", "records with a missing stage",
     "SELECT COUNT(*) FROM deals d LEFT JOIN stages s ON s.id = d.stage_id WHERE s.id IS NULL", 0),
    ("Integrity", "records with an unknown owner",
     "SELECT COUNT(*) FROM deals d WHERE d.owner_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = d.owner_id)", 0),
    ("Integrity", "records pointing to a missing organisation",
     "SELECT COUNT(*) FROM deals d WHERE d.company_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM companies c WHERE c.id = d.company_id)", 0),
    ("Integrity", "activity linked to nothing",
     "SELECT COUNT(*) FROM touchpoints WHERE deal_id IS NULL AND contact_id IS NULL", 0),
    ("Integrity", "tasks pointing to a deleted record",
     "SELECT COUNT(*) FROM tasks t WHERE t.related_type = 'deal' AND NOT EXISTS (SELECT 1 FROM deals d WHERE d.id = t.related_id)", 0),
    ("Integrity", "sheet rows pointing to a deleted record",
     "SELECT COUNT(*) FROM sheet_rows r WHERE r.deal_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM deals d WHERE d.id = r.deal_id)", 0),
    ("Duplicates", "organisations with the same name",
     "SELECT COUNT(*) FROM (SELECT LOWER(TRIM(name)) n FROM companies GROUP BY LOWER(TRIM(name)) HAVING COUNT(*) > 1) x", 0),
    ("Duplicates", "emails used by more than one contact (merge in Contacts → Review duplicates)",
     "SELECT COUNT(*) FROM (SELECT LOWER(TRIM(email)) e FROM contacts WHERE COALESCE(TRIM(email), '') <> '' GROUP BY LOWER(TRIM(email)) HAVING COUNT(*) > 1) x", 0),
    ("Duplicates", "organisations with 2+ records in the same pipeline (fine if they are separate initiatives)",
     "SELECT COUNT(*) FROM (SELECT company_id, pipeline_id FROM deals GROUP BY company_id, pipeline_id HAVING COUNT(*) > 1) x", None),
    ("Dates", "closing / target dates not YYYY-MM-DD",
     f"SELECT COUNT(*) FROM deals WHERE COALESCE(closing_date, '') <> '' AND NOT (closing_date {ISO})", 0),
    ("Dates", "next-step dates not YYYY-MM-DD",
     f"SELECT COUNT(*) FROM deals WHERE COALESCE(next_step_due, '') <> '' AND NOT (next_step_due {ISO})", 0),
    ("Dates", "last-activity dates not YYYY-MM-DD",
     f"SELECT COUNT(*) FROM deals WHERE COALESCE(last_activity_at, '') <> '' AND NOT (last_activity_at {ISO})", 0),
    ("Dates", "task due dates not YYYY-MM-DD",
     f"SELECT COUNT(*) FROM tasks WHERE NOT (due_at {ISO})", 0),
    ("Dates", "contribution dates not YYYY-MM-DD",
     f"SELECT COUNT(*) FROM contributions WHERE NOT (received_on {ISO})", 0),
    ("Dates", "activity with no date",
     "SELECT COUNT(*) FROM touchpoints WHERE occurred_at IS NULL", 0),
    ("Integrity", "contributions with a negative quantity, amount or hours",
     "SELECT COUNT(*) FROM contributions WHERE COALESCE(quantity, 0) < 0 OR COALESCE(amount, 0) < 0 OR COALESCE(volunteer_hours, 0) < 0", 0),
    ("Settings lists", "temperatures not in Settings",
     "SELECT COUNT(*) FROM deals WHERE temperature IS NOT NULL AND temperature NOT IN (SELECT value FROM lookups WHERE kind = 'temperature')", 0),
    ("Settings lists", "priorities not in Settings",
     "SELECT COUNT(*) FROM deals WHERE priority IS NOT NULL AND priority NOT IN (SELECT value FROM lookups WHERE kind = 'priority')", 0),
    ("Settings lists", "outreach channels not in Settings",
     "SELECT COUNT(*) FROM deals WHERE outreach_channel IS NOT NULL AND outreach_channel NOT IN (SELECT value FROM lookups WHERE kind = 'channel')", 0),
    ("Settings lists", "contributions with a type not in Settings",
     "SELECT COUNT(*) FROM contributions WHERE contribution_type NOT IN (SELECT value FROM lookups WHERE kind = 'contribution_type')", 0),
    ("Completeness", "records without an owner (shown as 'to confirm')", "SELECT COUNT(*) FROM deals WHERE owner_id IS NULL", None),
    ("Completeness", "records without a primary contact", "SELECT COUNT(*) FROM deals WHERE contact_id IS NULL", None),
    ("Completeness", "records with no contribution type",
     f"SELECT COUNT(*) FROM deals WHERE contribution_types IS NULL OR contribution_types = {EMPTY_LIST}", None),
    ("Completeness", "contacts with no email and no phone",
     "SELECT COUNT(*) FROM contacts WHERE COALESCE(email, '') = '' AND COALESCE(phone, '') = ''", None),
    ("Completeness", "partners with no contribution recorded",
     "SELECT COUNT(*) FROM deals d JOIN stages s ON s.id = d.stage_id WHERE s.milestone IN ('first_contribution', 'repeat_contribution') "
     "AND NOT EXISTS (SELECT 1 FROM contributions c WHERE c.deal_id = d.id)", None),
]

COUNTS = ["users", "pipelines", "stages", "companies", "contacts", "deals", "touchpoints", "tasks", "contributions",
          "lookups", "app_settings", "products", "sheet_rows", "audit_log", "emails", "schema_migrations"]


def main():
    conn = connect()
    print(f"Database: {'Postgres (read-only session)' if PG else 'SQLite (read-only)'}\n")
    print("Row counts")
    for t in COUNTS:
        try:
            print(f"  {t:<18} {one(conn, f'SELECT COUNT(*) FROM {t}')}")
        except Exception as e:
            print(f"  {t:<18} (missing: {str(e).splitlines()[0]})")
    try:
        cur = conn.cursor()
        cur.execute("SELECT version FROM schema_migrations ORDER BY version")
        print("  migrations applied:", ", ".join(dict(r)["version"] for r in cur.fetchall()))
    except Exception:
        pass

    problems = 0
    section = None
    for sec, label, sql, expected in CHECKS:
        if sec != section:
            print(f"\n{sec}")
            section = sec
        try:
            n = one(conn, sql)
        except Exception as e:
            print(f"  ?    {label}: could not check ({str(e).splitlines()[0]})")
            continue
        if expected is None:
            print(f"  info {label}: {n}")
        else:
            ok = n == expected
            problems += 0 if ok else 1
            print(f"  {'OK  ' if ok else 'FIX '} {label}: {n}")

    # Details for duplicate contacts (same email on more than one contact row)
    try:
        cur = conn.cursor()
        cur.execute("""
            SELECT LOWER(TRIM(c.email)) AS email, c.id, c.first_name, c.last_name, c.source, co.name AS org,
                   (SELECT COUNT(*) FROM deals d WHERE d.contact_id = c.id) AS records,
                   (SELECT COUNT(*) FROM touchpoints t WHERE t.contact_id = c.id) AS activity
            FROM contacts c LEFT JOIN companies co ON co.id = c.company_id
            WHERE LOWER(TRIM(c.email)) IN (SELECT LOWER(TRIM(email)) FROM contacts WHERE COALESCE(TRIM(email), '') <> ''
                                           GROUP BY LOWER(TRIM(email)) HAVING COUNT(*) > 1)
            ORDER BY LOWER(TRIM(c.email)), c.id""")
        rows = [dict(r) for r in cur.fetchall()]
        if rows:
            print("\nContacts sharing an email (same person stored more than once)")
            last = None
            for r in rows:
                if r["email"] != last:
                    print(f"  {r['email']}")
                    last = r["email"]
                name = f"{r['first_name'] or ''} {r['last_name'] or ''}".strip()
                print(f"    - {name or '(no name)'} · {r['org'] or 'no organisation'} · source: {r['source'] or '-'}"
                      f" · {r['records']} record(s), {r['activity']} activity · id {r['id']}")
    except Exception as e:
        print(f"  could not list duplicate contacts ({str(e).splitlines()[0]})")

    print("\nSheet coverage")
    try:
        from app.services.sheet_import_service import coverage_report

        class Ro:  # minimal wrapper so the shared code can read through this read-only connection
            def __init__(self, c):
                self.c = c

            def execute(self, sql, params=None):
                cur = self.c.cursor()
                cur.execute(sql.replace("?", "%s") if PG else sql, tuple(params or ()))
                return cur
        if not one(conn, "SELECT COUNT(*) FROM sheet_rows"):
            print("  NOTE no sheet has been imported with this version yet, so there is nothing to compare.\n"
                  "       Admin → avatar menu → Import outreach sheet → upload both .xlsx files. It matches existing records\n"
                  "       by organisation, keeps the team's CRM edits, fills blanks and stores the original rows.")
            raise StopIteration
        rep = coverage_report(Ro(conn))
        print(f"  sheet cells stored in CRM fields: {rep['cells_stored']} of {rep['cells_checked']}"
              f" · rows without a record: {rep['rows_without_record']}")
        for f in rep.get("fields", []):
            if f.get("missing"):
                print(f"    {f['field']}: {f['missing']} not in a field (kept in the original sheet rows)")
    except StopIteration:
        pass
    except Exception as e:
        print(f"  could not check ({str(e).splitlines()[0]})")

    if PG:
        cur = conn.cursor()
        cur.execute("SELECT relname, relrowsecurity FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY relname")
        off = [dict(r)["relname"] for r in cur.fetchall() if not dict(r)["relrowsecurity"]]
        cur.execute("SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' "
                    "AND c.relrowsecurity AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' "
                    "AND p.tablename = c.relname AND p.policyname = 'sama_crm_server_only')")
        no_policy = [dict(r)["relname"] for r in cur.fetchall()]
        print("\nSupabase row-level security")
        print(f"  {'OK  ' if not off else 'FIX '} tables without RLS: {len(off)}"
              + (f" ({', '.join(off[:8])}{'…' if len(off) > 8 else ''}): Supabase's public API key could read these" if off else ""))
        problems += 1 if off else 0
        if no_policy:
            print(f"  FIX  {len(no_policy)} table(s) have RLS but not the CRM server policy ({', '.join(no_policy[:6])}): "
                  "a database user that is not the table owner would see no data")
            problems += 1
        else:
            print("  OK   public API roles (anon, authenticated) are refused; server roles have full access")

        cur.execute("SELECT COUNT(*) AS n FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace WHERE ns.nspname = 'public' "
                    "AND c.relkind = 'r' AND pg_get_userbyid(c.relowner) = current_user")
        owns = dict(cur.fetchone())["n"] > 0
        if not owns:
            print("  NOTE the database user in DATABASE_URL does not own the tables, so the CRM cannot add these protections.\n"
                  "       Start the backend once with the owner's connection (Supabase: the 'postgres' user); they are then added automatically.")
        print("\nDatabase rules (migration 005)")
        cur.execute("SELECT conname, convalidated FROM pg_constraint WHERE connamespace = 'public'::regnamespace "
                    "AND (conname LIKE 'ck\\_%' OR conname LIKE 'fk\\_%') ORDER BY conname")
        rules = [dict(r) for r in cur.fetchall()]
        partial = [r["conname"] for r in rules if not r["convalidated"]]
        print(f"  {'OK  ' if rules and not partial else 'FIX ' if partial else '?   '} {len(rules)} rules in place"
              + (f"; {len(partial)} apply to new data only because older rows break them: {', '.join(partial)}" if partial else ""))
        problems += 1 if partial or not rules else 0
        cur.execute("SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_companies_name'")
        uq = cur.fetchone() is not None
        print(f"  {'OK  ' if uq else 'FIX '} one organisation per name"
              + ("" if uq else (" is not enforced yet: merge the duplicate organisations listed above, then restart the backend"
                              if owns else " is not enforced yet (needs the table owner's connection, see the note above)")))
        problems += 0 if uq else 1
        cur.execute("SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_contacts_email'")
        uqc = cur.fetchone() is not None
        print(f"  {'OK  ' if uqc else 'FIX '} one contact per email"
              + ("" if uqc else " is not enforced yet: merge the duplicates in Contacts → Review duplicates, then restart the backend"))
        problems += 0 if uqc else 1

    print(f"\n{'No problems found.' if not problems else f'{problems} check(s) need attention (marked FIX).'}")
    conn.close()


if __name__ == "__main__":
    main()
