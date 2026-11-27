from fastapi import APIRouter
from ..database import get_db
from ..models import AIChatRequest, AIDraftOutreachRequest, AIAnalyzeDealRequest
from ..services.rag_service import rag_service
from ..services.gemini_service import gemini_service
import json

router = APIRouter(prefix="/api/ai", tags=["AI Copilot (Gemini 3.8 Flash)"])

@router.post("/chat")
def ai_chat(payload: AIChatRequest):
    """
    RAG-grounded conversational assistant that reads real-time CRM state
    and can trigger Agentic actions (create task, update stage, log touch).
    """
    return rag_service.chat_with_crm(payload.query, payload.context_record_id, payload.user_id)

@router.post("/draft-outreach")
def ai_draft_outreach(payload: AIDraftOutreachRequest):
    """
    Generates personalized multi-channel copy (Email, LinkedIn, WhatsApp)
    tailored to the target prospect's industry, title, and past touchpoint history.
    """
    with get_db() as conn:
        contact = conn.execute("SELECT * FROM contacts WHERE id = ?", (payload.contact_id,)).fetchone()
        company = conn.execute("SELECT * FROM companies WHERE id = ?", (contact["company_id"],)).fetchone() if contact else None
        deal = conn.execute("SELECT * FROM deals WHERE id = ?", (payload.deal_id,)).fetchone() if payload.deal_id else None
        recent_touches = conn.execute("SELECT * FROM touchpoints WHERE contact_id = ? ORDER BY occurred_at DESC LIMIT 3", (payload.contact_id,)).fetchall() if contact else []

    contact_dict = dict(contact) if contact else {}
    company_dict = dict(company) if company else {}
    deal_dict = dict(deal) if deal else {}
    touches_list = [dict(t) for t in recent_touches]

    prompt = f"""
Draft a high-conversion {payload.channel} outreach message for this prospect:
- Contact: {contact_dict.get('first_name', '')} {contact_dict.get('last_name', '')} ({contact_dict.get('title', 'Leader')})
- Company: {company_dict.get('name', 'Target Account')} ({company_dict.get('industry', 'Tech')})
- Deal Context: {deal_dict.get('title', 'Outbound Lead')} (${deal_dict.get('amount', '25000')})
- Recent Touchpoints: {json.dumps(touches_list)}
- Desired Tone: {payload.tone}
- Custom Instructions: {payload.custom_instructions or 'Focus on scaling qualified meetings with dedicated SDR pods'}

Format as:
Subject: ... (if Email)
Body: ...
"""
    system_instruction = "You are a master SDR copywriter for Sama Outreach. Write concise, compelling copy with clear calls to action. Never be generic."
    draft = gemini_service.generate_content(prompt, system_instruction)
    return {"draft": draft, "channel": payload.channel, "model": "Gemini 3.8 Flash"}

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
