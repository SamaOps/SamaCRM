from fastapi import APIRouter, Header
from typing import Optional
from ..database import get_db, resolve_scoped_actor
from ..models import AIChatRequest, AIDraftOutreachRequest, AIAnalyzeDealRequest, AIParseContactRequest
from ..services.rag_service import rag_service
from ..services.gemini_service import gemini_service
import json
import re

router = APIRouter(prefix="/api/ai", tags=["AI Copilot (Gemini 3.8 Flash)"])

@router.post("/chat")
def ai_chat(payload: AIChatRequest):
    """
    RAG-grounded conversational assistant that reads real-time CRM state
    and can trigger Agentic actions (create task, update stage, log touch).
    """
    return rag_service.chat_with_crm(payload.query, payload.context_record_id, payload.user_id)

@router.post("/draft-outreach")
def ai_draft_outreach(
    payload: AIDraftOutreachRequest,
    x_user_id: Optional[str] = Header(default=None, alias="X-User-Id"),
):
    """
    Generates personalized, NGO/CSR-focused outreach copy tailored dynamically
    to the Partner Organization, Contact, Initiative stage, recent touchpoints,
    prior email thread, and shared CRM documents.
    """
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        deal = conn.execute("SELECT * FROM deals WHERE id = ?", (payload.deal_id,)).fetchone() if payload.deal_id else None
        contact_id = payload.contact_id if payload.contact_id and payload.contact_id != "direct" else (deal["contact_id"] if deal else None)
        contact = conn.execute("SELECT * FROM contacts WHERE id = ?", (contact_id,)).fetchone() if contact_id else None

        company_id = payload.company_id or (deal["company_id"] if deal else None) or (contact["company_id"] if contact else None)
        if not deal and company_id:
            deal = conn.execute("SELECT * FROM deals WHERE company_id = ? ORDER BY created_at DESC LIMIT 1", (company_id,)).fetchone()
        if not deal and contact_id:
            deal = conn.execute("SELECT * FROM deals WHERE contact_id = ? ORDER BY created_at DESC LIMIT 1", (contact_id,)).fetchone()

        effective_deal_id = deal["id"] if deal else payload.deal_id
        company = conn.execute("SELECT * FROM companies WHERE id = ?", (company_id,)).fetchone() if company_id else None

        stage = conn.execute("SELECT name, stage_type FROM stages WHERE id = ?", (deal["stage_id"],)).fetchone() if deal and deal["stage_id"] else None
        owner_id = (actor["id"] if actor else None) or (deal["owner_id"] if deal else None)
        owner = conn.execute("SELECT name, email FROM users WHERE id = ?", (owner_id,)).fetchone() if owner_id else None

        pending_tasks = []
        if effective_deal_id:
            pending_tasks = conn.execute(
                "SELECT subject, due_at, priority, status FROM tasks WHERE related_id = ? ORDER BY created_at DESC LIMIT 4",
                (effective_deal_id,),
            ).fetchall()

        recent_touches = []
        if effective_deal_id:
            recent_touches = conn.execute(
                "SELECT channel, direction, outcome, note, occurred_at FROM touchpoints WHERE deal_id = ? ORDER BY occurred_at DESC LIMIT 4",
                (effective_deal_id,),
            ).fetchall()
        elif contact_id:
            recent_touches = conn.execute(
                "SELECT channel, direction, outcome, note, occurred_at FROM touchpoints WHERE contact_id = ? ORDER BY occurred_at DESC LIMIT 4",
                (contact_id,),
            ).fetchall()

        recent_emails = []
        if effective_deal_id:
            recent_emails = conn.execute(
                "SELECT direction, from_name, subject, snippet, sent_at FROM emails WHERE deal_id = ? ORDER BY sent_at DESC LIMIT 2",
                (effective_deal_id,),
            ).fetchall()
        elif company_id:
            recent_emails = conn.execute(
                "SELECT direction, from_name, subject, snippet, sent_at FROM emails WHERE company_id = ? ORDER BY sent_at DESC LIMIT 2",
                (company_id,),
            ).fetchall()

        shared_docs = []
        if effective_deal_id or company_id:
            shared_docs = conn.execute(
                "SELECT title, doc_type FROM documents WHERE (deal_id = ? OR company_id = ?) ORDER BY created_at DESC LIMIT 4",
                (effective_deal_id or "", company_id or ""),
            ).fetchall()

    contact_dict = dict(contact) if contact else {}
    company_dict = dict(company) if company else {}
    deal_dict = dict(deal) if deal else {}
    tasks_list = [dict(t) for t in pending_tasks]
    touches_list = [dict(t) for t in recent_touches]
    emails_list = [dict(e) for e in recent_emails]
    docs_list = [dict(d) for d in shared_docs]

    org_name = company_dict.get("name") or "your organization"
    org_industry = company_dict.get("industry") or "Corporate CSR Partner"
    raw_first = (contact_dict.get("first_name") or "").strip()
    raw_last = (contact_dict.get("last_name") or "").strip()
    is_generic_lead = not raw_first or raw_first.lower() in ("lead", "unknown", "csr")
    recipient_name = f"{org_name} CSR / Partnerships Team" if is_generic_lead else f"{raw_first} {raw_last}".strip()
    greeting_name = "Team" if is_generic_lead else raw_first

    sender_name = (actor["name"] if actor else None) or (owner["name"] if owner else "Sama Partnerships Team")
    stage_name = stage["name"] if stage else "Initial Outreach"
    from ..services.partnership_service import as_list
    donation_type = ", ".join(as_list(deal_dict.get("contribution_types"))) or deal_dict.get("donation_type") or "a partnership with Sama"
    initiative_title = deal_dict.get("title") or f"{org_name} x Sama Digital Foundation Partnership"

    prompt = f"""
Draft a polished, professional {payload.channel} outreach message on behalf of Sama Digital Foundation (thesama.in).

CRM Context:
- Partner Organization: {org_name} ({org_industry}{(', ' + company_dict['location']) if company_dict.get('location') else ''})
- Recipient: {recipient_name}{(' — ' + contact_dict['title']) if contact_dict.get('title') else ''}
- Greeting Name to Use: {greeting_name}
- Initiative: {initiative_title}
- Current Pipeline Stage: {stage_name}
- Contribution Focus: {donation_type}
- Next Steps / Action Items (What our team wants done): {json.dumps(tasks_list, default=str)}
- Recent Touchpoints & Status History: {json.dumps(touches_list, default=str)}
- Recent Email Thread Context: {json.dumps(emails_list, default=str)}
- Shared CRM Documents: {json.dumps(docs_list, default=str)}
- Sender Sign-off: {sender_name}, Sama Digital Foundation
- Desired Tone: {payload.tone}
- Extra Notes / Subject Hint: {payload.custom_instructions or 'Tailor cleanly to the current pipeline stage and contribution focus.'}

Guidelines:
1. Keep it concise (120-180 words), warm, credible, and executive-ready.
2. Tailor directly to the pipeline stage (e.g. introductory pitch vs. follow-up after pitch vs. proposal/MoU alignment).
3. Reference Sama Digital Foundation's impact work (digital literacy, refurbished laptop access for underserved students, and measurable CSR/NGO co-delivery) naturally.
4. End with a clear, low-friction call to action (e.g. a 15-minute alignment call this week) and clean sign-off.
5. Never invent fake statistics or use B2B SDR sales jargon.

Return ONLY valid JSON with exact keys:
{{
  "subject": "Clear, professional email subject line",
  "body": "Full email body starting with greeting and ending with Warm regards,\\n{sender_name}\\nSama Digital Foundation"
}}
"""
    system_instruction = (
        "You are the Partnerships & CSR Communications Lead at Sama Digital Foundation (thesama.in). "
        "Write clear, respectful, professional partnership emails tailored to CSR leaders, philanthropic foundations, and NGOs."
    )

    subject_out = ""
    body_out = ""
    raw_json = gemini_service.generate_json(prompt, system_instruction)
    if raw_json:
        try:
            cleaned = raw_json.strip()
            if "```json" in cleaned:
                cleaned = cleaned.split("```json")[1].split("```")[0].strip()
            elif "```" in cleaned:
                cleaned = cleaned.split("```")[1].split("```")[0].strip()
            parsed = json.loads(cleaned)
            subject_out = (parsed.get("subject") or "").strip()
            body_out = (parsed.get("body") or "").strip()
        except Exception:
            pass

    if not body_out:
        raw_text = gemini_service.generate_content(prompt, system_instruction) or ""
        # Handle models that return JSON even via generate_content
        try:
            cleaned_rt = raw_text.strip()
            if "```json" in cleaned_rt:
                cleaned_rt = cleaned_rt.split("```json")[1].split("```")[0].strip()
            elif "```" in cleaned_rt:
                cleaned_rt = cleaned_rt.split("```")[1].split("```")[0].strip()
            if cleaned_rt.startswith("{"):
                parsed_rt = json.loads(cleaned_rt)
                subject_out = (parsed_rt.get("subject") or "").strip()
                body_out = (parsed_rt.get("body") or "").strip()
        except Exception:
            pass

    if not body_out and raw_text:
        m_sub = re.search(r"^Subject:\s*(.+)$", raw_text, flags=re.IGNORECASE | re.MULTILINE)
        if m_sub:
            subject_out = m_sub.group(1).strip()
            body_out = re.sub(r"^Subject:.*\n?", "", raw_text, flags=re.IGNORECASE | re.MULTILINE).strip()
            body_out = re.sub(r"^Body:\s*\n?", "", body_out, flags=re.IGNORECASE).strip()
        elif raw_text.strip() and "offline" not in raw_text.lower():
            body_out = raw_text.strip()

    # Deterministic, professional Sama fallback if Gemini API is offline/unavailable
    if not body_out:
        subject_out = subject_out or f"CSR & Digital Literacy Partnership — {org_name} x Sama Digital Foundation"
        body_out = (
            f"Dear {greeting_name},\n\n"
            f"I hope you are doing well.\n\n"
            f"At Sama Digital Foundation, we work to bridge the digital divide for underserved students through refurbished laptop drives and structured digital literacy programs. "
            f"Given {org_name}'s commitment to community impact, we would love to explore a collaboration around {donation_type.lower()} under \"{initiative_title}\".\n\n"
            f"Would you be open to a brief 15-minute call next week to share our impact model and explore alignment?\n\n"
            f"Warm regards,\n{sender_name}\nSama Digital Foundation"
        )

    return {
        "subject": subject_out or f"Partnership Alignment — {org_name} x Sama Digital Foundation",
        "body": body_out,
        "draft": body_out,
        "channel": payload.channel,
        "model": "Gemini Flash",
    }

@router.post("/analyze-deal")
def ai_analyze_deal(payload: AIAnalyzeDealRequest):
    """
    Analyzes deal velocity, overdue touches, and notes to calculate win probability score
    and suggest the 3 next best actions.
    """
    with get_db() as conn:
        deal = conn.execute("SELECT * FROM deals WHERE id = ?", (payload.deal_id,)).fetchone()
        touches = conn.execute("SELECT * FROM touchpoints WHERE deal_id = ? ORDER BY occurred_at DESC", (payload.deal_id,)).fetchall() if deal else []
        tasks = conn.execute("SELECT * FROM tasks WHERE related_id = ?", (payload.deal_id,)).fetchall() if deal else []

    deal_dict = dict(deal) if deal else {}
    touches_list = [dict(t) for t in touches]
    tasks_list = [dict(t) for t in tasks]

    prompt = f"""
Analyze this B2B pipeline deal and assess its win probability and risk factors:
Deal: {json.dumps(deal_dict)}
Touchpoints: {json.dumps(touches_list)}
Open Tasks: {json.dumps(tasks_list)}

Return valid JSON with:
- win_probability_score (0-100)
- health_status (Healthy | At-Risk | Stalled)
- risk_factors (list of strings)
- recommended_next_actions (list of 3 specific actionable next steps)
- deal_velocity_summary (string)
"""
    system_instruction = "You are a senior revenue operations VP. Provide ruthless, accurate deal health analysis in JSON."
    analysis_text = gemini_service.generate_content(prompt, system_instruction)
    try:
        # Try parse json if markdown fenced
        cleaned = analysis_text.strip()
        if "```json" in cleaned:
            cleaned = cleaned.split("```json")[1].split("```")[0].strip()
        elif "```" in cleaned:
            cleaned = cleaned.split("```")[1].split("```")[0].strip()
        analysis_json = json.loads(cleaned)
    except Exception:
        analysis_json = {
            "win_probability_score": 75,
            "health_status": "Healthy",
            "risk_factors": ["Pending contract redlines"],
            "recommended_next_actions": ["Send follow-up touchpoint", "Confirm target closing date"],
            "raw_analysis": analysis_text
        }

    return analysis_json

@router.post("/parse-contact")
def ai_parse_contact(payload: AIParseContactRequest):
    """
    Parses unstructured text (email signature, business card, LinkedIn excerpt, bio)
    into structured contact & company fields using Gemini 3.8 Flash.
    """
    from ..database import get_db
    from ..services.record_rules import resolve_pipeline
    with get_db() as conn:
        pipes = conn.execute("SELECT id, name FROM pipelines ORDER BY sort_order, created_at").fetchall()
        default_pipe = resolve_pipeline(conn, None)
    pipe_choices = " or ".join(f"{p['id']} ({p['name']})" for p in pipes)
    prompt = f"""
Extract contact and organization details from the following raw text:
\"\"\"{payload.raw_text}\"\"\"

Return ONLY valid JSON (without markdown fences, comments, or extra text) with these exact keys:
{{
  "first_name": "First Name or given name",
  "last_name": "Last Name / surname (leave empty string if single name)",
  "title": "Job Title / Role (e.g. Head of CSR, Director of Grants, Executive Director)",
  "company_name": "Organization / Company Name",
  "email": "Email address if found, otherwise empty string",
  "phone": "Phone number if found, otherwise empty string",
  "linkedin": "LinkedIn profile URL or handle if found, otherwise empty string",
  "suggested_pipeline": "one of: {pipe_choices}",
  "summary": "1-sentence summary of the contact and collaboration opportunity"
}}
"""
    system_instruction = "You are an expert CRM data extraction engine for Sama Outreach. Extract structured entity data accurately from messy human text."
    try:
        raw_res = gemini_service.generate_content(prompt, system_instruction)
        clean_res = raw_res.strip()
        if "```json" in clean_res:
            clean_res = clean_res.split("```json")[1].split("```")[0].strip()
        elif clean_res.startswith("```"):
            clean_res = clean_res.strip("`")
            if clean_res.startswith("json"):
                clean_res = clean_res[4:].strip()
        data = json.loads(clean_res)
        sp = str(data.get("suggested_pipeline") or "").split(" ")[0].strip()
        data["suggested_pipeline"] = sp if sp in {p["id"] for p in pipes} else default_pipe
        return data
    except Exception:
        # Resilient fallback parser
        lines = [line.strip() for line in payload.raw_text.strip().split("\n") if line.strip()]
        first_line = lines[0] if lines else ""
        name_parts = first_line.split(" ", 1)
        first_name = name_parts[0] if len(name_parts) > 0 else "New"
        last_name = name_parts[1] if len(name_parts) > 1 else ""

        email = ""
        phone = ""
        email_match = re.search(r'[\w\.-]+@[\w\.-]+\.\w+', payload.raw_text)
        if email_match:
            email = email_match.group(0)
        phone_match = re.search(r'[\+\(]?[0-9][0-9\s\-\(\)]{8,}[0-9]', payload.raw_text)
        if phone_match:
            phone = phone_match.group(0).strip()

        return {
            "first_name": first_name,
            "last_name": last_name,
            "title": lines[1] if len(lines) > 1 else "Outreach Partner",
            "company_name": lines[2] if len(lines) > 2 else "Partner Organization",
            "email": email,
            "phone": phone,
            "linkedin": "",
            "suggested_pipeline": default_pipe,
            "summary": "Extracted from raw text input."
        }
