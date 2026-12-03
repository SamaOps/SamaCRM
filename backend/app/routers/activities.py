from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel
from typing import Optional
import uuid
from datetime import date, timedelta
from ..database import get_db, resolve_scoped_actor
from ..models import TaskCreate, TouchpointCreate
from .audits import record_audit


class NoteCreate(BaseModel):
    body: str
    related_type: str  # 'deal', 'company', 'contact'
    related_id: str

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
        record_audit(conn, entity=payload.related_type or "task", entity_id=payload.related_id or tid, action="Created Task", diff={"subject": payload.subject, "due_at": payload.due_at}, user_id=effective_owner)
        return {"id": tid, "status": "created"}


@router.get("/notes")
def list_notes(related_type: str, related_id: str):
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT n.*, u.name AS user_name
            FROM notes n
            LEFT JOIN users u ON n.user_id = u.id
            WHERE n.related_type = ? AND n.related_id = ?
            ORDER BY n.created_at DESC
            """,
            (related_type, related_id),
        ).fetchall()
        return [dict(r) for r in rows]


@router.post("/notes")
def create_note(payload: NoteCreate, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    body = (payload.body or "").strip()
    if not body:
        raise HTTPException(status_code=400, detail="Comment cannot be empty")
    nid = f"nt_{uuid.uuid4().hex[:8]}"
    uid = actor["id"] if actor else None
    with get_db() as conn:
        conn.execute(
            "INSERT INTO notes (id, body, related_type, related_id, user_id) VALUES (?, ?, ?, ?, ?)",
            (nid, body, payload.related_type, payload.related_id, uid),
        )
        record_audit(
            conn,
            entity=payload.related_type,
            entity_id=payload.related_id,
            action="Added Comment",
            diff={"comment": body[:120]},
            user_id=uid,
        )
        row = conn.execute(
            "SELECT n.*, u.name AS user_name FROM notes n LEFT JOIN users u ON n.user_id = u.id WHERE n.id = ?",
            (nid,),
        ).fetchone()
        return dict(row)


@router.delete("/notes/{note_id}")
def delete_note(note_id: str, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        row = conn.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Comment not found")
        if actor and actor["is_member"] and row["user_id"] != actor["id"]:
            raise HTTPException(status_code=403, detail="Can only delete your own comments")
        conn.execute("DELETE FROM notes WHERE id = ?", (note_id,))
        return {"status": "deleted", "id": note_id}

@router.patch("/tasks/{task_id}/toggle")
def toggle_task(task_id: str, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        t = conn.execute("SELECT status, subject, related_type, related_id FROM tasks WHERE id = ?", (task_id,)).fetchone()
        new_status = "Pending" if t and t["status"] == "Completed" else "Completed"
        conn.execute("UPDATE tasks SET status = ? WHERE id = ?", (new_status, task_id))
        record_audit(conn, entity=(t["related_type"] if t and t["related_type"] else "task"), entity_id=(t["related_id"] if t and t["related_id"] else task_id), action=f"Task {new_status}", diff={"subject": t["subject"] if t else task_id}, user_id=actor["id"] if actor else None)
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
        record_audit(conn, entity="deal" if payload.deal_id else "contact", entity_id=payload.deal_id or payload.contact_id or tpid, action=f"Logged {payload.channel}", diff={"outcome": payload.outcome, "note": (payload.note or "")[:120]}, user_id=payload.user_id)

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
