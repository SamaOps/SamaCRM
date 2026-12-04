import json
import re
import uuid
import time
import threading
import logging
from datetime import date, timedelta
from typing import Dict, Any, List, Optional, Tuple
from ..config import settings
from ..database import get_db
from .gemini_service import gemini_service

logger = logging.getLogger("tracker_sync")

_AUTO_SYNC_LOCK = threading.Lock()
_LAST_AUTO_SYNC_TS = 0.0
AUTO_SYNC_INTERVAL_SECONDS = 90

try:
    import psycopg2
    from psycopg2.extras import RealDictCursor
    HAS_PSYCOPG2 = True
except ImportError:
    HAS_PSYCOPG2 = False

# Internal / team-only entities that must NEVER be treated as external partner prospects
INTERNAL_SKIP_ORGS = {
    "sama", "sama digital foundation", "sdf", "carona", "ops team", "pnc team",
    "stub", "sama tracker", "samatracker", "sama crm", "samacrm", "claude",
    "apollo", "canva", "google", "whatsapp", "linkedin", "unknown", "general",
    "general outreach", "n/a", "none", "tbd", "na", "ngo partner", "ngo partners",
    "shivansh", "ashutosh (individual/partner)"
}

ORG_ALIASES = {
    "ericcson": "Ericsson",
    "barclay": "Barclays",
    "barclays": "Barclays",
    "sharechat": "ShareChat",
    "icici foundation": "ICICI Foundation",
    "icici": "ICICI Foundation",
    "atulaya vikas foundation": "Atulya Vikas Foundation",
    "atulya vikas": "Atulya Vikas Foundation",
    "atulaya": "Atulya Vikas Foundation",
    "a4cd": "Association for Community Development",
    "o-foundation": "O Foundation",
    "o foundation": "O Foundation",
    "s&p": "S&P Global",
    "s&p global": "S&P Global",
    "hcl": "HCLTech",
    "hcltech": "HCLTech",
    "gmr airports": "GMR Airports",
    "gmr": "GMR Airports",
    "firstsource": "FirstSource",
    "bajaj electricals": "Bajaj Electricals",
    "escorts kubota": "Escorts Kubota",
    "cipla foundation": "Cipla Foundation",
    "polycab india": "Polycab India",
    "apollo hospital": "Apollo Hospital",
    "tata aig": "Tata AIG",
    "samsung india research": "Samsung India Research",
    "iqvia india": "IQVIA India",
    "rspl group": "RSPL Group",
    "karo sambhav": "Karo Sambhav",
    "waste warriors society": "Waste Warriors Society",
    "bgt lawyers": "BGT Lawyers",
    "dmart": "DMart",
    "upgrad": "upGrad",
    "indiamart": "IndiaMART",
}

OUTREACH_SIGNAL_KEYWORDS = [
    "outreach", "cold call", "follow-up", "follow up", "followed up", "followed-up",
    "csr", "proposal", "mou", "laptop", "donation", "grant", "fellowship",
    "partner", "foundation", "sponsor", "barclays", "deloitte", "microsoft",
    "icici", "qualcomm", "ericsson", "ericcson", "phonepe", "gmr", "sharechat",
    "gallagher", "myntra", "cipla", "polycab", "hcl", "samsung", "apollo",
    "kpit", "bajaj", "rspl", "firstsource", "dolcera", "airbus", "karo sambhav",
    "vigyanshala", "bgt", "flipkart", "upgrad", "atulya", "waste warriors",
    "rajadighi", "rchss", "appreciation letter", "meeting with", "call with"
]


def normalize_org_name(raw_name: str) -> str:
    if not raw_name:
        return ""
    cleaned = re.sub(r"\s+", " ", raw_name).strip(" -,:;.")
    # Strip trailing qualifiers like "- Hyderabad" or ", IT Head"
    cleaned = re.sub(r"\s*[-–,]\s*(hyderabad|it head|csr.*|lead.*)$", "", cleaned, flags=re.IGNORECASE).strip()
    lower = cleaned.lower()
    if lower in INTERNAL_SKIP_ORGS:
        return ""
    if lower in ORG_ALIASES:
        return ORG_ALIASES[lower]
    return cleaned


def _get_tracker_connection():
    if not settings.TRACKER_DATABASE_URL:
        raise RuntimeError("TRACKER_DATABASE_URL is not configured")
    if not HAS_PSYCOPG2:
        raise RuntimeError("psycopg2 is required for SamaTracker sync")
    conn = psycopg2.connect(settings.TRACKER_DATABASE_URL, connect_timeout=10)
    cur = conn.cursor(cursor_factory=RealDictCursor)
    schema = settings.TRACKER_DB_SCHEMA or "sama_tracker"
    cur.execute(f"SET search_path TO {schema}, public;")
    conn.commit()
    return conn


def fetch_tracker_slots(since_date: Optional[str] = None) -> List[Dict[str, Any]]:
    start_date = since_date or settings.TRACKER_SYNC_START_DATE or "2026-11-24"
    conn = _get_tracker_connection()
    try:
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("""
            SELECT s.id AS slot_entry_id,
                   s.date AS work_date,
                   s.slot_id,
                   s.start_time,
                   s.end_time,
                   s.task_description,
                   s.updated_at AS slot_updated_at,
                   u.name AS employee_name,
                   u.email AS employee_email,
                   p.name AS project_name,
                   o.id AS outreach_id,
                   o.channel AS outreach_channel,
                   o.campaign AS outreach_campaign,
                   COALESCE(o.prospects_contacted, 0) AS prospects_contacted,
                   COALESCE(o.messages_sent, 0) AS messages_sent,
                   COALESCE(o.replies_received, 0) AS replies_received,
                   COALESCE(o.positive_replies, 0) AS positive_replies,
                   COALESCE(o.meetings_booked, 0) AS meetings_booked,
                   COALESCE(o.follow_ups_done, 0) AS follow_ups_done,
                   o.blocker,
                   o.notes AS outreach_notes
            FROM slot_entries s
            JOIN users u ON s.user_id = u.id
            LEFT JOIN projects p ON s.project_id = p.id
            LEFT JOIN outreach_slot_entries o ON o.slot_entry_id = s.id
            WHERE s.date >= %s
              AND s.is_worked = TRUE
            ORDER BY s.date ASC, s.slot_id ASC, s.id ASC
        """, (start_date,))
        rows = [dict(r) for r in cur.fetchall()]
        for r in rows:
            if r.get("slot_updated_at") is not None:
                r["slot_updated_at"] = str(r["slot_updated_at"])
        return rows
    finally:
        conn.close()


INTERNAL_DEV_NOISE_PATTERNS = [
    "sama outreach crm", "samacrm", "sama crm", "sama website", "seo checks",
    "letters to stories", "letter to stories", "nvidia models", "resolved stub issue",
    "train travel", "worked on samatracker", "fixed leave management"
]

def _is_relevant_slot(slot: Dict[str, Any], allowed_emails: set) -> bool:
    email = (slot.get("employee_email") or "").strip().lower()
    if allowed_emails and email not in allowed_emails:
        return False
    if slot.get("outreach_id"):
        return True
    desc = (slot.get("task_description") or "").lower()
    if not desc.strip():
        return False
    # Exclude purely internal engineering/CRM-building logs unless outreach_id exists
    if any(noise in desc for noise in INTERNAL_DEV_NOISE_PATTERNS):
        return False
    if email == "ganesh@thesama.in":
        return False
    return any(kw in desc for kw in OUTREACH_SIGNAL_KEYWORDS)


def crm_vocabulary(conn) -> Dict[str, str]:
    """The CRM's own lists, for the AI prompt (so new pipelines / types / programmes are used at once)."""
    from . import lookup_service as lk
    pipes = conn.execute("SELECT id, name, description FROM pipelines ORDER BY sort_order, created_at").fetchall()
    stage_lines = []
    for p in pipes:
        names = [r["name"] for r in conn.execute(
            "SELECT name FROM stages WHERE pipeline_id = ? AND stage_type = 'open' ORDER BY stage_order", (p["id"],)).fetchall()]
        stage_lines.append(f"{p['id']}: " + " | ".join(f"{i + 1} ({n})" for i, n in enumerate(names)))
    team = [ (u["name"] or "").split(" ")[0] for u in conn.execute("SELECT name FROM users").fetchall() if u.get("name")]
    return {
        "pipelines": " or ".join(f'"{p["id"]}" ({p["name"]}{": " + p["description"] if p.get("description") else ""})' for p in pipes),
        "stages": "; ".join(stage_lines),
        "types": " | ".join(f'"{v}"' for v in lk.values(conn, "contribution_type")),
        "programmes": " | ".join(f'"{p["name"]}"' for p in lk.programmes(conn)) or '""',
        "channels": " | ".join(f'"{v}"' for v in lk.values(conn, "channel")) + ' | "Meeting"',
        "team": "/".join(t for t in team if t),
    }


def _extract_conversations_with_ai(slot: Dict[str, Any], vocab: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
    """
    Uses Gemini AI to extract clean, structured external partner conversations
    from a single SamaTracker work slot.
    """
    vocab = vocab or {}
    system_instruction = (
        "You are Sama CRM's Partner Intelligence Extractor for an Indian social-impact / NGO (Sama).\n"
        "You receive a team member's daily SamaTracker work slot log.\n"
        "Extract ONLY specific, real external partner / corporate CSR / donor / NGO / grant conversations mentioned in the log.\n\n"
        "STRICT RULES:\n"
        "1. DO NOT extract internal team operations (e.g., Sama website, SamaTracker, Sama CRM, STUB, Canva designs, internal standups, train bookings, Claude, AFE internal sheets, Carona internal mentor calls, " + (vocab.get("team") or "team") + " internal syncs).\n"
        "2. DO NOT create 20 blank entries from a mass cold-blast list like 'Sent 19 new outreach mails (Teradata, CAMS, Network18...)' or '21 follow-ups (GEDU, Celebal...)' where no individual reply, call outcome, meeting, or named POC conversation happened.\n"
        "3. DO extract EVERY named external organization or POC where a concrete interaction happened: a phone call (answered, callback, voicemail/no answer with POC name/phone), meeting held/scheduled, email reply, WhatsApp follow-up, proposal sent/reworked, MoU discussion, or referral.\n"
        "4. Output ONLY valid JSON (no markdown backticks) in this schema:\n"
        "{\n"
        "  \"conversations\": [\n"
        "    {\n"
        "      \"partner_organization\": \"Clean organization name (e.g. 'ICICI Foundation', 'Qualcomm', 'Barclays', 'Karo Sambhav')\",\n"
        "      \"contact_name\": \"Full name of external POC (or '' if not mentioned)\",\n"
        "      \"contact_phone\": \"Phone number if mentioned (or '')\",\n"
        "      \"contact_email\": \"Email if mentioned (or '')\",\n"
        "      \"contact_title\": \"Role/Title like 'CSR', 'IT Head', 'CIO' (or '')\",\n"
        "      \"initiative_title\": \"Concise partnership initiative title (e.g. 'Qualcomm - Corporate CSR / Laptop Outreach')\",\n"
        "      \"pipeline_id\": " + (vocab.get("pipelines") or '""') + ",\n"
        "      \"stage_order\": position of the active stage in that pipeline (" + (vocab.get("stages") or "1 = first") + "),\n"
        "      \"donation_type\": what they may give, any of " + (vocab.get("types") or '""') + " (comma-separated if several),\n"
        "      \"program_focus\": " + (vocab.get("programmes") or '""') + " or '',\n"
        "      \"channel\": " + (vocab.get("channels") or '"Email"') + ",\n"
        "      \"outcome\": \"Short status (e.g. 'Interested', 'Callback Requested', 'Proposal Sent', 'No Answer', 'Meeting Held', 'MoU In Review')\",\n"
        "      \"conversation_summary\": \"Exact concise summary of this specific partner conversation from the log\",\n"
        "      \"next_action\": \"Concrete follow-up action if implied (e.g. 'Call tomorrow morning', 'Share proposal email') or ''\",\n"
        "      \"next_action_days\": 1\n"
        "    }\n"
        "  ],\n"
        "  \"slot_summary\": \"1-line summary of the slot\"\n"
        "}"
    )

    outreach_meta = ""
    if slot.get("outreach_id"):
        outreach_meta = (
            f"Outreach Channel: {slot.get('outreach_channel') or 'General'} | "
            f"Campaign: {slot.get('outreach_campaign') or 'N/A'} | "
            f"Prospects Contacted: {slot.get('prospects_contacted', 0)} | "
            f"Messages Sent: {slot.get('messages_sent', 0)} | "
            f"Replies: {slot.get('replies_received', 0)} | "
            f"Positive Replies: {slot.get('positive_replies', 0)} | "
            f"Meetings Booked: {slot.get('meetings_booked', 0)} | "
            f"Outreach Notes: {slot.get('outreach_notes') or 'None'}"
        )

    prompt = (
        f"Date: {slot.get('work_date')}\n"
        f"Team Member: {slot.get('employee_name')} ({slot.get('employee_email')})\n"
        f"Project: {slot.get('project_name') or 'Sama'}\n"
        f"{outreach_meta}\n\n"
        f"Work Slot Description:\n{slot.get('task_description') or ''}"
    )

    ai_raw = gemini_service.generate_json(prompt, system_instruction)
    if not ai_raw:
        return {"conversations": [], "slot_summary": "", "_failed": True}
    cleaned = re.sub(r"^```(?:json)?\s*", "", ai_raw.strip())
    cleaned = re.sub(r"\s*```$", "", cleaned).strip()

    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict) and "conversations" in parsed:
            return parsed
    except Exception as e:
        logger.warning(f"Failed to parse AI JSON for slot {slot.get('slot_entry_id')}: {e}")

    return {"conversations": [], "slot_summary": (slot.get("task_description") or "")[:120]}


def _upsert_conversation(conn, conv: Dict[str, Any], slot: Dict[str, Any], owner_id: str) -> bool:
    org_name = normalize_org_name(conv.get("partner_organization") or "")
    if not org_name:
        return False

    work_date = slot.get("work_date") or date.today().isoformat()
    slot_entry_id = slot.get("slot_entry_id")

    # 1. Upsert Company / Partner Organization
    from .record_rules import resolve_pipeline, pick_open_stage, contribution_types_for
    from .partnership_service import donation_label
    from .channel_service import canonical_for_record
    pipe_id = resolve_pipeline(conn, conv.get("pipeline_id"))
    default_industry = None  # organisation type is set in the CRM (Settings → Lists → Organisation type)

    from .record_rules import find_or_create_company
    company_id = find_or_create_company(conn, org_name, owner_id)

    # 2. Upsert Primary Contact
    contact_id = None
    contact_name = (conv.get("contact_name") or "").strip()
    phone = (conv.get("contact_phone") or "").strip() or None
    email = (conv.get("contact_email") or "").strip() or None
    title = (conv.get("contact_title") or "").strip() or None
    raw_channel = (conv.get("channel") or slot.get("outreach_channel") or "").strip()
    channel = canonical_for_record(conn, raw_channel) or raw_channel or "Note"

    if contact_name:
        parts = contact_name.split(" ", 1)
        first_n = parts[0].strip()
        last_n = parts[1].strip() if len(parts) > 1 else ""
        from .record_rules import find_contact_by_email, clean_email
        email = clean_email(email)
        existing_ct = find_contact_by_email(conn, email) or conn.execute(
            "SELECT id, phone, email, title, company_id FROM contacts WHERE LOWER(first_name) = LOWER(?) AND LOWER(last_name) = LOWER(?) AND (company_id = ? OR company_id IS NULL)",
            (first_n, last_n, company_id)
        ).fetchone()
        if existing_ct and email and find_contact_by_email(conn, email, exclude_id=existing_ct["id"]):
            email = None  # someone else already has this address
        if existing_ct:
            contact_id = existing_ct["id"]
            conn.execute(
                """
                UPDATE contacts
                SET phone = COALESCE(?, phone),
                    email = COALESCE(?, email),
                    title = COALESCE(?, title),
                    company_id = COALESCE(company_id, ?)
                WHERE id = ?
                """,
                (phone, email, title, company_id, contact_id)
            )
        else:
            contact_id = f"ct_{uuid.uuid4().hex[:6]}"
            conn.execute(
                """
                INSERT INTO contacts (id, first_name, last_name, email, phone, title, company_id, source, owner_id, status, outreach_touches, last_contacted)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'In Conversation', 0, ?)
                """,
                (contact_id, first_n, last_n, email, phone, title, company_id, channel, owner_id, work_date)
            )
    else:
        # Try finding existing primary contact for this company
        comp_ct = conn.execute("SELECT id FROM contacts WHERE company_id = ? LIMIT 1", (company_id,)).fetchone()
        if comp_ct:
            contact_id = comp_ct["id"]

    # 3. Resolve stage: an active stage of the pipeline (never a partner / declined / not-now stage)
    target_stage = pick_open_stage(conn, pipe_id, conv.get("stage_order") or 2)

    # 4. Upsert the partnership (one per organisation + pipeline)
    existing_deal = conn.execute(
        """
        SELECT d.id, d.stage_id, d.contact_id, d.contribution_types, d.outreach_channel, s.stage_order, s.stage_type
        FROM deals d
        LEFT JOIN stages s ON d.stage_id = s.id
        WHERE d.company_id = ? AND d.pipeline_id = ?
        ORDER BY d.created_at DESC LIMIT 1
        """,
        (company_id, pipe_id)
    ).fetchone()

    summary_for_types = (conv.get("conversation_summary") or "")
    types = contribution_types_for(conn, conv.get("donation_type") or "", summary_for_types)
    programmes = [conv["program_focus"]] if conv.get("program_focus") else []

    try:
        work_dt = date.fromisoformat(work_date)
    except Exception:
        work_dt = date.today()
    due_days = conv.get("next_action_days") or 7
    try:
        due_days = max(1, min(int(due_days), 60))
    except Exception:
        due_days = 7
    target_closing = (work_dt + timedelta(days=max(due_days, 14))).isoformat()

    if existing_deal:
        deal_id = existing_deal["id"]
        # Advance only while the record is active, and only forward
        if (existing_deal.get("stage_type") or "open") == "open" and target_stage["stage_order"] > (existing_deal.get("stage_order") or 0):
            conn.execute("UPDATE deals SET stage_id = ? WHERE id = ?", (target_stage["id"], deal_id))
        if contact_id and not existing_deal.get("contact_id"):
            conn.execute("UPDATE deals SET contact_id = ? WHERE id = ?", (contact_id, deal_id))
        from .partnership_service import as_list
        if types and not as_list(existing_deal.get("contribution_types")):
            conn.execute("UPDATE deals SET contribution_types = ?, donation_type = ? WHERE id = ?",
                         (json.dumps(types), donation_label(types), deal_id))
        if raw_channel and not existing_deal.get("outreach_channel"):
            conn.execute("UPDATE deals SET outreach_channel = ? WHERE id = ?", (canonical_for_record(conn, raw_channel), deal_id))
        conn.execute("UPDATE deals SET last_activity_at = ? WHERE id = ? AND (last_activity_at IS NULL OR last_activity_at < ?)",
                     (work_date, deal_id, work_date))
    else:
        deal_id = f"d_{uuid.uuid4().hex[:6]}"
        title_str = (conv.get("initiative_title") or org_name).strip()
        try:
            est_amt = float(conv.get("estimated_amount") or 0)
        except Exception:
            est_amt = 0.0
        conn.execute(
            """
            INSERT INTO deals (id, title, contact_id, company_id, pipeline_id, stage_id, amount, currency, probability, closing_date,
                               owner_id, source, donation_type, contribution_types, programmes, outreach_channel, last_activity_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, '₹', ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                deal_id, title_str, contact_id, company_id, pipe_id, target_stage["id"],
                est_amt, target_stage["probability"], target_closing, owner_id,
                "SamaTracker", donation_label(types), json.dumps(types), json.dumps(programmes),
                canonical_for_record(conn, raw_channel) if raw_channel else None, work_date
            )
        )

    # 5. Insert Touchpoint if not already synced for this slot + deal + summary prefix
    summary_text = (conv.get("conversation_summary") or "").strip()
    if summary_text:
        dup_tp = conn.execute(
            "SELECT id FROM touchpoints WHERE deal_id = ? AND tracker_slot_id = ? AND note = ?",
            (deal_id, slot_entry_id, summary_text)
        ).fetchone()
        if not dup_tp:
            tp_id = f"tp_{uuid.uuid4().hex[:8]}"
            outcome = (conv.get("outcome") or "Tracker Synced").strip()
            direction = "Received" if "reply" in outcome.lower() or "interested" in outcome.lower() else "Sent"
            occurred_ts = f"{work_date}T18:00:00"
            conn.execute(
                """
                INSERT INTO touchpoints (id, contact_id, deal_id, channel, direction, outcome, note, user_id, occurred_at, tracker_slot_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (tp_id, contact_id, deal_id, channel, direction, outcome, summary_text, owner_id, occurred_ts, slot_entry_id)
            )
            if contact_id:
                conn.execute(
                    "UPDATE contacts SET outreach_touches = COALESCE(outreach_touches, 0) + 1, last_contacted = ? WHERE id = ?",
                    (work_date, contact_id)
                )

    # 6. Insert Follow-up Task if implied and not duplicated
    next_action = (conv.get("next_action") or "").strip()
    if next_action:
        subject_full = f"[{org_name}] {next_action}"
        dup_tsk = conn.execute(
            "SELECT id FROM tasks WHERE related_id = ? AND LOWER(subject) = LOWER(?)",
            (deal_id, subject_full)
        ).fetchone()
        if not dup_tsk:
            tsk_id = f"tsk_{uuid.uuid4().hex[:8]}"
            due_dt = (work_dt + timedelta(days=due_days)).isoformat()
            conn.execute(
                """
                INSERT INTO tasks (id, subject, due_at, priority, status, owner_id, related_type, related_id)
                VALUES (?, ?, ?, 'High', 'Pending', ?, 'deal', ?)
                """,
                (tsk_id, subject_full, due_dt, owner_id, deal_id)
            )

    return True


def sync_from_tracker(since_date: Optional[str] = None, max_slots: int = 12, force_resync: bool = False) -> Dict[str, Any]:
    """
    Incrementally syncs ongoing outreach conversations from SamaTracker PostgreSQL
    into Sama CRM (Supabase/SQLite) from `since_date` (default: 2026-11-24) onwards.
    """
    start_date = since_date or settings.TRACKER_SYNC_START_DATE or "2026-11-24"
    slots = fetch_tracker_slots(start_date)

    with get_db() as conn:
        users = conn.execute("SELECT id, email, name FROM users").fetchall()
        email_to_user_id = {u["email"].strip().lower(): u["id"] for u in users if u.get("email")}
        allowed_emails = set(email_to_user_id.keys())
        from .record_rules import default_owner
        default_owner_id = default_owner(conn)
        vocab = crm_vocabulary(conn)

        synced_rows = conn.execute("SELECT slot_entry_id, slot_updated_at FROM tracker_sync_log").fetchall()
        synced_map = {r["slot_entry_id"]: r["slot_updated_at"] for r in synced_rows}

    pending_slots = []
    for s in slots:
        sid = s["slot_entry_id"]
        upd = s.get("slot_updated_at") or ""
        if not force_resync and sid in synced_map and synced_map[sid] == upd:
            continue
        if _is_relevant_slot(s, allowed_emails):
            pending_slots.append(s)

    batch = pending_slots[:max_slots] if max_slots and max_slots > 0 else pending_slots
    total_extracted = 0
    processed_count = 0

    for slot in batch:
        sid = slot["slot_entry_id"]
        emp_email = (slot.get("employee_email") or "").strip().lower()
        owner_id = email_to_user_id.get(emp_email, default_owner_id)

        ai_result = _extract_conversations_with_ai(slot, vocab)
        if ai_result.get("_failed"):
            logger.warning(f"Skipping sync log mark for slot {sid} due to transient AI error")
            continue
        conversations = ai_result.get("conversations") or []
        slot_summary = ai_result.get("slot_summary") or (slot.get("task_description") or "")[:120]

        extracted_here = 0
        with get_db() as conn:
            for conv in conversations:
                if _upsert_conversation(conn, conv, slot, owner_id):
                    extracted_here += 1

            # Record sync state (upsert)
            conn.execute("DELETE FROM tracker_sync_log WHERE slot_entry_id = ?", (sid,))
            conn.execute(
                """
                INSERT INTO tracker_sync_log (slot_entry_id, work_date, user_email, slot_updated_at, extracted_count, sync_status, raw_summary)
                VALUES (?, ?, ?, ?, ?, 'synced', ?)
                """,
                (sid, slot.get("work_date"), emp_email, slot.get("slot_updated_at") or "", extracted_here, slot_summary)
            )
        total_extracted += extracted_here
        processed_count += 1

    remaining = max(0, len(pending_slots) - processed_count)
    return {
        "status": "success",
        "since_date": start_date,
        "total_tracker_slots": len(slots),
        "processed_slots": processed_count,
        "remaining_slots": remaining,
        "conversations_synced": total_extracted,
    }


def maybe_auto_sync_in_background(since_date: Optional[str] = None, max_slots: int = 8) -> None:
    """
    Silently triggers an incremental background sync from SamaTracker if cooldown elapsed.
    Non-blocking and safe for concurrent requests.
    """
    global _LAST_AUTO_SYNC_TS
    if not settings.TRACKER_DATABASE_URL:
        return
    now = time.time()
    if now - _LAST_AUTO_SYNC_TS < AUTO_SYNC_INTERVAL_SECONDS:
        return
    if not _AUTO_SYNC_LOCK.acquire(blocking=False):
        return

    _LAST_AUTO_SYNC_TS = now

    def _runner():
        try:
            sync_from_tracker(since_date=since_date, max_slots=max_slots)
        except Exception as exc:
            logger.warning(f"Background SamaTracker sync notice: {exc}")
        finally:
            try:
                _AUTO_SYNC_LOCK.release()
            except RuntimeError:
                pass

    threading.Thread(target=_runner, daemon=True).start()


def get_tracker_feed_data(since_date: Optional[str] = None, user_email: Optional[str] = None) -> Dict[str, Any]:
    """
    Returns live SamaTracker outreach metrics & chronological slot feed from `since_date` onwards,
    scoped to `user_email` if provided (for Member role isolation).
    """
    start_date = since_date or settings.TRACKER_SYNC_START_DATE or "2026-11-24"
    slots = fetch_tracker_slots(start_date)

    with get_db() as conn:
        users = conn.execute("SELECT id, email, name FROM users").fetchall()
        allowed_emails = {u["email"].strip().lower() for u in users if u.get("email")}
        sync_rows = conn.execute("SELECT slot_entry_id, extracted_count, synced_at, slot_updated_at FROM tracker_sync_log").fetchall()
        sync_map = {r["slot_entry_id"]: dict(r) for r in sync_rows}

    relevant_slots = [s for s in slots if _is_relevant_slot(s, allowed_emails)]
    if user_email:
        target_em = user_email.strip().lower()
        relevant_slots = [s for s in relevant_slots if (s.get("employee_email") or "").strip().lower() == target_em]

    totals = {
        "prospects_contacted": 0,
        "messages_sent": 0,
        "replies_received": 0,
        "positive_replies": 0,
        "meetings_booked": 0,
        "follow_ups_done": 0,
        "outreach_slots": 0,
    }
    by_channel: Dict[str, Dict[str, int]] = {}
    by_member: Dict[str, Dict[str, Any]] = {}
    feed_items = []
    pending_sync_count = 0

    for s in sorted(relevant_slots, key=lambda x: (x.get("work_date", ""), x.get("slot_id", 0)), reverse=True):
        sid = s["slot_entry_id"]
        sync_info = sync_map.get(sid)
        is_synced = bool(sync_info and sync_info.get("slot_updated_at") == (s.get("slot_updated_at") or ""))
        if not is_synced:
            pending_sync_count += 1

        if s.get("outreach_id"):
            totals["outreach_slots"] += 1
            totals["prospects_contacted"] += s.get("prospects_contacted", 0)
            totals["messages_sent"] += s.get("messages_sent", 0)
            totals["replies_received"] += s.get("replies_received", 0)
            totals["positive_replies"] += s.get("positive_replies", 0)
            totals["meetings_booked"] += s.get("meetings_booked", 0)
            totals["follow_ups_done"] += s.get("follow_ups_done", 0)

            ch = s.get("outreach_channel") or "Other"
            if ch not in by_channel:
                by_channel[ch] = {"messages": 0, "replies": 0, "positive": 0, "meetings": 0}
            by_channel[ch]["messages"] += s.get("messages_sent", 0)
            by_channel[ch]["replies"] += s.get("replies_received", 0)
            by_channel[ch]["positive"] += s.get("positive_replies", 0)
            by_channel[ch]["meetings"] += s.get("meetings_booked", 0)

            emp = s.get("employee_name") or s.get("employee_email")
            if emp not in by_member:
                by_member[emp] = {"name": emp, "slots": 0, "messages": 0, "replies": 0, "positive": 0, "meetings": 0}
            by_member[emp]["slots"] += 1
            by_member[emp]["messages"] += s.get("messages_sent", 0)
            by_member[emp]["replies"] += s.get("replies_received", 0)
            by_member[emp]["positive"] += s.get("positive_replies", 0)
            by_member[emp]["meetings"] += s.get("meetings_booked", 0)

        feed_items.append({
            "slot_entry_id": sid,
            "work_date": s.get("work_date"),
            "time_range": f"{s.get('start_time', '')} - {s.get('end_time', '')}",
            "employee_name": s.get("employee_name"),
            "employee_email": s.get("employee_email"),
            "channel": s.get("outreach_channel") or "Tracker Note",
            "campaign": s.get("outreach_campaign"),
            "messages_sent": s.get("messages_sent", 0),
            "replies_received": s.get("replies_received", 0),
            "positive_replies": s.get("positive_replies", 0),
            "meetings_booked": s.get("meetings_booked", 0),
            "notes": s.get("outreach_notes"),
            "task_description": s.get("task_description"),
            "is_synced": is_synced,
            "extracted_count": sync_info.get("extracted_count", 0) if sync_info else 0,
        })

    return {
        "since_date": start_date,
        "totals": totals,
        "by_channel": [{"channel": k, **v} for k, v in by_channel.items()],
        "by_member": sorted(by_member.values(), key=lambda m: (m["positive"], m["messages"]), reverse=True),
        "pending_sync_count": pending_sync_count,
        "synced_slots_count": len(relevant_slots) - pending_sync_count,
        "feed": feed_items,
    }
