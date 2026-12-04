"""
Shared rules for code that creates or updates partnership records from outside sources
(SamaTracker sync, AI conversation ingest). Everything is read from the database
(pipelines, stages, Settings), so no pipeline id, stage name or person is hard-coded.
"""
from typing import Any, Dict, List, Optional

from . import lookup_service as lk


def resolve_pipeline(conn, wanted: Optional[str]) -> str:
    """The requested pipeline if it exists, else Settings → default pipeline, else the first pipeline."""
    ids = [r["id"] for r in conn.execute("SELECT id FROM pipelines ORDER BY sort_order, created_at").fetchall()]
    if wanted and wanted in ids:
        return wanted
    if wanted:  # a pipeline name ("NGO Implementation Partners") is accepted too
        row = conn.execute("SELECT id FROM pipelines WHERE LOWER(name) = LOWER(?)", (str(wanted).strip(),)).fetchone()
        if row:
            return row["id"]
    default = lk.get_setting(conn, "default_pipeline_id")
    if default in ids:
        return default
    if not ids:
        raise RuntimeError("No pipelines exist. Create one in Settings → Pipelines.")
    return ids[0]


def open_stages(conn, pipeline_id: str) -> List[Dict[str, Any]]:
    return conn.execute(
        "SELECT id, name, stage_order, probability FROM stages WHERE pipeline_id = ? AND stage_type = 'open' ORDER BY stage_order",
        (pipeline_id,)).fetchall()


def pick_open_stage(conn, pipeline_id: str, position: Optional[int] = None) -> Dict[str, Any]:
    """An active stage by position (1 = first active stage). Sources outside the CRM never place a record
    in a partner, declined or not-now stage: those need a contribution, a reason or a person's decision."""
    stages = open_stages(conn, pipeline_id)
    if not stages:
        row = conn.execute("SELECT id, name, stage_order, probability FROM stages WHERE pipeline_id = ? ORDER BY stage_order",
                           (pipeline_id,)).fetchone()
        if not row:
            raise RuntimeError(f"Pipeline {pipeline_id} has no stages")
        return row
    try:
        idx = int(position) - 1 if position else 1
    except (TypeError, ValueError):
        idx = 1
    return stages[max(0, min(idx, len(stages) - 1))]


def default_owner(conn) -> Optional[str]:
    """Owner for records whose owner is unknown: the first admin (by name), else any user."""
    row = conn.execute("SELECT id FROM users WHERE role = 'Admin' AND (is_active IS NULL OR is_active = ?) ORDER BY name LIMIT 1",
                       (True,)).fetchone()
    if not row:
        row = conn.execute("SELECT id FROM users ORDER BY name LIMIT 1").fetchone()
    return row["id"] if row else None


def contribution_types_for(conn, *texts: str) -> List[str]:
    """Contribution types (Settings → Lists) named or implied by the given text."""
    from .partnership_service import normalize_types, infer_contribution_types
    named = normalize_types(conn, [t for t in texts[:1] if t]) if texts and texts[0] else []
    return named or infer_contribution_types(conn, *[t for t in texts if t])


def find_company(conn, name: str):
    """The organisation with this name, ignoring case and surrounding spaces. This is the same rule as the
    database's unique index uq_companies_name (LOWER(TRIM(name)))."""
    clean = " ".join((name or "").split())
    if not clean:
        return None
    return conn.execute("SELECT * FROM companies WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))", (clean,)).fetchone()


def find_or_create_company(conn, name: str, owner_id: Optional[str] = None, **fields) -> str:
    """Id of the organisation with this name; creates it (with the given fields) if there is none."""
    import uuid
    clean = " ".join((name or "").split())
    if not clean:
        raise ValueError("Organisation name is required")
    found = find_company(conn, clean)
    if found:
        return found["id"]
    cid = f"c_{uuid.uuid4().hex[:8]}"
    cols = {"id": cid, "name": clean, "owner_id": owner_id, **{k: v for k, v in fields.items() if v is not None}}
    conn.execute(f"INSERT INTO companies ({', '.join(cols)}) VALUES ({', '.join('?' for _ in cols)})", tuple(cols.values()))
    return cid


def clean_email(email: Optional[str]) -> Optional[str]:
    e = (email or "").strip().lower()
    return e or None


def find_contact_by_email(conn, email: Optional[str], exclude_id: Optional[str] = None):
    """The contact that already has this email (case and spaces ignored). The database allows one per email."""
    e = clean_email(email)
    if not e:
        return None
    if exclude_id:
        return conn.execute("SELECT * FROM contacts WHERE LOWER(TRIM(email)) = ? AND id != ?", (e, exclude_id)).fetchone()
    return conn.execute("SELECT * FROM contacts WHERE LOWER(TRIM(email)) = ?", (e,)).fetchone()
