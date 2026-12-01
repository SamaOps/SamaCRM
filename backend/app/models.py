from pydantic import BaseModel, Field
from typing import List, Optional, Any, Dict

class UserCreate(BaseModel):
    name: str
    email: str
    role: str = "Member"
    avatar: Optional[str] = None

class DealCreate(BaseModel):
    title: str
    contact_id: Optional[str] = None
    company_id: Optional[str] = None
    pipeline_id: str
    stage_id: str
    amount: float = 0.0
    currency: str = "₹"
    probability: int = 10
    closing_date: str
    owner_id: Optional[str] = None
    source: str = "Outreach"
    donation_type: Optional[str] = "CSR Funds"  # CSR Funds, Laptops & Devices, Both (Funds + Tech), Volunteering
    conversation_notes: Optional[str] = None     # Ongoing conversation / dialogue context
    tags: List[str] = []

class DealUpdate(BaseModel):
    title: Optional[str] = None
    stage_id: Optional[str] = None
    amount: Optional[float] = None
    closing_date: Optional[str] = None
    probability: Optional[int] = None
    owner_id: Optional[str] = None
    donation_type: Optional[str] = None
    lost_reason: Optional[str] = None
    lost_note: Optional[str] = None
    tags: Optional[List[str]] = None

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
    track: Optional[str] = "Corporate CSR Track"
    description: Optional[str] = ""

class TouchpointCreate(BaseModel):
    contact_id: Optional[str] = None
    deal_id: Optional[str] = None
    channel: str
    direction: str = "Sent"
    outcome: str = "Replied"
    note: str
    user_id: Optional[str] = None
    auto_followup: bool = True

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

class StageUpdate(BaseModel):
    name: Optional[str] = None
    color: Optional[str] = None
    probability: Optional[int] = None
    stage_order: Optional[int] = None
    stage_type: Optional[str] = None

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
