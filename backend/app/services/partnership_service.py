"""
Partnership rules shared by the API and the sheet import:
- contribution milestones (first contribution -> "First contribution received", 2+ -> "Repeat partner")
- contribution type normalisation and inference from free text
"""
import json
import re
from typing import Any, Dict, Iterable, List, Optional

from . import lookup_service as lk

DEAL_SELECT = """
    SELECT d.*, c.name AS company_name, c.category AS company_category,
           ct.first_name, ct.last_name, ct.email AS contact_email, ct.phone AS contact_phone,
           s.name AS stage_name, s.color AS stage_color, s.stage_type, s.master_group, s.milestone AS stage_milestone,
           COALESCE(cs.contribution_count, 0) AS contribution_count,
           COALESCE(cs.devices_received, 0) AS devices_received,
           COALESCE(cs.amount_received, 0) AS amount_received,
           COALESCE(cs.volunteer_hours_received, 0) AS volunteer_hours_received,
           cs.last_contribution_on
    FROM deals d
    LEFT JOIN companies c ON d.company_id = c.id
    LEFT JOIN contacts ct ON d.contact_id = ct.id
    LEFT JOIN stages s ON d.stage_id = s.id
    LEFT JOIN (
        SELECT deal_id,
               COUNT(*) AS contribution_count,
               SUM(quantity) AS devices_received,
               SUM(amount) AS amount_received,
               SUM(volunteer_hours) AS volunteer_hours_received,
               MAX(received_on) AS last_contribution_on
        FROM contributions GROUP BY deal_id
    ) cs ON cs.deal_id = d.id
"""

def normalize_types(conn, values: Optional[Iterable[str]]) -> List[str]:
    """Keep only contribution types that exist in Settings → Lists; accept case-insensitive and short labels."""
    rows = lk.contribution_types(conn)
    by_key = {}
    for r in rows:
        by_key[r["value"].lower()] = r["value"]
        short = (r["meta"] or {}).get("short")
        if short:
            by_key.setdefault(short.lower(), r["value"])
    out: List[str] = []
    for v in values or []:
        if not v:
            continue
        key = str(v).strip().lower()
        canon = by_key.get(key)
        if not canon:
            # legacy labels like "Laptops & Hardware Devices" / "Both (CSR Funds + Laptops)"
            for t in lk.infer_contribution_types(conn, key):
                if t not in out:
                    out.append(t)
            continue
        if canon not in out:
            out.append(canon)
    return out


def infer_contribution_types(conn, *texts: str) -> List[str]:
    return lk.infer_contribution_types(conn, *texts)


def infer_programmes(conn, *texts: str) -> List[str]:
    return lk.infer_programmes(conn, *texts)


def donation_label(types: List[str]) -> str:
    """Legacy single-label field kept in sync for older screens/exports."""
    return " + ".join(types) if types else ""


def as_list(value: Any) -> List[str]:
    if value is None:
        return []
    if isinstance(value, list):
        return value
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
            return parsed if isinstance(parsed, list) else []
        except Exception:
            return []
    return []


def apply_contribution_milestone(conn, deal_id: str) -> Optional[Dict[str, str]]:
    """
    Move a record to the right milestone stage based on how many contributions are recorded:
    1 -> "First contribution received", 2+ -> "Repeat partner". Only moves forward.
    Returns {"from": name, "to": name} when the stage changed.
    """
    deal = conn.execute(
        "SELECT d.id, d.pipeline_id, d.stage_id, s.name AS stage_name, s.milestone, s.stage_type "
        "FROM deals d LEFT JOIN stages s ON s.id = d.stage_id WHERE d.id = ?",
        (deal_id,),
    ).fetchone()
    if not deal:
        return None
    count = conn.execute("SELECT COUNT(*) AS n FROM contributions WHERE deal_id = ?", (deal_id,)).fetchone()["n"]
    if count <= 0:
        return None
    stages = conn.execute(
        "SELECT id, name, milestone FROM stages WHERE pipeline_id = ? AND milestone IS NOT NULL",
        (deal["pipeline_id"],),
    ).fetchall()
    by_ms = {s["milestone"]: s for s in stages}
    target = None
    if count >= 2 and "repeat_contribution" in by_ms:
        target = by_ms["repeat_contribution"]
    elif "first_contribution" in by_ms and deal.get("milestone") != "repeat_contribution":
        target = by_ms["first_contribution"]
    if not target or target["id"] == deal["stage_id"]:
        return None
    conn.execute(
        "UPDATE deals SET stage_id = ?, probability = 100, temperature = NULL WHERE id = ?",
        (target["id"], deal_id),
    )
    return {"from": deal.get("stage_name") or deal["stage_id"], "to": target["name"]}


def apply_meeting_milestone(conn, deal_id: str) -> Optional[Dict[str, str]]:
    """A meeting logged as "Held" moves the record to its pipeline's "meeting held" stage
    (the stage marked with that milestone in Settings → Pipelines). Only moves forward,
    and only while the record is still open (never out of partner / declined / not-now stages)."""
    deal = conn.execute(
        "SELECT d.id, d.pipeline_id, d.stage_id, s.name AS stage_name, s.stage_order, s.stage_type "
        "FROM deals d LEFT JOIN stages s ON s.id = d.stage_id WHERE d.id = ?", (deal_id,)).fetchone()
    if not deal or (deal.get("stage_type") or "open") != "open":
        return None
    target = conn.execute("SELECT id, name, stage_order, probability FROM stages WHERE pipeline_id = ? AND milestone = ?",
                          (deal["pipeline_id"], "meeting_held")).fetchone()
    if not target or target["id"] == deal["stage_id"]:
        return None
    if deal.get("stage_order") is not None and (deal["stage_order"] or 0) >= (target["stage_order"] or 0):
        return None  # already further along
    p = target["probability"] or 0
    conn.execute("UPDATE deals SET stage_id = ?, probability = CASE WHEN COALESCE(probability, 0) < ? THEN ? ELSE probability END WHERE id = ?",
                 (target["id"], p, p, deal_id))
    return {"from": deal.get("stage_name") or "", "to": target["name"]}
