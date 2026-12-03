from fastapi import APIRouter, HTTPException, Header
from typing import List, Optional
import json
import uuid
from ..database import get_db, resolve_scoped_actor
from ..models import DealCreate, DealUpdate
from .audits import record_audit

router = APIRouter(prefix="/api/deals", tags=["Deals"])

@router.get("")
def list_deals(pipeline_id: Optional[str] = None, owner_id: Optional[str] = None, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    effective_owner = actor["id"] if (actor and actor["is_member"]) else owner_id
    with get_db() as conn:
        query = """
            SELECT d.*, c.name as company_name, ct.first_name, ct.last_name, s.name as stage_name, s.color as stage_color
            FROM deals d
            LEFT JOIN companies c ON d.company_id = c.id
            LEFT JOIN contacts ct ON d.contact_id = ct.id
            LEFT JOIN stages s ON d.stage_id = s.id
            WHERE 1=1
        """
        params = []
        if pipeline_id and pipeline_id != "master":
            query += " AND d.pipeline_id = ?"
            params.append(pipeline_id)
        if effective_owner and effective_owner != "all":
            query += " AND d.owner_id = ?"
            params.append(effective_owner)
        query += " ORDER BY d.closing_date ASC"
        return conn.execute(query, params).fetchall()

@router.get("/{deal_id}")
def get_deal(deal_id: str, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        deal = conn.execute("""
            SELECT d.*, c.name as company_name, ct.first_name, ct.last_name, ct.email as contact_email, ct.phone as contact_phone
            FROM deals d
            LEFT JOIN companies c ON d.company_id = c.id
            LEFT JOIN contacts ct ON d.contact_id = ct.id
            WHERE d.id = ?
        """, (deal_id,)).fetchone()
        if not deal:
            raise HTTPException(status_code=404, detail="Deal not found")
        if actor and actor["is_member"] and deal.get("owner_id") != actor["id"]:
            raise HTTPException(status_code=403, detail="Access restricted to your own initiatives")
        return deal

@router.post("")
def create_deal(payload: DealCreate, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        # 1. Safely resolve owner_id (force self for Member; default self if omitted for Admin)
        owner_id = actor["id"] if (actor and actor["is_member"]) else (payload.owner_id or (actor["id"] if actor else None))
        if owner_id:
            user_exists = conn.execute("SELECT id FROM users WHERE id = ?", (owner_id,)).fetchone()
            if not user_exists:
                # Try matching by email or fallback to first admin
                email_match = conn.execute("SELECT id FROM users WHERE LOWER(email) = LOWER(?)", (owner_id,)).fetchone()
                if email_match:
                    owner_id = email_match["id"]
                else:
                    first_admin = conn.execute("SELECT id FROM users WHERE role = 'Admin' ORDER BY id ASC LIMIT 1").fetchone()
                    owner_id = first_admin["id"] if first_admin else None

        # 2. Safely resolve or auto-create company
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
                    new_cid = f"c_{uuid.uuid4().hex[:6]}"
                    conn.execute("INSERT INTO companies (id, name, owner_id) VALUES (?, ?, ?)", (new_cid, company_id.strip(), owner_id))
                    company_id = new_cid

        # 3. Safely resolve or auto-create contact
        contact_id = payload.contact_id
        if contact_id:
            existing_ct = conn.execute("SELECT id FROM contacts WHERE id = ?", (contact_id,)).fetchone()
            if existing_ct:
                contact_id = existing_ct["id"]
            else:
                name_parts = contact_id.strip().split(" ", 1)
                first_n = name_parts[0]
                last_n = name_parts[1] if len(name_parts) > 1 else ""
                name_match = conn.execute("SELECT id FROM contacts WHERE LOWER(first_name) = LOWER(?) AND LOWER(last_name) = LOWER(?)", (first_n.lower(), last_n.lower())).fetchone()
                if name_match:
                    contact_id = name_match["id"]
                else:
                    new_ctid = f"ct_{uuid.uuid4().hex[:6]}"
                    conn.execute("INSERT INTO contacts (id, first_name, last_name, company_id, owner_id) VALUES (?, ?, ?, ?, ?)", (new_ctid, first_n, last_n, company_id, owner_id))
                    contact_id = new_ctid

        # 4. Resolve Stage
        stage_id = payload.stage_id
        stage_exists = conn.execute("SELECT id, probability FROM stages WHERE id = ?", (stage_id,)).fetchone()
        if not stage_exists:
            # Fallback to first stage of this pipeline
            fallback_stage = conn.execute("SELECT id, probability FROM stages WHERE pipeline_id = ? ORDER BY stage_order ASC LIMIT 1", (payload.pipeline_id,)).fetchone()
            if fallback_stage:
                stage_id = fallback_stage["id"]

        # 5. Insert Deal / Initiative
        deal_id = f"d_{uuid.uuid4().hex[:6]}"
        donation_type = payload.donation_type or "CSR Funds"
        conn.execute("""
            INSERT INTO deals (id, title, contact_id, company_id, pipeline_id, stage_id, amount, currency, probability, closing_date, owner_id, source, donation_type, tags)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            deal_id, payload.title.strip(), contact_id, company_id,
            payload.pipeline_id, stage_id, payload.amount, payload.currency or "₹",
            payload.probability, payload.closing_date, owner_id, payload.source or "Outreach",
            donation_type, json.dumps(payload.tags)
        ))

        # 6. If ongoing conversation context notes provided, automatically attach as a touchpoint!
        if payload.conversation_notes and payload.conversation_notes.strip():
            tp_id = f"tp_{uuid.uuid4().hex[:6]}"
            conn.execute("""
                INSERT INTO touchpoints (id, contact_id, deal_id, channel, direction, outcome, note, user_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """, (tp_id, contact_id, deal_id, payload.source or "Dialogue", "Received", "Ongoing Conversation Attached", payload.conversation_notes.strip(), owner_id))
            if contact_id:
                conn.execute("UPDATE contacts SET outreach_touches = outreach_touches + 1, last_contacted = CURRENT_TIMESTAMP WHERE id = ?", (contact_id,))

        record_audit(conn, entity="deal", entity_id=deal_id, action="Created Initiative", diff={"title": payload.title, "stage_id": payload.stage_id}, user_id=owner_id)
        return {"id": deal_id, "status": "created"}

@router.patch("/{deal_id}")
def update_deal(deal_id: str, payload: DealUpdate, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        prev = conn.execute("SELECT title, stage_id, owner_id, closing_date FROM deals WHERE id = ?", (deal_id,)).fetchone()
        fields = []
        params = []
        updates_dict = payload.dict(exclude_unset=True)
        for k, v in updates_dict.items():
            if k == "tags":
                v = json.dumps(v)
            fields.append(f"{k} = ?")
            params.append(v)
        if not fields:
            return {"status": "no_change"}
        params.append(deal_id)
        conn.execute(f"UPDATE deals SET {', '.join(fields)} WHERE id = ?", params)

        action_label = "Updated Initiative"
        diff_obj = dict(updates_dict)
        if prev and "stage_id" in updates_dict and updates_dict["stage_id"] != prev["stage_id"]:
            old_st = conn.execute("SELECT name FROM stages WHERE id = ?", (prev["stage_id"],)).fetchone()
            new_st = conn.execute("SELECT name FROM stages WHERE id = ?", (updates_dict["stage_id"],)).fetchone()
            action_label = "Stage Changed"
            diff_obj = {"from": old_st["name"] if old_st else prev["stage_id"], "to": new_st["name"] if new_st else updates_dict["stage_id"], "title": prev["title"]}
        record_audit(conn, entity="deal", entity_id=deal_id, action=action_label, diff=diff_obj, user_id=actor["id"] if actor else None)
        return {"id": deal_id, "status": "updated"}

@router.delete("/{deal_id}")
def delete_deal(deal_id: str, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        prev = conn.execute("SELECT title FROM deals WHERE id = ?", (deal_id,)).fetchone()
        conn.execute("DELETE FROM deals WHERE id = ?", (deal_id,))
        record_audit(conn, entity="deal", entity_id=deal_id, action="Deleted Initiative", diff={"title": prev["title"] if prev else deal_id}, user_id=actor["id"] if actor else None)
        return {"id": deal_id, "status": "deleted"}
