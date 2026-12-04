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
from ..services import sheet_import_service as sheet_import
from ..security import require_admin
from ..config import settings
import base64

router = APIRouter(prefix="/api/integrations", tags=["Integrations & Sheet Sync"])


class SheetImportRequest(BaseModel):
    sheet_id: Optional[str] = None          # defaults to OUTREACH_SHEET_ID
    include_tracker_csv: bool = True        # merge the bundled per-owner tracker (emails, phones, priority)


class UploadedSheet(BaseModel):
    name: str
    content_b64: str


class SheetUploadRequest(BaseModel):
    files: List[UploadedSheet]


def _tabs_from_upload(f: UploadedSheet) -> Dict[str, Any]:
    raw = base64.b64decode(f.content_b64.split(",", 1)[-1])
    if len(raw) > 15 * 1024 * 1024:
        raise HTTPException(status_code=413, detail=f"{f.name} is larger than 15 MB")
    name = f.name.lower()
    if name.endswith((".xlsx", ".xlsm")) or raw[:2] == b"PK":
        return sheet_import.parse_xlsx(raw)
    text = raw.decode("utf-8", errors="replace")
    if "## Sheet name:" in text:
        return sheet_import.parse_text_export(text)
    raise HTTPException(status_code=400, detail=f"{f.name}: upload the Google Sheet downloaded as .xlsx (File > Download > Microsoft Excel)")


@router.post("/sheet-import")
def import_from_google_sheet(payload: Optional[SheetImportRequest] = None, x_user_id: Optional[str] = Header(default=None)):
    """Admin: import the consolidated outreach sheet straight from Google (works while it is link-shared)."""
    actor = resolve_scoped_actor(x_user_id)
    require_admin(actor)
    payload = payload or SheetImportRequest()
    from ..services import lookup_service as lk
    with get_db() as conn:
        sheet_id = payload.sheet_id or lk.get_setting(conn, "outreach_sheet_id", settings.OUTREACH_SHEET_ID)
        gids = lk.get_setting(conn, "sheet_tab_gids", {}) or {}
    try:
        tabs = sheet_import.fetch_google_tabs(sheet_id, gids)
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e))
    tracker = sheet_import.load_bundled_tracker_rows() if payload.include_tracker_csv else []
    return sheet_import.run_import(tabs, tracker, run_by=actor["id"], source_label="google")


@router.post("/sheet-import/upload")
def import_from_uploaded_sheets(payload: SheetUploadRequest, x_user_id: Optional[str] = Header(default=None)):
    """
    Admin: import from uploaded files. Accepts the consolidated view (.xlsx) and/or the per-owner
    'Outreach Tracker - Active Conversations' (.xlsx). Both are merged by organisation name.
    """
    actor = resolve_scoped_actor(x_user_id)
    require_admin(actor)
    if not payload.files:
        raise HTTPException(status_code=400, detail="Attach at least one file")
    consolidated: Dict[str, Any] = {}
    tracker_rows: List[Dict[str, str]] = []
    for f in payload.files[:4]:
        tabs = _tabs_from_upload(f)
        if any(t in tabs for t in ("Prospects", "Existing partners", "Meetings & calls")):
            consolidated.update(tabs)
        rows = sheet_import.tracker_rows_from_tabs({k: v for k, v in tabs.items() if k not in ("Summary", "Existing partners", "Prospects", "Meetings & calls")})
        tracker_rows.extend(rows)
    if not consolidated and not tracker_rows:
        raise HTTPException(status_code=400, detail="No recognisable tabs found (expected 'Prospects' / 'Existing partners' or owner tabs with a 'Company' column)")
    if not tracker_rows:
        tracker_rows = sheet_import.load_bundled_tracker_rows()
    return sheet_import.run_import(consolidated, tracker_rows, run_by=actor["id"], source_label="upload")


@router.get("/sheet-import/history")
def import_history(x_user_id: Optional[str] = Header(default=None)):
    require_admin(resolve_scoped_actor(x_user_id))
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM sync_runs ORDER BY started_at DESC LIMIT 20").fetchall()
    for r in rows:
        if isinstance(r.get("summary"), str):
            try:
                r["summary"] = json.loads(r["summary"])
            except Exception:
                pass
    return rows


@router.get("/sheet-import/coverage")
def import_coverage(x_user_id: Optional[str] = Header(default=None)):
    """Admin: data check. Is every cell of the imported sheets stored in the CRM?"""
    require_admin(resolve_scoped_actor(x_user_id))
    with get_db() as conn:
        return sheet_import.coverage_report(conn)


@router.post("/sheet-sync")
def legacy_sheet_sync():
    """Replaced by /api/integrations/sheet-import."""
    raise HTTPException(status_code=410, detail="Use 'Import outreach sheet' (POST /api/integrations/sheet-import)")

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
    """SamaTracker sync is disabled; CRM syncs from Google Sheets."""
    return {"status": "disabled", "processed_slots": 0, "conversations_synced": 0, "remaining_slots": 0}

@router.post("/ai-conversation-ingest")
def ingest_conversation_context(payload: ConversationIngestRequest, x_user_id: Optional[str] = Header(default=None)):
    """
    Dynamically ingest ongoing conversation context logged in SamaTracker or external chats.
    Uses Gemini AI to parse the conversation into structured CRM entities (Partner, Contact, Initiative, Touchpoint, Tasks).
    """
    raw_text = payload.raw_text.strip()
    if not raw_text:
        raise HTTPException(status_code=400, detail="Conversation text is required")

    with get_db() as _c:
        from ..services.tracker_sync_service import crm_vocabulary
        vocab = crm_vocabulary(_c)
    system_instruction = (
        "You are Sama CRM's AI Intelligence Engine. Your job is to extract structured outreach and partnership context "
        "from team tracker updates, meeting notes, call summaries, or WhatsApp conversations.\n"
        "Analyze the provided text and output ONLY valid JSON in this exact structure without markdown backticks:\n"
        "{\n"
        "  \"partner_organization\": \"Organization name (or 'General Outreach' if not mentioned)\",\n"
        "  \"contact_name\": \"Contact person's full name (or '' if none)\",\n"
        "  \"initiative_title\": \"Concise title for this partnership initiative\",\n"
        "  \"donation_type\": \"What they may give, any of: " + vocab["types"].replace('"', "'") + " (comma-separated)\",\n"
        "  \"estimated_grant_amount\": 0,\n"
        "  \"pipeline_id\": " + vocab["pipelines"] + ",\n"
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
            "donation_type": "",
            "estimated_grant_amount": 0,
            "pipeline_id": None,
            "conversation_summary": raw_text,
            "next_action": "Follow up on conversation context",
            "next_action_due_days": 3
        }

    # Resolve owner: the named owner if given, else whoever is logging this
    actor = resolve_scoped_actor(x_user_id)
    owner_id = actor["id"] if actor else None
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

            # 3. The organisation's existing record in that pipeline, or a new one in an active stage
            from ..services.record_rules import resolve_pipeline, pick_open_stage, contribution_types_for
            from ..services.partnership_service import donation_label
            from datetime import date, timedelta
            pipe_id = resolve_pipeline(conn, extracted.get("pipeline_id"))
            types = contribution_types_for(conn, str(extracted.get("donation_type") or ""), payload.raw_text[:2000])
            found = conn.execute("SELECT id FROM deals WHERE company_id = ? AND pipeline_id = ? ORDER BY created_at DESC LIMIT 1",
                                 (company_id, pipe_id)).fetchone()
            if found:
                deal_id = found["id"]
                conn.execute("UPDATE deals SET last_activity_at = ? WHERE id = ?", (date.today().isoformat(), deal_id))
            else:
                stage = pick_open_stage(conn, pipe_id, 2)
                deal_id = f"d_{uuid.uuid4().hex[:6]}"
                title = extracted.get("initiative_title") or org_name
                amount = extracted.get("estimated_grant_amount") or 0
                closing = (date.today() + timedelta(days=30)).isoformat()
                conn.execute("""
                    INSERT INTO deals (id, title, contact_id, company_id, pipeline_id, stage_id, amount, closing_date, owner_id, source,
                                       donation_type, contribution_types, last_activity_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (deal_id, title, contact_id, company_id, pipe_id, stage["id"], amount, closing, owner_id,
                      payload.source or "AI conversation ingest", donation_label(types), json.dumps(types), date.today().isoformat()))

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
