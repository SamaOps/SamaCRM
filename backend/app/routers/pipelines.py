from fastapi import APIRouter, HTTPException
import uuid
from typing import Optional
from ..database import get_db
from ..models import StageCreate, StageUpdate

router = APIRouter(prefix="/api/pipelines", tags=["Pipelines"])

@router.get("")
def list_pipelines():
    with get_db() as conn:
        pipelines = conn.execute("SELECT * FROM pipelines ORDER BY created_at ASC").fetchall()
        stages = conn.execute("SELECT * FROM stages ORDER BY stage_order ASC").fetchall()
        for p in pipelines:
            p["stages"] = [s for s in stages if s["pipeline_id"] == p["id"]]
        return {"pipelines": pipelines, "all_stages": stages}

@router.post("/stages")
def create_stage(payload: StageCreate):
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
        stage_type = payload.stage_type if payload.stage_type in ("open", "won", "lost") else "open"

        conn.execute("""
            INSERT INTO stages (id, pipeline_id, name, color, probability, stage_order, stage_type)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        """, (stage_id, payload.pipeline_id, payload.name.strip(), color, probability, order, stage_type))

        new_stage = conn.execute("SELECT * FROM stages WHERE id = ?", (stage_id,)).fetchone()
        return dict(new_stage)

@router.patch("/stages/{stage_id}")
def update_stage(stage_id: str, payload: StageUpdate):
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
        if payload.stage_type is not None and payload.stage_type in ("open", "won", "lost"):
            updates.append("stage_type = ?")
            params.append(payload.stage_type)

        if updates:
            params.append(stage_id)
            conn.execute(f"UPDATE stages SET {', '.join(updates)} WHERE id = ?", params)

        updated = conn.execute("SELECT * FROM stages WHERE id = ?", (stage_id,)).fetchone()
        return dict(updated)

@router.delete("/stages/{stage_id}")
def delete_stage(stage_id: str):
    with get_db() as conn:
        existing = conn.execute("SELECT * FROM stages WHERE id = ?", (stage_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Stage not found")

        deals_count = conn.execute("SELECT COUNT(*) as c FROM deals WHERE stage_id = ?", (stage_id,)).fetchone()["c"]
        if deals_count > 0:
            raise HTTPException(
                status_code=400, 
                detail=f"Cannot delete stage '{existing['name']}' because it has {deals_count} active deal(s). Please move or reassign the deals first."
            )

        conn.execute("DELETE FROM stages WHERE id = ?", (stage_id,))
        return {"id": stage_id, "status": "deleted"}
