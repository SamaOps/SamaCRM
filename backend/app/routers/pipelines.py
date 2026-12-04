from fastapi import APIRouter, HTTPException, Header
import uuid
from typing import Optional
from ..database import get_db, resolve_scoped_actor
from ..security import require_admin
from ..models import StageCreate, StageUpdate, PipelineIn, PipelinePatch
from .audits import record_audit
import re

# Stages that the CRM moves records to by itself (set per stage in Settings → Pipelines):
#   meeting_held        -> a meeting is logged as "Held"
#   first_contribution  -> the first contribution is recorded
#   repeat_contribution -> a second or later contribution is recorded
STAGE_MILESTONES = ("meeting_held", "first_contribution", "repeat_contribution")

router = APIRouter(prefix="/api/pipelines", tags=["Pipelines"])

@router.get("")
def list_pipelines():
    with get_db() as conn:
        pipelines = conn.execute("SELECT * FROM pipelines ORDER BY sort_order ASC, created_at ASC").fetchall()
        stages = conn.execute("SELECT * FROM stages ORDER BY stage_order ASC").fetchall()
        for p in pipelines:
            p["stages"] = [s for s in stages if s["pipeline_id"] == p["id"]]
        return {"pipelines": pipelines, "all_stages": stages}

@router.post("")
def create_pipeline(payload: PipelineIn, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    require_admin(actor)
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Name is required")
    with get_db() as conn:
        base = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")[:24] or "pipeline"
        pid, n = base, 2
        while conn.execute("SELECT id FROM pipelines WHERE id = ?", (pid,)).fetchone():
            pid, n = f"{base}_{n}", n + 1
        m = conn.execute("SELECT MAX(sort_order) AS m FROM pipelines").fetchone()
        conn.execute("INSERT INTO pipelines (id, name, description, is_default, sort_order, record_label, color) VALUES (?, ?, ?, ?, ?, ?, ?)",
                     (pid, name, payload.description or "", False, int(m["m"] or 0) + 10, payload.record_label or "Partnership", payload.color))
        src = payload.copy_stages_from
        stages = conn.execute("SELECT * FROM stages WHERE pipeline_id = ? ORDER BY stage_order", (src,)).fetchall() if src else []
        if not stages:
            stages = [
                {"name": "Identified", "color": "#94a3b8", "probability": 10, "stage_type": "open", "master_group": 1, "milestone": None},
                {"name": "In conversation", "color": "#0ea5e9", "probability": 30, "stage_type": "open", "master_group": 3, "milestone": None},
                {"name": "Meeting held", "color": "#6366f1", "probability": 45, "stage_type": "open", "master_group": 3, "milestone": "meeting_held"},
                {"name": "Proposal shared", "color": "#8b5cf6", "probability": 60, "stage_type": "open", "master_group": 4, "milestone": None},
                {"name": "First contribution received", "color": "#10b981", "probability": 100, "stage_type": "won", "master_group": 5, "milestone": "first_contribution"},
                {"name": "Repeat partner", "color": "#047857", "probability": 100, "stage_type": "won", "master_group": 6, "milestone": "repeat_contribution"},
                {"name": "Declined", "color": "#ef4444", "probability": 0, "stage_type": "lost", "master_group": 7, "milestone": None},
            ]
        for i, st in enumerate(stages, start=1):
            conn.execute("INSERT INTO stages (id, pipeline_id, name, color, probability, stage_order, stage_type, master_group, milestone) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                         (f"stg_{uuid.uuid4().hex[:8]}", pid, st["name"], st["color"], st["probability"], i, st["stage_type"], st.get("master_group"), st.get("milestone")))
        record_audit(conn, entity="settings", entity_id=pid, action="Pipeline created", diff={"name": name}, user_id=actor["id"])
        return {"id": pid, "status": "created"}


@router.patch("/{pipeline_id}")
def update_pipeline(pipeline_id: str, payload: PipelinePatch, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    require_admin(actor)
    updates = payload.dict(exclude_unset=True)
    if "name" in updates and not (updates["name"] or "").strip():
        raise HTTPException(status_code=400, detail="Name is required")
    with get_db() as conn:
        if not conn.execute("SELECT id FROM pipelines WHERE id = ?", (pipeline_id,)).fetchone():
            raise HTTPException(status_code=404, detail="Pipeline not found")
        if updates:
            conn.execute(f"UPDATE pipelines SET {', '.join(k + ' = ?' for k in updates)} WHERE id = ?", list(updates.values()) + [pipeline_id])
            record_audit(conn, entity="settings", entity_id=pipeline_id, action="Pipeline updated", diff=updates, user_id=actor["id"])
        return {"id": pipeline_id, "status": "updated"}


@router.delete("/{pipeline_id}")
def delete_pipeline(pipeline_id: str, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    require_admin(actor)
    with get_db() as conn:
        n = conn.execute("SELECT COUNT(*) AS n FROM deals WHERE pipeline_id = ?", (pipeline_id,)).fetchone()["n"]
        if n:
            raise HTTPException(status_code=400, detail=f"This pipeline still has {n} record(s). Move or delete them first.")
        conn.execute("DELETE FROM stages WHERE pipeline_id = ?", (pipeline_id,))
        conn.execute("DELETE FROM pipelines WHERE id = ?", (pipeline_id,))
        record_audit(conn, entity="settings", entity_id=pipeline_id, action="Pipeline deleted", diff={}, user_id=actor["id"])
        return {"id": pipeline_id, "status": "deleted"}


@router.post("/stages")
def create_stage(payload: StageCreate, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    require_admin(actor)
    with get_db() as conn:
        # Check pipeline exists
        pipe = conn.execute("SELECT id FROM pipelines WHERE id = ?", (payload.pipeline_id,)).fetchone()
        if not pipe:
            raise HTTPException(status_code=404, detail="Pipeline not found")

        # Determine stage order
        if payload.stage_order is None:
            max_order_row = conn.execute("SELECT MAX(stage_order) as m FROM stages WHERE pipeline_id = ?", (payload.pipeline_id,)).fetchone()
            order = (max_order_row["m"] or 0) + 1
        else:
            order = payload.stage_order

        stage_id = f"st_{uuid.uuid4().hex[:6]}"
        color = payload.color or "#0ea5e9"
        probability = payload.probability if payload.probability is not None else 50
        stage_type = payload.stage_type if payload.stage_type in ("open", "won", "lost", "parked") else "open"

        master_group = payload.master_group or {"won": 5, "lost": 7, "parked": 7}.get(stage_type, 3)
        milestone = payload.milestone if payload.milestone in STAGE_MILESTONES else None
        if milestone and conn.execute("SELECT id FROM stages WHERE pipeline_id = ? AND milestone = ?", (payload.pipeline_id, milestone)).fetchone():
            raise HTTPException(status_code=400, detail="Another stage in this pipeline already has that milestone")
        conn.execute("""
            INSERT INTO stages (id, pipeline_id, name, color, probability, stage_order, stage_type, master_group, milestone)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (stage_id, payload.pipeline_id, payload.name.strip(), color, probability, order, stage_type, master_group, milestone))

        new_stage = conn.execute("SELECT * FROM stages WHERE id = ?", (stage_id,)).fetchone()
        record_audit(conn, entity="settings", entity_id=stage_id, action="Stage created",
                     diff={"pipeline": payload.pipeline_id, "name": payload.name.strip(), "type": stage_type}, user_id=actor["id"])
        return dict(new_stage)

@router.patch("/stages/{stage_id}")
def update_stage(stage_id: str, payload: StageUpdate, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    require_admin(actor)
    with get_db() as conn:
        existing = conn.execute("SELECT * FROM stages WHERE id = ?", (stage_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Stage not found")

        updates = []
        params = []
        if payload.name is not None:
            updates.append("name = ?")
            params.append(payload.name.strip())
        if payload.color is not None:
            updates.append("color = ?")
            params.append(payload.color)
        if payload.probability is not None:
            updates.append("probability = ?")
            params.append(payload.probability)
        if payload.stage_order is not None:
            updates.append("stage_order = ?")
            params.append(payload.stage_order)
        if payload.stage_type is not None and payload.stage_type in ("open", "won", "lost", "parked"):
            updates.append("stage_type = ?")
            params.append(payload.stage_type)
        if payload.master_group is not None:
            updates.append("master_group = ?")
            params.append(int(payload.master_group))
        fields_set = payload.dict(exclude_unset=True)
        if "milestone" in fields_set:
            ms = payload.milestone if payload.milestone in STAGE_MILESTONES else None
            if ms and conn.execute("SELECT id FROM stages WHERE pipeline_id = ? AND milestone = ? AND id != ?", (existing["pipeline_id"], ms, stage_id)).fetchone():
                raise HTTPException(status_code=400, detail="Another stage in this pipeline already has that milestone")
            updates.append("milestone = ?")
            params.append(ms)

        if updates:
            params.append(stage_id)
            conn.execute(f"UPDATE stages SET {', '.join(updates)} WHERE id = ?", params)
            record_audit(conn, entity="settings", entity_id=stage_id, action="Stage updated",
                         diff={u.split(" = ")[0]: v for u, v in zip(updates, params)}, user_id=actor["id"])

        updated = conn.execute("SELECT * FROM stages WHERE id = ?", (stage_id,)).fetchone()
        return dict(updated)

@router.delete("/stages/{stage_id}")
def delete_stage(stage_id: str, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    require_admin(actor)
    with get_db() as conn:
        existing = conn.execute("SELECT * FROM stages WHERE id = ?", (stage_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Stage not found")

        deals_count = conn.execute("SELECT COUNT(*) as c FROM deals WHERE stage_id = ?", (stage_id,)).fetchone()["c"]
        if deals_count > 0:
            raise HTTPException(
                status_code=400, 
                detail=f"Cannot delete stage '{existing['name']}' because it has {deals_count} record(s). Move them to another stage first."
            )

        conn.execute("DELETE FROM stages WHERE id = ?", (stage_id,))
        record_audit(conn, entity="settings", entity_id=stage_id, action="Stage deleted",
                     diff={"name": existing["name"], "pipeline": existing["pipeline_id"]}, user_id=actor["id"])
        return {"id": stage_id, "status": "deleted"}
