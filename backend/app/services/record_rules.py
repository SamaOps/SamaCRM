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
