"""
Single source of truth for Sama CRM's NGO-focused vocabulary: pipeline stages,
contribution types, programmes and organisation categories.

Stage fields: (id, pipeline_id, name, color, probability, stage_order, stage_type, master_group, milestone)
  stage_type   : open | won | lost | parked   ("parked" = not now / revisit later, not counted as active or lost)
  master_group : column in the cross-pipeline Master view
                 1 Identified, 2 Reached out, 3 In conversation, 4 Proposal / MoU / Application,
                 5 First contribution / Onboarded, 6 Repeat / Renewed, 7 Closed / Not now
  milestone    : first_contribution | repeat_contribution | None
                 Recording contributions automatically moves a record into these stages.
"""

STAGE_DEFS = [
    # (1) Corporate Outreach — CSR funds, laptops/devices, employee volunteering
    ("corp_identified", "corporate", "Identified", "#94a3b8", 5, 1, "open", 1, None),
    ("corp_reached_out", "corporate", "Reached out", "#64748b", 10, 2, "open", 2, None),
    ("corp_conversation", "corporate", "In conversation", "#0ea5e9", 25, 3, "open", 3, None),
    ("corp_meeting", "corporate", "Meeting held", "#6366f1", 45, 4, "open", 3, None),
    ("corp_proposal", "corporate", "Proposal shared", "#8b5cf6", 60, 5, "open", 4, None),
    ("corp_committed", "corporate", "Commitment confirmed", "#f59e0b", 80, 6, "open", 4, None),
    ("corp_first_contribution", "corporate", "First contribution received", "#10b981", 100, 7, "won", 5, "first_contribution"),
    ("corp_repeat", "corporate", "Repeat partner", "#047857", 100, 8, "won", 6, "repeat_contribution"),
    ("corp_not_now", "corporate", "Not now / revisit later", "#a8a29e", 0, 9, "parked", 7, None),
    ("corp_declined", "corporate", "Declined", "#ef4444", 0, 10, "lost", 7, None),

    # (2) NGO Implementation Partners — co-delivery partners and MoUs
    ("ngo_s1", "ngo", "Identified / referred", "#94a3b8", 10, 1, "open", 1, None),
    ("ngo_s2", "ngo", "Intro call", "#0ea5e9", 25, 2, "open", 2, None),
    ("ngo_s3", "ngo", "Capability review & due diligence", "#6366f1", 45, 3, "open", 3, None),
    ("ngo_s4", "ngo", "MoU in progress", "#f59e0b", 70, 4, "open", 4, None),
    ("ngo_s5", "ngo", "Partner onboarded", "#10b981", 100, 5, "won", 5, None),
    ("ngo_active", "ngo", "Active implementation", "#059669", 100, 6, "won", 5, None),
    ("ngo_s6", "ngo", "Expanded / renewed", "#047857", 100, 7, "won", 6, None),
    ("ngo_s7", "ngo", "Paused / not a fit", "#ef4444", 0, 8, "lost", 7, None),

    # (3) Grants / Fundraising / Fellowships
    ("grant_s1", "grants", "Opportunity found", "#94a3b8", 5, 1, "open", 1, None),
    ("grant_eligibility", "grants", "Eligibility check", "#64748b", 15, 2, "open", 2, None),
    ("grant_s2", "grants", "Concept note / LOI sent", "#0ea5e9", 30, 3, "open", 3, None),
    ("grant_s4", "grants", "Full application submitted", "#6366f1", 50, 4, "open", 4, None),
    ("grant_s3", "grants", "Under review / shortlisted", "#8b5cf6", 65, 5, "open", 4, None),
    ("grant_awarded", "grants", "Awarded (funds pending)", "#f59e0b", 90, 6, "open", 4, None),
    ("grant_s5", "grants", "First tranche received", "#10b981", 100, 7, "won", 5, "first_contribution"),
    ("grant_s6", "grants", "Multiple tranches / renewed", "#047857", 100, 8, "won", 6, "repeat_contribution"),
    ("grant_withdrawn", "grants", "Not applying / withdrawn", "#a8a29e", 0, 9, "parked", 7, None),
    ("grant_s7", "grants", "Not selected", "#ef4444", 0, 10, "lost", 7, None),
]

# Old corporate stages (copied from the sheet's temperature labels) -> (new stage, temperature)
LEGACY_STAGE_MAP = {
    "corp_s1": ("corp_conversation", "Warm"),
    "corp_s2": ("corp_conversation", "Waiting on them"),
    "corp_s3": ("corp_meeting", "Hot"),
    "corp_s4": ("corp_conversation", "Gone quiet"),
    "corp_s5": ("corp_first_contribution", None),
    "corp_s6": ("corp_not_now", None),
    "corp_s7": ("corp_declined", None),
}

MASTER_GROUPS = [
    (1, "Identified", "#94a3b8"),
    (2, "Reached out", "#64748b"),
    (3, "In conversation", "#0ea5e9"),
    (4, "Proposal / MoU / Application", "#8b5cf6"),
    (5, "First contribution / Onboarded", "#10b981"),
    (6, "Repeat / Renewed", "#047857"),
    (7, "Closed / Not now", "#a8a29e"),
]

# How warm an open conversation is (separate from the lifecycle stage)
TEMPERATURES = ["Hot", "Warm", "Waiting on them", "Gone quiet"]

PRIORITIES = ["P0", "P1", "P2"]

# What a partner gives (a record can have several). "Funds" types are the money-type contributions.
CT_LAPTOPS = "Laptops & devices"
CT_FUNDS = "CSR funds"
CT_VOLUNTEERING = "Employee volunteering"
CT_PROGRAMME = "Programme sponsorship"
CT_RESEARCH = "Research / MoU"
CT_PRO_BONO = "Pro bono services"
CT_EWASTE = "E-waste / recycling"
CT_JOBS = "Apprenticeships & jobs"
CT_GRANT = "Grant / fellowship"

CONTRIBUTION_TYPES = [CT_LAPTOPS, CT_FUNDS, CT_VOLUNTEERING, CT_PROGRAMME, CT_GRANT,
                      CT_RESEARCH, CT_PRO_BONO, CT_EWASTE, CT_JOBS]
FUND_TYPES = {CT_FUNDS, CT_PROGRAMME, CT_GRANT}

# Units used when recording a contribution of each type
CONTRIBUTION_UNITS = {
    CT_LAPTOPS: "devices",
    CT_FUNDS: "INR",
    CT_PROGRAMME: "INR",
    CT_GRANT: "INR",
    CT_VOLUNTEERING: "hours",
}

PROGRAMMES = ["Sama Saathi", "DigiKendra", "Renew Desk", "Diya Dil Se", "DISSHA"]

ORG_CATEGORIES = ["Corporate", "NGO", "Foundation / funder", "Government", "University / research",
                  "Partner / vendor", "Other"]

DECLINE_REASONS = [
    "Laptops are leased / returned to vendor",
    "Existing NGO or e-waste partner",
    "CSR budget committed for this year",
    "Not a focus area / policy",
    "No response after follow-ups",
    "Eligibility (FCRA / empanelment / 80G) not met",
    "Other",
]


def summarize_contribution_types(types):
    """Short label for a list of contribution types, e.g. 'Laptops + Funds'."""
    types = list(types or [])
    has_laptops = CT_LAPTOPS in types
    has_funds = any(t in FUND_TYPES for t in types)
    if has_laptops and has_funds:
        return "Laptops + Funds"
    if has_laptops:
        return "Laptops"
    if has_funds:
        return "Funds"
    return types[0] if types else ""


# ---------------------------------------------------------------------------
# SEED DEFAULTS ONLY. On first start these are copied into the `lookups`,
# `app_settings` and `products` tables (migration 002). From then on the CRM
# reads everything from the database and admins edit it in Settings; changing
# this file has no effect on an existing database.
# ---------------------------------------------------------------------------

# (kind, value, color, meta)
LOOKUP_SEED = [
    # What a partner gives. meta.unit drives the contribution form; meta.is_fund groups it under "Funds";
    # meta.keywords (regex) is how the sheet import recognises it in free text.
    ("contribution_type", CT_LAPTOPS, "#4f46e5", {"short": "Laptops", "unit": "devices", "is_fund": False, "keywords": r"laptop|desktop|device|hardware|macbook|computer|renew desk|\bcpu"}),
    ("contribution_type", CT_FUNDS, "#059669", {"short": "CSR funds", "unit": "INR", "is_fund": True, "keywords": r"csr fund|csr funding|\bfunding\b|\bfunds\b|fundraising|donation of rs|₹|\brs\.? ?\d"}),
    ("contribution_type", CT_VOLUNTEERING, "#0284c7", {"short": "Volunteering", "unit": "hours", "is_fund": False, "keywords": r"volunteer"}),
    ("contribution_type", CT_PROGRAMME, "#0f766e", {"short": "Programme", "unit": "INR", "is_fund": True, "keywords": r"sama saathi|digikendra|programme fund|program fund|sponsor"}),
    ("contribution_type", CT_GRANT, "#7c3aed", {"short": "Grant", "unit": "INR", "is_fund": True, "keywords": r"\bgrant\b|fellowship"}),
    ("contribution_type", CT_RESEARCH, "#b45309", {"short": "Research / MoU", "unit": "", "is_fund": False, "keywords": r"research|\bmou\b"}),
    ("contribution_type", CT_PRO_BONO, "#475569", {"short": "Pro bono", "unit": "", "is_fund": False, "keywords": r"\bpr services\b|pr agency|pro bono"}),
    ("contribution_type", CT_EWASTE, "#65a30d", {"short": "E-waste", "unit": "devices", "is_fund": False, "keywords": r"e-waste|ewaste|recycl"}),
    ("contribution_type", CT_JOBS, "#c2410c", {"short": "Jobs", "unit": "", "is_fund": False, "keywords": r"apprentice|internship|placement"}),

    ("temperature", "Hot", "#e11d48", {}),
    ("temperature", "Warm", "#d97706", {}),
    ("temperature", "Waiting on them", "#7c3aed", {}),
    ("temperature", "Gone quiet", "#64748b", {}),

    ("priority", "P0", "#e11d48", {"task_priority": "High"}),
    ("priority", "P1", "#1e293b", {"task_priority": "Medium"}),
    ("priority", "P2", "#94a3b8", {"task_priority": "Low"}),

    ("decline_reason", "Laptops are leased / returned to vendor", None, {}),
    ("decline_reason", "Existing NGO or e-waste partner", None, {}),
    ("decline_reason", "CSR budget committed for this year", None, {}),
    ("decline_reason", "Not a focus area / policy", None, {}),
    ("decline_reason", "No response after follow-ups", None, {}),
    ("decline_reason", "Eligibility (FCRA / empanelment / 80G) not met", None, {}),
    ("decline_reason", "Other", None, {}),
    ("park_reason", "Budget cycle: revisit next year", None, {}),
    ("park_reason", "No stock right now", None, {}),
    ("park_reason", "Asked us to reconnect later", None, {}),

    # Organisation types. meta.sheet_values = the sheet's "Category" values that mean this type.
    # meta.name_hints = words in brackets after a company name that reveal its type, e.g. "Project Shiksha (NGO)"
    # meta.pipeline_id = pipeline for organisations of this type (otherwise the Track decides)
    ("org_category", "Corporate", "#2563eb", {"sheet_values": [], "name_hints": []}),  # first = default type
    ("org_category", "NGO", "#059669", {"sheet_values": ["ngo"], "name_hints": ["ngo"], "pipeline_id": "ngo"}),
    ("org_category", "Foundation / funder", "#7c3aed", {"sheet_values": ["foundation"], "name_hints": ["foundation"]}),
    ("org_category", "Government", "#0891b2", {"sheet_values": ["institution / government", "government"], "name_hints": ["government"]}),
    ("org_category", "University / research", "#b45309", {"sheet_values": ["institution / research", "university"], "name_hints": ["university"]}),
    ("org_category", "Partner / vendor", "#475569", {"sheet_values": ["partner / vendor"], "name_hints": ["pr agency", "agency", "vendor"]}),
    ("org_category", "Other", "#94a3b8", {"sheet_values": []}),

    # Tracker "Track" column -> which pipeline the record goes to
    ("track", "Corporate CSR", None, {"pipeline_id": "corporate"}),
    ("track", "University", None, {"pipeline_id": "corporate"}),
    ("track", "Government", None, {"pipeline_id": "corporate"}),
    ("track", "NGO", None, {"pipeline_id": "ngo"}),
    ("track", "Grant / fellowship", None, {"pipeline_id": "grants"}),
    ("track", "Other", None, {"pipeline_id": "corporate"}),

    # How we reached them (tracker "Channel" and the "How we connected" field)
    ("channel", "Email", None, {}),
    ("channel", "LinkedIn", None, {}),
    ("channel", "Call", None, {}),
    ("channel", "Email + call", None, {}),
    ("channel", "Email + LinkedIn", None, {}),
    ("channel", "Referral", None, {}),
    ("channel", "WhatsApp", None, {}),
    ("channel", "Event", None, {}),
    ("channel", "Inbound", None, {}),
]
# Master view columns: (group, name, color) -> lookups kind "master_group", meta.group
for _g, _n, _c in MASTER_GROUPS:
    LOOKUP_SEED.append(("master_group", _n, _c, {"group": _g}))

PROGRAMME_SEED = [
    ("Sama Saathi", "Digital literacy and mentoring programme"),
    ("DigiKendra", "Community digital centres"),
    ("Renew Desk", "Refurbished laptops and devices for students"),
    ("Diya Dil Se", "Festive giving campaign"),
    ("DISSHA", "Programme track"),
]

SETTINGS_SEED = {
    "outreach_sheet_id": "19Ygg1LcayxiJy4yS_KZMfZim68C84NdcSIb0daBQqds",
    "sheet_tab_gids": {"Summary": "1118764308", "Existing partners": "10", "Prospects": "11", "Meetings & calls": "2005993859"},
    "follow_up_days": 7,        # default next-step due date after a contact
    "quiet_after_days": 14,     # "Gone quiet" on Home after this many days without contact
    "default_pipeline_id": "corporate",
}
