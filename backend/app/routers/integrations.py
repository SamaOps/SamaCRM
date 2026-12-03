import os
import re
import json
import uuid
import sqlite3
from pathlib import Path
from typing import Optional, List, Dict, Any
from fastapi import APIRouter, HTTPException, Header
from pydantic import BaseModel

from ..database import get_db, resolve_scoped_actor
from ..services.gemini_service import gemini_service
from ..services.tracker_sync_service import sync_from_tracker, get_tracker_feed_data
from ..services.sheet_sync_service import sync_from_google_sheet

router = APIRouter(prefix="/api/integrations", tags=["Integrations & Sheet Sync"])


@router.post("/sheet-sync")
def trigger_sheet_sync(clear_samatracker: bool = False):
    """Syncs Partner Organizations, Contacts, Initiatives, Meetings, and Tasks from the live Google Sheet."""
    return sync_from_google_sheet(clear_samatracker=clear_samatracker)

class ConversationIngestRequest(BaseModel):
    raw_text: str
    source: Optional[str] = "Tracker Slot"
    owner_email: Optional[str] = None
    deal_id: Optional[str] = None
    channel: Optional[str] = "Meeting"

class TrackerSyncRequest(BaseModel):
    since_date: Optional[str] = None
    max_slots: Optional[int] = 10
    force_resync: Optional[bool] = False

@router.get("/tracker-feed")
def tracker_feed(since_date: Optional[str] = None, x_user_id: Optional[str] = Header(default=None)):
    """
    Live SamaTracker outreach metrics and chronological conversation feed from since_date (default 2026-11-24).
    Scoped to the logged-in Member's own tracker entries if Member; full team for Admin.
    """
    actor = resolve_scoped_actor(x_user_id)
    user_email = actor["email"] if (actor and actor["is_member"]) else None
    try:
        return get_tracker_feed_data(since_date=since_date, user_email=user_email)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to read SamaTracker feed: {str(e)}")

@router.post("/tracker-sync")
def trigger_tracker_sync(payload: Optional[TrackerSyncRequest] = None):
    """
    Dynamically syncs new or updated SamaTracker outreach slots into Sama CRM
    (Partner Organizations, Contacts, Initiatives, Touchpoints, and Tasks).
    """
    req = payload or TrackerSyncRequest()
    try:
        return sync_from_tracker(
            since_date=req.since_date,
            max_slots=req.max_slots or 10,
            force_resync=bool(req.force_resync),
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"SamaTracker sync failed: {str(e)}")

@router.post("/ai-conversation-ingest")
def ingest_conversation_context(payload: ConversationIngestRequest):
    """
    Dynamically ingest ongoing conversation context logged in SamaTracker or external chats.
    Uses Gemini AI to parse the conversation into structured CRM entities (Partner, Contact, Initiative, Touchpoint, Tasks).
    """
    raw_text = payload.raw_text.strip()
    if not raw_text:
        raise HTTPException(status_code=400, detail="Conversation text is required")

    system_instruction = (
        "You are Sama CRM's AI Intelligence Engine. Your job is to extract structured outreach and partnership context "
        "from team tracker updates, meeting notes, call summaries, or WhatsApp conversations.\n"
        "Analyze the provided text and output ONLY valid JSON in this exact structure without markdown backticks:\n"
        "{\n"
        "  \"partner_organization\": \"Organization name (or 'General Outreach' if not mentioned)\",\n"
        "  \"contact_name\": \"Contact person's full name (or '' if none)\",\n"
        "  \"initiative_title\": \"Concise title for this partnership initiative\",\n"
        "  \"donation_type\": \"One of: 'CSR Funds', 'Laptops & Hardware Devices', 'Both (CSR Funds + Laptops)', 'Employee Volunteering / Mentorship', 'Pro Bono / In-Kind Support'\",\n"
        "  \"estimated_grant_amount\": 0,\n"
        "  \"pipeline_id\": \"corporate\" or \"ngo\" or \"grants\",\n"
        "  \"conversation_summary\": \"Clean 1-2 sentence executive summary of what was discussed\",\n"
        "  \"next_action\": \"Follow-up action item (or '' if none)\",\n"
        "  \"next_action_due_days\": 3\n"
        "}"
    )

    prompt = f"Parse this ongoing conversation / tracker update into structured Sama CRM context:\n\n{raw_text}"
    ai_raw = gemini_service.generate_content(prompt, system_instruction)

    # Clean JSON output
    cleaned_json = re.sub(r"```json\s*", "", ai_raw)
    cleaned_json = re.sub(r"```\s*$", "", cleaned_json).strip()

    try:
        extracted = json.loads(cleaned_json)
    except Exception:
        # Fallback heuristic parsing
        extracted = {
            "partner_organization": "Prospective Partner",
            "contact_name": "",
            "initiative_title": raw_text[:50] + ("..." if len(raw_text) > 50 else ""),
            "donation_type": "CSR Funds",
            "estimated_grant_amount": 0,
            "pipeline_id": "corporate",
            "conversation_summary": raw_text,
            "next_action": "Follow up on conversation context",
            "next_action_due_days": 3
        }

    # Resolve owner
    owner_id = "u_ganesh"
    with get_db() as conn:
        if payload.owner_email:
            u = conn.execute("SELECT id FROM users WHERE LOWER(email) = LOWER(?)", (payload.owner_email.strip(),)).fetchone()
            if u:
                owner_id = u["id"]

        deal_id = payload.deal_id
        company_id = None
        contact_id = None

        if deal_id:
            # Attach to existing deal
            d = conn.execute("SELECT * FROM deals WHERE id = ?", (deal_id,)).fetchone()
            if d:
                contact_id = d.get("contact_id")
                company_id = d.get("company_id")
        else:
            # 1. Resolve or create partner organization
            org_name = (extracted.get("partner_organization") or "Prospective Partner").strip()
            existing_c = conn.execute("SELECT id FROM companies WHERE LOWER(name) = LOWER(?)", (org_name,)).fetchone()
            if existing_c:
                company_id = existing_c["id"]
            else:
                company_id = f"c_{uuid.uuid4().hex[:6]}"
                conn.execute("INSERT INTO companies (id, name, owner_id) VALUES (?, ?, ?)", (company_id, org_name, owner_id))

            # 2. Resolve or create contact
            contact_name = (extracted.get("contact_name") or "").strip()
            if contact_name:
                parts = contact_name.split(" ", 1)
                first_n = parts[0]
                last_n = parts[1] if len(parts) > 1 else ""
                existing_ct = conn.execute("SELECT id FROM contacts WHERE LOWER(first_name) = LOWER(?) AND LOWER(last_name) = LOWER(?)", (first_n, last_n)).fetchone()
                if existing_ct:
                    contact_id = existing_ct["id"]
                else:
                    contact_id = f"ct_{uuid.uuid4().hex[:6]}"
                    conn.execute("INSERT INTO contacts (id, first_name, last_name, company_id, owner_id) VALUES (?, ?, ?, ?, ?)", (contact_id, first_n, last_n, company_id, owner_id))

            # 3. Create or resolve deal
            pipe_id = extracted.get("pipeline_id") or "corporate"
            if pipe_id not in ("corporate", "ngo", "grants"):
                pipe_id = "corporate"
            
            # Default to second stage (Initial Connect & Capability Review or Follow-up)
            stages = conn.execute("SELECT id FROM stages WHERE pipeline_id = ? ORDER BY stage_order ASC", (pipe_id,)).fetchall()
            stage_id = stages[1]["id"] if len(stages) > 1 else stages[0]["id"]

            deal_id = f"d_{uuid.uuid4().hex[:6]}"
            title = extracted.get("initiative_title") or f"{org_name} Partnership"
            donation_type = extracted.get("donation_type") or "CSR Funds"
            amount = extracted.get("estimated_grant_amount") or 0

            from datetime import date, timedelta
            closing = (date.today() + timedelta(days=30)).isoformat()

            conn.execute("""
                INSERT INTO deals (id, title, contact_id, company_id, pipeline_id, stage_id, amount, closing_date, owner_id, source, donation_type)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (deal_id, title, contact_id, company_id, pipe_id, stage_id, amount, closing, owner_id, payload.source or "Tracker", donation_type))

        # 4. Record Touchpoint with the actual conversation context
        tp_id = f"tp_{uuid.uuid4().hex[:6]}"
        summary_note = extracted.get("conversation_summary") or raw_text
        conn.execute("""
            INSERT INTO touchpoints (id, contact_id, deal_id, channel, direction, outcome, note, user_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, (tp_id, contact_id, deal_id, payload.channel or "Tracker Slot", "Received", "Conversation Context Logged", summary_note, owner_id))

        # Update contact outreach touches and last_contacted
        if contact_id:
            from datetime import date as _date
            conn.execute("UPDATE contacts SET outreach_touches = COALESCE(outreach_touches, 0) + 1, last_contacted = ? WHERE id = ?", (_date.today().isoformat(), contact_id))

        # 5. Create follow-up task if action item found
        next_action = extracted.get("next_action")
        task_id = None
        if next_action and next_action.strip():
            task_id = f"tsk_{uuid.uuid4().hex[:6]}"
            from datetime import date, timedelta
            due_days = extracted.get("next_action_due_days") or 3
            due_date = (date.today() + timedelta(days=due_days)).isoformat()
            conn.execute("""
                INSERT INTO tasks (id, subject, due_at, priority, status, owner_id, related_type, related_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """, (task_id, next_action.strip(), due_date, "High", "Pending", owner_id, "deal", deal_id))

        return {
            "status": "success",
            "extracted_data": extracted,
            "deal_id": deal_id,
            "touchpoint_id": tp_id,
            "task_id": task_id,
            "message": f"Successfully fed ongoing conversation context into initiative '{extracted.get('initiative_title')}'!"
        }

@router.get("/tracker-candidates")
def get_tracker_candidates(since_date: Optional[str] = None):
    """
    Returns live outreach candidates from SamaTracker Postgres DB (from since_date / Nov 24 onwards).
    """
    try:
        feed = get_tracker_feed_data(since_date=since_date)
        return {"candidates": feed.get("feed", []), "total": len(feed.get("feed", []))}
    except Exception as e:
        return {"candidates": [], "error": str(e)}
