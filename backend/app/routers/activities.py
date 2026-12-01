from fastapi import APIRouter, Header
from typing import Optional
import uuid
from datetime import date, timedelta
from ..database import get_db, resolve_scoped_actor
from ..models import TaskCreate, TouchpointCreate

router = APIRouter(prefix="/api/activities", tags=["Activities"])

@router.get("/tasks")
def list_tasks(status: Optional[str] = None, owner_id: Optional[str] = None, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    effective_owner = actor["id"] if (actor and actor["is_member"]) else owner_id
    with get_db() as conn:
        q = "SELECT t.*, u.name as owner_name FROM tasks t LEFT JOIN users u ON t.owner_id = u.id WHERE 1=1"
        params = []
        if effective_owner and effective_owner != "all":
            q += " AND t.owner_id = ?"
            params.append(effective_owner)
        if status == "pending":
            q += " AND t.status != 'Completed' ORDER BY t.due_at ASC"
        elif status == "completed":
            q += " AND t.status = 'Completed' ORDER BY t.due_at DESC"
        else:
            q += " ORDER BY t.due_at ASC"
        return conn.execute(q, params).fetchall()

@router.post("/tasks")
def create_task(payload: TaskCreate, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    effective_owner = actor["id"] if (actor and actor["is_member"]) else (payload.owner_id or (actor["id"] if actor else None))
    with get_db() as conn:
        tid = f"tsk_{uuid.uuid4().hex[:8]}"
        conn.execute("""
            INSERT INTO tasks (id, subject, due_at, priority, status, owner_id, related_type, related_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, (tid, payload.subject, payload.due_at, payload.priority, payload.status, effective_owner, payload.related_type, payload.related_id))
        return {"id": tid, "status": "created"}

@router.patch("/tasks/{task_id}/toggle")
def toggle_task(task_id: str):
    with get_db() as conn:
        t = conn.execute("SELECT status FROM tasks WHERE id = ?", (task_id,)).fetchone()
        new_status = "Pending" if t and t["status"] == "Completed" else "Completed"
        conn.execute("UPDATE tasks SET status = ? WHERE id = ?", (new_status, task_id))
        return {"id": task_id, "status": new_status}

@router.delete("/tasks/{task_id}")
def delete_task(task_id: str):
    with get_db() as conn:
        conn.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
        return {"id": task_id, "status": "deleted"}

@router.get("/touchpoints")
def list_touchpoints(deal_id: Optional[str] = None, contact_id: Optional[str] = None):
    with get_db() as conn:
        q = "SELECT * FROM touchpoints WHERE 1=1"
        params = []
        if deal_id:
            q += " AND deal_id = ?"
            params.append(deal_id)
        if contact_id:
            q += " AND contact_id = ?"
            params.append(contact_id)
        q += " ORDER BY occurred_at DESC"
        return conn.execute(q, params).fetchall()

@router.post("/touchpoints")
def log_touchpoint(payload: TouchpointCreate):
    with get_db() as conn:
        tpid = f"tp_{uuid.uuid4().hex[:8]}"
        today_str = date.today().isoformat()
        followup_str = (date.today() + timedelta(days=3)).isoformat()
        conn.execute("""
            INSERT INTO touchpoints (id, contact_id, deal_id, channel, direction, outcome, note, user_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, (tpid, payload.contact_id, payload.deal_id, payload.channel, payload.direction, payload.outcome, payload.note, payload.user_id))

        # Update contact touch counter
        if payload.contact_id:
            conn.execute("UPDATE contacts SET outreach_touches = COALESCE(outreach_touches, 0) + 1, last_contacted = ? WHERE id = ?", (today_str, payload.contact_id))

        # Auto-create follow-up task +3 days out
        task_id = None
        if payload.auto_followup and payload.outcome not in ("Not interested", "Bounced"):
            task_id = f"tsk_{uuid.uuid4().hex[:8]}"
            conn.execute("""
                INSERT INTO tasks (id, subject, due_at, priority, status, owner_id, related_type, related_id)
                VALUES (?, ?, ?, 'Medium', 'Pending', ?, 'contact', ?)
            """, (task_id, f"Follow-up (+3d) via {payload.channel}", followup_str, payload.user_id, payload.contact_id or payload.deal_id))

        return {"id": tpid, "followup_task_id": task_id, "status": "logged"}
