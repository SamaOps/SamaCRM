from pydantic import BaseModel, Field
from typing import List, Optional, Any, Dict

class UserCreate(BaseModel):
    name: str
    email: str
    role: str = "Member"
    avatar: Optional[str] = None
    aliases: Optional[str] = None

class DealCreate(BaseModel):
    """A partnership / application record (stored in the `deals` table for compatibility)."""
    title: str
    contact_id: Optional[str] = None
    company_id: Optional[str] = None
    pipeline_id: str
    stage_id: str
    amount: float = 0.0                      # expected value in INR (optional)
    currency: str = "₹"
    probability: int = 10
    closing_date: Optional[str] = None       # target / next follow-up date
    owner_id: Optional[str] = None
    source: str = "Outreach"
    donation_type: Optional[str] = None      # legacy single label; derived from contribution_types
    contribution_types: List[str] = []       # e.g. ["Laptops & devices", "CSR funds"]
    programmes: List[str] = []
    priority: Optional[str] = None           # P0 / P1 / P2
    temperature: Optional[str] = None        # Hot / Warm / Waiting on them / Gone quiet
    category: Optional[str] = None
    discussing: Optional[str] = None
    current_status: Optional[str] = None
    next_step: Optional[str] = None
    next_step_due: Optional[str] = None
    conversation_notes: Optional[str] = None # pasted email / WhatsApp context, saved to the timeline
    tags: List[str] = []

class DealUpdate(BaseModel):
    title: Optional[str] = None
    stage_id: Optional[str] = None
    amount: Optional[float] = None
    closing_date: Optional[str] = None
    probability: Optional[int] = None
    owner_id: Optional[str] = None
    donation_type: Optional[str] = None
    contribution_types: Optional[List[str]] = None
    programmes: Optional[List[str]] = None
    priority: Optional[str] = None
    temperature: Optional[str] = None
    category: Optional[str] = None
    discussing: Optional[str] = None
    current_status: Optional[str] = None
    next_step: Optional[str] = None
    next_step_due: Optional[str] = None
    upcoming_meeting: Optional[str] = None
    needs_leadership: Optional[bool] = None
    leadership_ask: Optional[str] = None
    lost_reason: Optional[str] = None
    lost_note: Optional[str] = None
    tags: Optional[List[str]] = None
    track: Optional[str] = None
    outreach_channel: Optional[str] = None
    lead_source: Optional[str] = None
    meetings_summary: Optional[str] = None
    location: Optional[str] = None
    collaborators: Optional[List[str]] = None

class ContributionCreate(BaseModel):
    deal_id: str
    contribution_type: str
    received_on: str                          # YYYY-MM-DD
    quantity: Optional[int] = None            # devices
    amount: Optional[float] = None            # INR
    volunteer_hours: Optional[float] = None
    description: Optional[str] = None
    location: Optional[str] = None
    programme: Optional[str] = None
    acknowledgement_sent: bool = False
    receipt_ref: Optional[str] = None

class ContributionUpdate(BaseModel):
    contribution_type: Optional[str] = None
    received_on: Optional[str] = None
    quantity: Optional[int] = None
    amount: Optional[float] = None
    volunteer_hours: Optional[float] = None
    description: Optional[str] = None
    location: Optional[str] = None
    programme: Optional[str] = None
    acknowledgement_sent: Optional[bool] = None
    receipt_ref: Optional[str] = None

class ContactCreate(BaseModel):
    first_name: str
    last_name: Optional[str] = ""
    email: Optional[str] = None
    phone: Optional[str] = None
    whatsapp: Optional[str] = None
    linkedin: Optional[str] = None
    title: Optional[str] = None
    company_id: Optional[str] = None
    source: str = "Inbound"
    owner_id: Optional[str] = None
    status: str = "New Lead"
    tags: List[str] = []

class CompanyCreate(BaseModel):
    name: str
    website: Optional[str] = None
    industry: Optional[str] = None
    size: Optional[str] = None
    location: Optional[str] = None
    owner_id: Optional[str] = None
    tags: List[str] = []

class TaskCreate(BaseModel):
    subject: str
    due_at: str
    priority: str = "Medium"
    status: str = "Pending"
    owner_id: Optional[str] = None
    related_type: str = "deal"
    related_id: Optional[str] = ""

class ProgramCreate(BaseModel):
    name: str
    track: Optional[str] = None
    description: Optional[str] = ""
    keywords: Optional[str] = None

class TouchpointCreate(BaseModel):
    contact_id: Optional[str] = None
    deal_id: Optional[str] = None
    channel: str
    direction: str = "Sent"
    outcome: str = "Replied"
    note: str
    user_id: Optional[str] = None
    auto_followup: bool = True
    occurred_at: Optional[str] = None      # YYYY-MM-DD; defaults to today. A future date = a planned meeting
    sama_side: Optional[str] = None        # who from Sama attended (meetings)
    their_side: Optional[str] = None       # who from the partner attended (meetings)

class PipelineCreate(BaseModel):
    name: str
    description: Optional[str] = ""

class StageCreate(BaseModel):
    pipeline_id: str
    name: str
    color: Optional[str] = "#0ea5e9"
    probability: Optional[int] = 50
    stage_order: Optional[int] = None
    stage_type: str = "open"
    master_group: Optional[int] = None
    milestone: Optional[str] = None

class StageUpdate(BaseModel):
    name: Optional[str] = None
    color: Optional[str] = None
    probability: Optional[int] = None
    stage_order: Optional[int] = None
    stage_type: Optional[str] = None
    master_group: Optional[int] = None
    milestone: Optional[str] = None

class PipelineIn(BaseModel):
    name: str
    description: Optional[str] = ""
    record_label: Optional[str] = "Partnership"
    color: Optional[str] = None
    copy_stages_from: Optional[str] = None     # start with the same stages as another pipeline

class PipelinePatch(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    record_label: Optional[str] = None
    color: Optional[str] = None
    sort_order: Optional[int] = None

class ContactPatch(BaseModel):
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    whatsapp: Optional[str] = None
    linkedin: Optional[str] = None
    title: Optional[str] = None
    company_id: Optional[str] = None
    owner_id: Optional[str] = None
    status: Optional[str] = None
    location: Optional[str] = None
    notes: Optional[str] = None

class CompanyPatch(BaseModel):
    name: Optional[str] = None
    also_known_as: Optional[str] = None
    website: Optional[str] = None
    industry: Optional[str] = None
    category: Optional[str] = None
    size: Optional[str] = None
    location: Optional[str] = None
    owner_id: Optional[str] = None

class TaskPatch(BaseModel):
    subject: Optional[str] = None
    due_at: Optional[str] = None
    priority: Optional[str] = None
    status: Optional[str] = None
    owner_id: Optional[str] = None

class AIParseContactRequest(BaseModel):
    raw_text: str

class AIChatRequest(BaseModel):
    query: str
    context_record_id: Optional[str] = None
    user_id: Optional[str] = "u1"

class AIDraftOutreachRequest(BaseModel):
    contact_id: Optional[str] = None
    deal_id: Optional[str] = None
    company_id: Optional[str] = None
    channel: str = "Email"
    tone: str = "Professional & Warm NGO Partnership"
    custom_instructions: Optional[str] = None

class AIAnalyzeDealRequest(BaseModel):
    deal_id: str
