"""
Partnerships API. Records live in the `deals` table for backward compatibility, but every
user-facing label is NGO language (partnership / application, contribution, partner onboarded).
"""
from datetime import date, timedelta, datetime, timezone
from fastapi import APIRouter, HTTPException, Header
from typing import Optional
import json
import uuid
from ..database import get_db, resolve_scoped_actor
from ..models import DealCreate, DealUpdate
from ..services import lookup_service as lk
from ..services.partnership_service import DEAL_SELECT, normalize_types, donation_label
from .audits import record_audit

router = APIRouter(prefix="/api/deals", tags=["Partnerships"])

_JSON_FIELDS = {"tags", "contribution_types", "programmes", "collaborators"}


def _now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _validate_choice(value, allowed, label):
    if value in (None, ""):
        return None
    if value not in allowed:
        raise HTTPException(status_code=400, detail=f"{label} must be one of: {', '.join(allowed)}")
    return value


def _check_can_edit(actor, deal_row):
    if actor and actor["is_member"] and deal_row.get("owner_id") not in (None, actor["id"]):
        raise HTTPException(status_code=403, detail="You can only edit records you own")


@router.get("")
def list_deals(pipeline_id: Optional[str] = None, owner_id: Optional[str] = None, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    effective_owner = actor["id"] if (actor and actor["is_member"]) else owner_id
    with get_db() as conn:
        query = DEAL_SELECT + " WHERE 1=1"
        params = []
        if pipeline_id and pipeline_id != "master":
            query += " AND d.pipeline_id = ?"
            params.append(pipeline_id)
        if effective_owner and effective_owner != "all":
            query += " AND d.owner_id = ?"
            params.append(effective_owner)
        query += " ORDER BY COALESCE(d.next_step_due, d.closing_date) ASC"
        return conn.execute(query, params).fetchall()


@router.get("/{deal_id}")
def get_deal(deal_id: str, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        deal = conn.execute(DEAL_SELECT + " WHERE d.id = ?", (deal_id,)).fetchone()
        if not deal:
            raise HTTPException(status_code=404, detail="Record not found")
        if actor and actor["is_member"] and deal.get("owner_id") != actor["id"]:
            raise HTTPException(status_code=403, detail="Access restricted to your own records")
        return deal


@router.get("/{deal_id}/sheet-rows")
def get_sheet_rows(deal_id: str, x_user_id: Optional[str] = Header(default=None)):
    """The original rows this record was imported from, exactly as they were in the sheets."""
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        deal = conn.execute("SELECT id, owner_id FROM deals WHERE id = ?", (deal_id,)).fetchone()
        if not deal:
            raise HTTPException(status_code=404, detail="Record not found")
        if actor and actor["is_member"] and deal.get("owner_id") != actor["id"]:
            raise HTTPException(status_code=403, detail="Access restricted to your own records")
        rows = conn.execute("SELECT * FROM sheet_rows WHERE deal_id = ? ORDER BY workbook, tab, row_number", (deal_id,)).fetchall()
        for r in rows:
            r["data"] = lk._decode(r.get("data")) or {}
        return rows


@router.post("")
def create_deal(payload: DealCreate, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        temperature = _validate_choice(payload.temperature, lk.values(conn, "temperature"), "Temperature")
        priority = _validate_choice(payload.priority, lk.values(conn, "priority"), "Priority")
        # 1. Owner: members always own what they create; admins may assign
        owner_id = actor["id"] if (actor and actor["is_member"]) else (payload.owner_id or (actor["id"] if actor else None))
        if owner_id and not conn.execute("SELECT id FROM users WHERE id = ?", (owner_id,)).fetchone():
            email_match = conn.execute("SELECT id FROM users WHERE LOWER(email) = LOWER(?)", (owner_id,)).fetchone()
            owner_id = email_match["id"] if email_match else (actor["id"] if actor else None)

        # 2. Organisation: existing id, existing name, or create
        company_id = payload.company_id
        if company_id:
            existing_c = conn.execute("SELECT id FROM companies WHERE id = ?", (company_id,)).fetchone()
            if existing_c:
                company_id = existing_c["id"]
            else:
                name_match = conn.execute("SELECT id FROM companies WHERE LOWER(name) = LOWER(?)", (company_id.strip(),)).fetchone()
                if name_match:
                    company_id = name_match["id"]
                else:
                    new_cid = f"c_{uuid.uuid4().hex[:8]}"
                    conn.execute(
                        "INSERT INTO companies (id, name, owner_id, category) VALUES (?, ?, ?, ?)",
                        (new_cid, company_id.strip(), owner_id, payload.category),
                    )
                    company_id = new_cid

        # 3. Contact: existing id, existing name at this org, or create
        contact_id = payload.contact_id
        if contact_id:
            existing_ct = conn.execute("SELECT id FROM contacts WHERE id = ?", (contact_id,)).fetchone()
            if existing_ct:
                contact_id = existing_ct["id"]
            else:
                parts = contact_id.strip().split(" ", 1)
                first_n, last_n = parts[0], (parts[1] if len(parts) > 1 else "")
                name_match = conn.execute(
                    "SELECT id FROM contacts WHERE LOWER(first_name) = LOWER(?) AND LOWER(last_name) = LOWER(?) AND (company_id = ? OR ? IS NULL)",
                    (first_n, last_n, company_id, company_id),
                ).fetchone()
                if name_match:
                    contact_id = name_match["id"]
                else:
                    new_ctid = f"ct_{uuid.uuid4().hex[:8]}"
                    conn.execute(
                        "INSERT INTO contacts (id, first_name, last_name, company_id, owner_id) VALUES (?, ?, ?, ?, ?)",
                        (new_ctid, first_n, last_n, company_id, owner_id),
                    )
                    contact_id = new_ctid

        # 4. Stage must belong to the chosen pipeline
        stage = conn.execute("SELECT id, probability FROM stages WHERE id = ? AND pipeline_id = ?", (payload.stage_id, payload.pipeline_id)).fetchone()
        if not stage:
            stage = conn.execute("SELECT id, probability FROM stages WHERE pipeline_id = ? ORDER BY stage_order ASC LIMIT 1", (payload.pipeline_id,)).fetchone()
        if not stage:
            raise HTTPException(status_code=400, detail="Unknown pipeline")

        types = normalize_types(conn, payload.contribution_types) or normalize_types(conn, [payload.donation_type] if payload.donation_type else [])
        follow_days = int(lk.get_setting(conn, "follow_up_days", 7) or 7)
        next_due = payload.next_step_due or payload.closing_date or (date.today() + timedelta(days=follow_days)).isoformat()

        deal_id = f"d_{uuid.uuid4().hex[:8]}"
        conn.execute("""
            INSERT INTO deals (id, title, contact_id, company_id, pipeline_id, stage_id, amount, currency, probability,
                               closing_date, owner_id, source, donation_type, contribution_types, programmes, priority,
                               temperature, category, discussing, current_status, next_step, next_step_due,
                               first_contact_at, last_activity_at, tags, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            deal_id, payload.title.strip(), contact_id, company_id, payload.pipeline_id, stage["id"],
            payload.amount or 0, payload.currency or "₹", stage["probability"], next_due, owner_id,
            payload.source or "Outreach", donation_label(types), json.dumps(types), json.dumps(payload.programmes or []),
            priority, temperature, payload.category, payload.discussing, payload.current_status,
            payload.next_step, next_due, date.today().isoformat(), date.today().isoformat(),
            json.dumps(payload.tags or []), _now_iso(),
        ))

        # 5. Pasted conversation context becomes the first timeline entry
        if payload.conversation_notes and payload.conversation_notes.strip():
            conn.execute("""
                INSERT INTO touchpoints (id, contact_id, deal_id, channel, direction, outcome, note, user_id, source)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Manual')
            """, (f"tp_{uuid.uuid4().hex[:8]}", contact_id, deal_id, "Note", "Received", "Conversation context",
                  payload.conversation_notes.strip(), owner_id))

        # 6. Next step becomes a task so it shows up in "My day"
        if payload.next_step and payload.next_step.strip():
            conn.execute("""
                INSERT INTO tasks (id, subject, due_at, priority, status, owner_id, related_type, related_id)
                VALUES (?, ?, ?, ?, 'Pending', ?, 'deal', ?)
            """, (f"tsk_{uuid.uuid4().hex[:8]}", payload.next_step.strip()[:220], next_due,
                  lk.task_priority_for(conn, priority, temperature), owner_id, deal_id))

        record_audit(conn, entity="deal", entity_id=deal_id, action="Created record",
                     diff={"title": payload.title, "stage_id": stage["id"]}, user_id=actor["id"] if actor else owner_id)
        return {"id": deal_id, "status": "created"}


@router.patch("/{deal_id}")
def update_deal(deal_id: str, payload: DealUpdate, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        prev = conn.execute("SELECT * FROM deals WHERE id = ?", (deal_id,)).fetchone()
        if not prev:
            raise HTTPException(status_code=404, detail="Record not found")
        _check_can_edit(actor, prev)

        updates = payload.dict(exclude_unset=True)
        if actor and actor["is_member"] and "owner_id" in updates and updates["owner_id"] != actor["id"]:
            raise HTTPException(status_code=403, detail="Only admins can reassign records")
        if "temperature" in updates:
            updates["temperature"] = _validate_choice(updates["temperature"], lk.values(conn, "temperature"), "Temperature")
        if "priority" in updates:
            updates["priority"] = _validate_choice(updates["priority"], lk.values(conn, "priority"), "Priority")
        if updates.get("outreach_channel"):
            from ..services import channel_service as chs
            updates["outreach_channel"] = chs.canonical_for_record(conn, updates["outreach_channel"])
        if "contribution_types" in updates:
            updates["contribution_types"] = normalize_types(conn, updates["contribution_types"])
            updates["donation_type"] = donation_label(updates["contribution_types"])
        if "stage_id" in updates:
            st = conn.execute("SELECT id, probability, stage_type FROM stages WHERE id = ? AND pipeline_id = ?",
                              (updates["stage_id"], prev["pipeline_id"])).fetchone()
            if not st:
                raise HTTPException(status_code=400, detail="That stage does not belong to this pipeline")
            updates.setdefault("probability", st["probability"])
            if st["stage_type"] != "open":
                updates.setdefault("temperature", None)
        if "next_step_due" in updates and updates["next_step_due"]:
            updates["closing_date"] = updates["next_step_due"]
        if "needs_leadership" in updates and updates["needs_leadership"] is not None:
            updates["needs_leadership"] = bool(updates["needs_leadership"])

        if not updates:
            return {"status": "no_change"}
        updates["updated_at"] = _now_iso()

        fields, params = [], []
        for k, v in updates.items():
            if k in _JSON_FIELDS:
                v = json.dumps(v or [])
            fields.append(f"{k} = ?")
            params.append(v)
        params.append(deal_id)
        conn.execute(f"UPDATE deals SET {', '.join(fields)} WHERE id = ?", params)

        action_label = "Updated record"
        diff_obj = {k: v for k, v in updates.items() if k != "updated_at"}
        if "stage_id" in updates and updates["stage_id"] != prev["stage_id"]:
            old_st = conn.execute("SELECT name FROM stages WHERE id = ?", (prev["stage_id"],)).fetchone()
            new_st = conn.execute("SELECT name FROM stages WHERE id = ?", (updates["stage_id"],)).fetchone()
            action_label = "Stage changed"
            diff_obj = {"from": old_st["name"] if old_st else prev["stage_id"],
                        "to": new_st["name"] if new_st else updates["stage_id"], "title": prev["title"]}
            if updates.get("lost_reason"):
                diff_obj["reason"] = updates["lost_reason"]
        record_audit(conn, entity="deal", entity_id=deal_id, action=action_label, diff=diff_obj,
                     user_id=actor["id"] if actor else None)
        return {"id": deal_id, "status": "updated"}


@router.delete("/{deal_id}")
def delete_deal(deal_id: str, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        prev = conn.execute("SELECT id, title, owner_id FROM deals WHERE id = ?", (deal_id,)).fetchone()
        if not prev:
            raise HTTPException(status_code=404, detail="Record not found")
        _check_can_edit(actor, prev)
        # The record's own history goes with it (contributions cascade in the schema).
        # Emails stay in the mailbox, unlinked.
        conn.execute("DELETE FROM tasks WHERE related_type = 'deal' AND related_id = ?", (deal_id,))
        conn.execute("DELETE FROM touchpoints WHERE deal_id = ?", (deal_id,))
        conn.execute("DELETE FROM sheet_rows WHERE deal_id = ?", (deal_id,))
        conn.execute("DELETE FROM deals WHERE id = ?", (deal_id,))
        record_audit(conn, entity="deal", entity_id=deal_id, action="Deleted record",
                     diff={"title": prev["title"]}, user_id=actor["id"] if actor else None)
        return {"id": deal_id, "status": "deleted"}
