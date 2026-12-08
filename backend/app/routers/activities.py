from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel
from typing import Optional
import uuid
from datetime import date, timedelta, datetime, timezone
from ..database import get_db, resolve_scoped_actor
from ..models import TaskCreate, TouchpointCreate, TaskPatch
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
        t = _task_guard(conn, actor, task_id)
        new_status = "Pending" if t and t["status"] == "Completed" else "Completed"
        conn.execute("UPDATE tasks SET status = ? WHERE id = ?", (new_status, task_id))
        record_audit(conn, entity=(t["related_type"] if t and t["related_type"] else "task"), entity_id=(t["related_id"] if t and t["related_id"] else task_id), action=f"Task {new_status}", diff={"subject": t["subject"] if t else task_id}, user_id=actor["id"] if actor else None)
        return {"id": task_id, "status": new_status}

def _task_guard(conn, actor, task_id):
    t = conn.execute("SELECT * FROM tasks WHERE id = ?", (task_id,)).fetchone()
    if not t:
        raise HTTPException(status_code=404, detail="Task not found")
    if actor and actor["is_member"] and t.get("owner_id") not in (None, actor["id"]):
        raise HTTPException(status_code=403, detail="You can only change your own tasks")
    return t


@router.patch("/tasks/{task_id}")
def update_task(task_id: str, payload: TaskPatch, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    updates = payload.dict(exclude_unset=True)
    if "priority" in updates and updates["priority"] not in ("High", "Medium", "Low"):
        raise HTTPException(status_code=400, detail="Priority must be High, Medium or Low")
    if "status" in updates and updates["status"] not in ("Pending", "Completed"):
        raise HTTPException(status_code=400, detail="Status must be Pending or Completed")
    with get_db() as conn:
        t = _task_guard(conn, actor, task_id)
        if actor and actor["is_member"]:
            updates.pop("owner_id", None)
        if not updates:
            return {"status": "no_change"}
        conn.execute(f"UPDATE tasks SET {', '.join(k + ' = ?' for k in updates)} WHERE id = ?", list(updates.values()) + [task_id])
        record_audit(conn, entity=t.get("related_type") or "task", entity_id=t.get("related_id") or task_id,
                     action="Task updated", diff={"subject": t["subject"], **updates}, user_id=actor["id"] if actor else None)
        return {"id": task_id, "status": "updated"}


@router.delete("/tasks/{task_id}")
def delete_task(task_id: str, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        _task_guard(conn, actor, task_id)
        conn.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
        return {"id": task_id, "status": "deleted"}

@router.get("/touchpoints")
def list_touchpoints(deal_id: Optional[str] = None, contact_id: Optional[str] = None, company_id: Optional[str] = None):
    """Activity for one record, contact or organisation. Without a filter it returns nothing, never the
    whole activity table (an organisation used to show every email in the CRM)."""
    if not (deal_id or contact_id or company_id):
        return []
    with get_db() as conn:
        q = "SELECT t.* FROM touchpoints t"
        params = []
        if company_id:
            # Everything on the organisation's records, plus anything logged against its contacts
            q += """ LEFT JOIN deals d ON d.id = t.deal_id LEFT JOIN contacts c ON c.id = t.contact_id
                     WHERE (d.company_id = ? OR c.company_id = ?)"""
            params += [company_id, company_id]
        else:
            q += " WHERE 1=1"
        if deal_id:
            q += " AND t.deal_id = ?"
            params.append(deal_id)
        if contact_id:
            q += " AND t.contact_id = ?"
            params.append(contact_id)
        q += " ORDER BY t.occurred_at DESC"
        return conn.execute(q, params).fetchall()

@router.post("/touchpoints")
def log_touchpoint(payload: TouchpointCreate, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    if actor:
        payload.user_id = actor["id"]  # never trust a client-supplied author
    with get_db() as conn:
        tpid = f"tp_{uuid.uuid4().hex[:8]}"
        today_str = date.today().isoformat()
        followup_str = (date.today() + timedelta(days=3)).isoformat()
        when = (payload.occurred_at or "")[:10] or today_str
        try:
            date.fromisoformat(when)
        except ValueError:
            raise HTTPException(status_code=400, detail="Date must be YYYY-MM-DD")
        is_future = when > today_str

        # A log opened from a contact belongs to that contact's partnership, so it shows on the record and in the sheets
        if payload.contact_id and not payload.deal_id:
            link = conn.execute("""
                SELECT d.id FROM deals d JOIN contacts c ON c.id = ?
                WHERE d.contact_id = c.id OR (c.company_id IS NOT NULL AND d.company_id = c.company_id)
                ORDER BY CASE WHEN d.contact_id = c.id THEN 0 ELSE 1 END, d.updated_at DESC LIMIT 1
            """, (payload.contact_id,)).fetchone()
            if link:
                payload.deal_id = link["id"]
        if payload.deal_id and not payload.contact_id:
            d0 = conn.execute("SELECT contact_id FROM deals WHERE id = ?", (payload.deal_id,)).fetchone()
            if not d0:
                raise HTTPException(status_code=404, detail="Partnership not found")
            payload.contact_id = d0["contact_id"]

        conn.execute("""
            INSERT INTO touchpoints (id, contact_id, deal_id, channel, direction, outcome, note, user_id, occurred_at, sama_side, their_side)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (tpid, payload.contact_id, payload.deal_id, payload.channel, payload.direction, payload.outcome, payload.note,
              payload.user_id, when, (payload.sama_side or "").strip() or None, (payload.their_side or "").strip() or None))
        record_audit(conn, entity="deal" if payload.deal_id else "contact", entity_id=payload.deal_id or payload.contact_id or tpid, action=f"Logged {payload.channel}", diff={"outcome": payload.outcome, "note": (payload.note or "")[:120], "date": when}, user_id=payload.user_id)

        if payload.deal_id:
            now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")
            if not is_future:
                # Keep "last activity" current (never move it backwards for a back-dated log)
                conn.execute("UPDATE deals SET last_activity_at = ?, updated_at = ? WHERE id = ? AND (last_activity_at IS NULL OR last_activity_at < ?)",
                             (when, now_iso, payload.deal_id, when))
                if (payload.direction or "").lower() in ("received", "inbound") or payload.channel == "Meeting":
                    conn.execute("UPDATE deals SET temperature = 'Warm' WHERE id = ? AND temperature = 'Gone quiet'", (payload.deal_id,))
            elif payload.channel == "Meeting":
                # A planned meeting fills "Upcoming meeting / deadline" in the consolidated sheet
                label = datetime.fromisoformat(when).strftime("%d %b %Y").lstrip("0")
                first_line = (payload.note or "").strip().split("\n")[0][:80]
                conn.execute("UPDATE deals SET upcoming_meeting = ?, updated_at = ? WHERE id = ?",
                             (f"{label}: {first_line}" if first_line else label, now_iso, payload.deal_id))

        # A held meeting moves the partnership to its "meeting held" stage (if the pipeline has one)
        stage_moved = None
        if payload.deal_id and payload.channel == "Meeting" and (payload.outcome or "").lower() == "held" and not is_future:
            from ..services.partnership_service import apply_meeting_milestone
            stage_moved = apply_meeting_milestone(conn, payload.deal_id)
            if stage_moved:
                record_audit(conn, entity="deal", entity_id=payload.deal_id, action="Stage moved (meeting held)",
                             diff={"stage": [stage_moved["from"], stage_moved["to"]]}, user_id=payload.user_id)

        # Update contact touch counter
        if payload.contact_id:
            conn.execute("UPDATE contacts SET outreach_touches = COALESCE(outreach_touches, 0) + 1, last_contacted = ? WHERE id = ?", (today_str, payload.contact_id))

        # Auto-create follow-up task +3 days out
        task_id = None
        if payload.auto_followup and payload.outcome not in ("Not interested", "Bounced"):
            task_id = f"tsk_{uuid.uuid4().hex[:8]}"
            subject = f"Follow-up (+3d) via {payload.channel}"
            if is_future:  # planned meeting: follow up the day after it
                followup_str = (date.fromisoformat(when) + timedelta(days=1)).isoformat()
                subject = "Follow up after meeting"
            conn.execute("""
                INSERT INTO tasks (id, subject, due_at, priority, status, owner_id, related_type, related_id)
                VALUES (?, ?, ?, 'Medium', 'Pending', ?, ?, ?)
            """, (task_id, subject, followup_str, payload.user_id,
                  "deal" if payload.deal_id else "contact", payload.deal_id or payload.contact_id))

        return {"id": tpid, "followup_task_id": task_id, "status": "logged", "stage_moved": stage_moved}
