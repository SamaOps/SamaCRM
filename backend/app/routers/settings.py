"""
Admin settings: editable lists (lookups), app settings, programmes and team members.
Everything the CRM shows in a dropdown or chip comes from here.
"""
import json
import re
import uuid
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel

from ..database import get_db, resolve_scoped_actor
from ..security import require_admin
from ..services import lookup_service as lk
from .audits import record_audit

router = APIRouter(prefix="/api/settings", tags=["Settings"])

LOOKUP_KINDS = {
    "contribution_type": "What partners contribute",
    "temperature": "Temperature",
    "priority": "Priority",
    "decline_reason": "Reasons for declining",
    "park_reason": "Reasons for 'not now'",
    "org_category": "Organisation types",
    "track": "Tracks (sheet 'Track' → pipeline)",
    "channel": "Outreach channels",
    "master_group": "All-pipelines board columns",
}

EDITABLE_SETTINGS = {"outreach_sheet_id", "sheet_tab_gids", "follow_up_days", "quiet_after_days",
                     "default_pipeline_id", "import_rules"}


class LookupIn(BaseModel):
    kind: str
    value: str
    color: Optional[str] = None
    sort_order: Optional[int] = None
    meta: Optional[Dict[str, Any]] = None


class LookupPatch(BaseModel):
    value: Optional[str] = None
    color: Optional[str] = None
    sort_order: Optional[int] = None
    is_active: Optional[bool] = None
    meta: Optional[Dict[str, Any]] = None


class SettingsPatch(BaseModel):
    values: Dict[str, Any]


class UserPatch(BaseModel):
    name: Optional[str] = None
    role: Optional[str] = None
    aliases: Optional[str] = None
    is_active: Optional[bool] = None


class ProgrammePatch(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    keywords: Optional[str] = None
    is_active: Optional[bool] = None


def _admin(x_user_id):
    actor = resolve_scoped_actor(x_user_id)
    require_admin(actor)
    return actor


# ---------------- lists ----------------
@router.get("/lookups")
def list_lookups(include_inactive: bool = False, x_user_id: Optional[str] = Header(default=None)):
    if include_inactive:
        _admin(x_user_id)
    with get_db() as conn:
        return {"kinds": LOOKUP_KINDS, "items": lk.get_lookups(conn, include_inactive=include_inactive)}


@router.post("/lookups")
def create_lookup(payload: LookupIn, x_user_id: Optional[str] = Header(default=None)):
    from ..services.lookup_service import invalidate_cache as _inv; _inv()
    actor = _admin(x_user_id)
    if payload.kind not in LOOKUP_KINDS:
        raise HTTPException(status_code=400, detail="Unknown list")
    value = payload.value.strip()
    if not value:
        raise HTTPException(status_code=400, detail="Value is required")
    _validate_meta(payload.kind, payload.meta or {})
    with get_db() as conn:
        found = conn.execute("SELECT id, is_active FROM lookups WHERE kind = ? AND LOWER(value) = LOWER(?)", (payload.kind, value)).fetchone()
        if found:
            if not found["is_active"]:
                conn.execute("UPDATE lookups SET is_active = ? WHERE id = ?", (True, found["id"]))
                return {"id": found["id"], "status": "reactivated"}
            raise HTTPException(status_code=409, detail="That value already exists")
        order = payload.sort_order
        if order is None:
            m = conn.execute("SELECT MAX(sort_order) AS m FROM lookups WHERE kind = ?", (payload.kind,)).fetchone()
            order = int(m["m"] or 0) + 10
        lid = f"lk_{uuid.uuid4().hex[:10]}"
        conn.execute("INSERT INTO lookups (id, kind, value, color, sort_order, is_active, meta) VALUES (?, ?, ?, ?, ?, ?, ?)",
                     (lid, payload.kind, value, payload.color, order, True, json.dumps(payload.meta or {})))
        record_audit(conn, entity="settings", entity_id=lid, action="List value added", diff={"list": payload.kind, "value": value}, user_id=actor["id"])
        return {"id": lid, "status": "created"}


def _validate_meta(kind: str, meta: Dict[str, Any]):
    if kind == "contribution_type" and meta.get("keywords"):
        try:
            re.compile(meta["keywords"])
        except re.error as e:
            raise HTTPException(status_code=400, detail=f"Keywords pattern is not valid: {e}")
    if kind == "master_group" and meta.get("group") is not None:
        try:
            meta["group"] = int(meta["group"])
        except Exception:
            raise HTTPException(status_code=400, detail="Column number must be a number")


def _rename_everywhere(conn, kind: str, old: str, new: str):
    """Renaming a list value updates every record that uses it, so nothing is orphaned."""
    if kind == "temperature":
        conn.execute("UPDATE deals SET temperature = ? WHERE temperature = ?", (new, old))
    elif kind == "priority":
        conn.execute("UPDATE deals SET priority = ? WHERE priority = ?", (new, old))
    elif kind == "org_category":
        conn.execute("UPDATE companies SET category = ? WHERE category = ?", (new, old))
    elif kind == "track":
        conn.execute("UPDATE deals SET track = ? WHERE track = ?", (new, old))
    elif kind == "channel":
        conn.execute("UPDATE deals SET outreach_channel = ? WHERE outreach_channel = ?", (new, old))
    elif kind == "contribution_type":
        conn.execute("UPDATE contributions SET contribution_type = ? WHERE contribution_type = ?", (new, old))
        for r in conn.execute("SELECT id, contribution_types FROM deals").fetchall():
            types = r["contribution_types"]
            if isinstance(types, str):
                try:
                    types = json.loads(types)
                except Exception:
                    types = []
            if old in (types or []):
                types = [new if t == old else t for t in types]
                conn.execute("UPDATE deals SET contribution_types = ?, donation_type = ? WHERE id = ?",
                             (json.dumps(types), " + ".join(types), r["id"]))


@router.patch("/lookups/{lookup_id}")
def update_lookup(lookup_id: str, payload: LookupPatch, x_user_id: Optional[str] = Header(default=None)):
    from ..services.lookup_service import invalidate_cache as _inv; _inv()
    actor = _admin(x_user_id)
    with get_db() as conn:
        row = conn.execute("SELECT * FROM lookups WHERE id = ?", (lookup_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Not found")
        updates = payload.dict(exclude_unset=True)
        if "meta" in updates:
            merged = {**(lk._decode(row.get("meta")) or {}), **(updates["meta"] or {})}
            _validate_meta(row["kind"], merged)
            updates["meta"] = json.dumps(merged)
        if "value" in updates:
            new = (updates["value"] or "").strip()
            if not new:
                raise HTTPException(status_code=400, detail="Value is required")
            clash = conn.execute("SELECT id FROM lookups WHERE kind = ? AND LOWER(value) = LOWER(?) AND id != ?", (row["kind"], new, lookup_id)).fetchone()
            if clash:
                raise HTTPException(status_code=409, detail="That value already exists")
            if new != row["value"]:
                _rename_everywhere(conn, row["kind"], row["value"], new)
            updates["value"] = new
        if "is_active" in updates:
            updates["is_active"] = bool(updates["is_active"])
        if not updates:
            return {"status": "no_change"}
        conn.execute(f"UPDATE lookups SET {', '.join(k + ' = ?' for k in updates)} WHERE id = ?", list(updates.values()) + [lookup_id])
        record_audit(conn, entity="settings", entity_id=lookup_id, action="List value updated",
                     diff={"list": row["kind"], "from": row["value"], **{k: v for k, v in updates.items() if k != "meta"}}, user_id=actor["id"])
        return {"id": lookup_id, "status": "updated"}


@router.delete("/lookups/{lookup_id}")
def deactivate_lookup(lookup_id: str, x_user_id: Optional[str] = Header(default=None)):
    """Values are hidden, not deleted, so old records keep their history."""
    from ..services.lookup_service import invalidate_cache as _inv; _inv()
    actor = _admin(x_user_id)
    with get_db() as conn:
        row = conn.execute("SELECT * FROM lookups WHERE id = ?", (lookup_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Not found")
        conn.execute("UPDATE lookups SET is_active = ? WHERE id = ?", (False, lookup_id))
        record_audit(conn, entity="settings", entity_id=lookup_id, action="List value hidden", diff={"list": row["kind"], "value": row["value"]}, user_id=actor["id"])
        return {"id": lookup_id, "status": "hidden"}


# ---------------- app settings ----------------
@router.get("/app")
def get_app_settings(x_user_id: Optional[str] = Header(default=None)):
    _admin(x_user_id)
    with get_db() as conn:
        s = lk.all_settings(conn)
        from ..services.sheet_import_service import DEFAULT_IMPORT_RULES
        s["import_rules"] = {**DEFAULT_IMPORT_RULES, **(s.get("import_rules") or {})}
        return s


@router.put("/app")
def update_app_settings(payload: SettingsPatch, x_user_id: Optional[str] = Header(default=None)):
    from ..services.lookup_service import invalidate_cache as _inv; _inv()
    actor = _admin(x_user_id)
    bad = set(payload.values) - EDITABLE_SETTINGS
    if bad:
        raise HTTPException(status_code=400, detail=f"Not editable: {', '.join(sorted(bad))}")
    vals = dict(payload.values)
    for k in ("follow_up_days", "quiet_after_days"):
        if k in vals:
            try:
                vals[k] = max(1, min(int(vals[k]), 365))
            except Exception:
                raise HTTPException(status_code=400, detail=f"{k} must be a number of days")
    if "sheet_tab_gids" in vals and not isinstance(vals["sheet_tab_gids"], dict):
        raise HTTPException(status_code=400, detail="sheet_tab_gids must be an object of tab name → gid")
    if "import_rules" in vals:
        for key in ("proposal_pattern", "held_pattern", "closed_pattern", "handover_pattern"):
            if key in (vals["import_rules"] or {}):
                try:
                    re.compile(vals["import_rules"][key])
                except re.error as e:
                    raise HTTPException(status_code=400, detail=f"{key} is not a valid pattern: {e}")
    with get_db() as conn:
        if "default_pipeline_id" in vals and not conn.execute("SELECT id FROM pipelines WHERE id = ?", (vals["default_pipeline_id"],)).fetchone():
            raise HTTPException(status_code=400, detail="Unknown pipeline")
        for k, v in vals.items():
            lk.set_setting(conn, k, v, actor["id"])
        record_audit(conn, entity="settings", entity_id="app", action="Settings updated", diff={k: v for k, v in vals.items() if k != "import_rules"}, user_id=actor["id"])
    return {"status": "updated"}


# ---------------- team ----------------
@router.patch("/users/{user_id}")
def update_user(user_id: str, payload: UserPatch, x_user_id: Optional[str] = Header(default=None)):
    actor = _admin(x_user_id)
    updates = payload.dict(exclude_unset=True)
    if "role" in updates and updates["role"] not in ("Admin", "Member"):
        raise HTTPException(status_code=400, detail="Role must be Admin or Member")
    with get_db() as conn:
        u = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        if not u:
            raise HTTPException(status_code=404, detail="User not found")
        demoting = (updates.get("role") == "Member" or updates.get("is_active") is False) and u["role"] == "Admin"
        if demoting:
            admins = conn.execute("SELECT COUNT(*) AS n FROM users WHERE role = 'Admin' AND (is_active IS NULL OR is_active = ?)", (True,)).fetchone()["n"]
            if admins <= 1:
                raise HTTPException(status_code=400, detail="Keep at least one active admin")
        if "is_active" in updates:
            updates["is_active"] = bool(updates["is_active"])
        if not updates:
            return {"status": "no_change"}
        conn.execute(f"UPDATE users SET {', '.join(k + ' = ?' for k in updates)} WHERE id = ?", list(updates.values()) + [user_id])
        record_audit(conn, entity="settings", entity_id=user_id, action="Team member updated", diff=updates, user_id=actor["id"])
    from ..database import invalidate_actor
    invalidate_actor(user_id)
    return {"id": user_id, "status": "updated"}


# ---------------- programmes ----------------
@router.patch("/programmes/{programme_id}")
def update_programme(programme_id: str, payload: ProgrammePatch, x_user_id: Optional[str] = Header(default=None)):
    from ..services.lookup_service import invalidate_cache as _inv; _inv()
    actor = _admin(x_user_id)
    updates = payload.dict(exclude_unset=True)
    with get_db() as conn:
        p = conn.execute("SELECT * FROM products WHERE id = ?", (programme_id,)).fetchone()
        if not p:
            raise HTTPException(status_code=404, detail="Programme not found")
        if "name" in updates:
            new = (updates["name"] or "").strip()
            if not new:
                raise HTTPException(status_code=400, detail="Name is required")
            if new != p["name"]:
                for r in conn.execute("SELECT id, programmes FROM deals").fetchall():
                    progs = lk._decode(r["programmes"]) or []
                    if p["name"] in progs:
                        conn.execute("UPDATE deals SET programmes = ? WHERE id = ?", (json.dumps([new if x == p["name"] else x for x in progs]), r["id"]))
                conn.execute("UPDATE contributions SET programme = ? WHERE programme = ?", (new, p["name"]))
            updates["name"] = new
        if "is_active" in updates:
            updates["is_active"] = bool(updates["is_active"])
        if updates:
            conn.execute(f"UPDATE products SET {', '.join(k + ' = ?' for k in updates)} WHERE id = ?", list(updates.values()) + [programme_id])
            record_audit(conn, entity="settings", entity_id=programme_id, action="Programme updated", diff=updates, user_id=actor["id"])
    return {"id": programme_id, "status": "updated"}
