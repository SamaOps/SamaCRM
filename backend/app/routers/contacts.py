from fastapi import APIRouter, HTTPException, Header
from typing import List, Optional
import json
import uuid
from ..database import get_db, resolve_scoped_actor
from ..models import ContactCreate, ContactPatch
from .audits import record_audit

router = APIRouter(prefix="/api/contacts", tags=["Contacts"])

@router.get("")
def list_contacts(search: Optional[str] = None, owner_id: Optional[str] = None, unreached: Optional[bool] = False, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    effective_owner = actor["id"] if (actor and actor["is_member"]) else owner_id
    with get_db() as conn:
        query = """
            SELECT ct.*, c.name as company_name, u.name as owner_name
            FROM contacts ct
            LEFT JOIN companies c ON ct.company_id = c.id
            LEFT JOIN users u ON ct.owner_id = u.id
            WHERE 1=1
        """
        params = []
        if search:
            query += " AND (LOWER(ct.first_name) LIKE LOWER(?) OR LOWER(ct.last_name) LIKE LOWER(?) OR LOWER(ct.email) LIKE LOWER(?))"
            s = f"%{search}%"
            params.extend([s, s, s])
        if effective_owner and effective_owner != "all":
            query += " AND (ct.owner_id = ? OR ct.id IN (SELECT contact_id FROM deals WHERE owner_id = ? AND contact_id IS NOT NULL))"
            params.extend([effective_owner, effective_owner])
        if unreached:
            query += " AND (ct.outreach_touches = 0 OR ct.outreach_touches IS NULL)"
        query += " ORDER BY ct.created_at DESC"
        return conn.execute(query, params).fetchall()

@router.get("/{contact_id}")
def get_contact(contact_id: str):
    with get_db() as conn:
        ct = conn.execute("SELECT * FROM contacts WHERE id = ?", (contact_id,)).fetchone()
        if not ct:
            raise HTTPException(status_code=404, detail="Contact not found")
        # Fetch related deals
        deals = conn.execute("SELECT * FROM deals WHERE contact_id = ?", (contact_id,)).fetchall()
        touches = conn.execute("SELECT * FROM touchpoints WHERE contact_id = ? ORDER BY occurred_at DESC", (contact_id,)).fetchall()
        return {"contact": ct, "deals": deals, "touchpoints": touches}

@router.post("")
def create_contact(payload: ContactCreate, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    effective_owner = actor["id"] if (actor and actor["is_member"]) else (payload.owner_id or (actor["id"] if actor else None))
    with get_db() as conn:
        # Duplicate detection
        if payload.email:
            existing = conn.execute("SELECT id, first_name, last_name FROM contacts WHERE email = ?", (payload.email,)).fetchone()
            if existing:
                raise HTTPException(status_code=409, detail=f"A contact with email '{payload.email}' already exists: {existing['first_name']} {existing['last_name']}")

        company_id = payload.company_id
        if company_id:
            # Check if company_id is an existing ID or name
            comp_exists = conn.execute("SELECT id FROM companies WHERE id = ?", (company_id,)).fetchone()
            if not comp_exists:
                name_match = conn.execute("SELECT id FROM companies WHERE LOWER(name) = LOWER(?)", (company_id,)).fetchone()
                if name_match:
                    company_id = name_match["id"]
                else:
                    new_cid = f"c_{uuid.uuid4().hex[:6]}"
                    conn.execute("INSERT INTO companies (id, name, owner_id) VALUES (?, ?, ?)", (new_cid, company_id, effective_owner))
                    company_id = new_cid

        ct_id = f"ct_{uuid.uuid4().hex[:6]}"
        conn.execute("""
            INSERT INTO contacts (id, first_name, last_name, email, phone, whatsapp, linkedin, title, company_id, source, owner_id, status, tags)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            ct_id, payload.first_name, payload.last_name, payload.email, payload.phone,
            payload.whatsapp or payload.phone, payload.linkedin, payload.title,
            company_id, payload.source, effective_owner, payload.status,
            json.dumps(payload.tags)
        ))
        return {"id": ct_id, "status": "created"}

def _can_edit_contact(conn, actor, ct):
    if not actor or not actor["is_member"]:
        return True
    return ct.get("owner_id") == actor["id"] or bool(conn.execute(
        "SELECT id FROM deals WHERE (contact_id = ? OR company_id = ?) AND owner_id = ?",
        (ct["id"], ct.get("company_id"), actor["id"])).fetchone())


@router.patch("/{contact_id}")
def update_contact(contact_id: str, payload: ContactPatch, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    updates = payload.dict(exclude_unset=True)
    with get_db() as conn:
        ct = conn.execute("SELECT * FROM contacts WHERE id = ?", (contact_id,)).fetchone()
        if not ct:
            raise HTTPException(status_code=404, detail="Contact not found")
        if not _can_edit_contact(conn, actor, ct):
            raise HTTPException(status_code=403, detail="You can only edit contacts you work with")
        if actor and actor["is_member"]:
            updates.pop("owner_id", None)
        if "first_name" in updates and not (updates["first_name"] or "").strip():
            raise HTTPException(status_code=400, detail="First name is required")
        if updates.get("email"):
            updates["email"] = updates["email"].strip().lower()
            dup = conn.execute("SELECT id FROM contacts WHERE LOWER(email) = ? AND id != ?", (updates["email"], contact_id)).fetchone()
            if dup:
                raise HTTPException(status_code=409, detail="Another contact already has this email")
        if not updates:
            return {"status": "no_change"}
        conn.execute(f"UPDATE contacts SET {', '.join(k + ' = ?' for k in updates)} WHERE id = ?", list(updates.values()) + [contact_id])
        record_audit(conn, entity="contact", entity_id=contact_id, action="Contact updated", diff=updates, user_id=actor["id"] if actor else None)
        return {"id": contact_id, "status": "updated"}


@router.delete("/{contact_id}")
def delete_contact(contact_id: str, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        ct = conn.execute("SELECT * FROM contacts WHERE id = ?", (contact_id,)).fetchone()
        if not ct:
            raise HTTPException(status_code=404, detail="Contact not found")
        if not _can_edit_contact(conn, actor, ct):
            raise HTTPException(status_code=403, detail="You can only delete contacts you work with")
        conn.execute("UPDATE deals SET contact_id = NULL WHERE contact_id = ?", (contact_id,))
        conn.execute("DELETE FROM contacts WHERE id = ?", (contact_id,))
        record_audit(conn, entity="contact", entity_id=contact_id, action="Contact deleted",
                     diff={"name": f"{ct['first_name']} {ct.get('last_name') or ''}".strip()}, user_id=actor["id"] if actor else None)
        return {"id": contact_id, "status": "deleted"}
