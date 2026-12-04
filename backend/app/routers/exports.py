"""
"Same as the sheets": live CRM data laid out with the exact columns of the outreach workbooks.

- GET /api/exports/{layout}/rows      -> JSON tabs for the in-app sheet views
- GET /api/exports/{layout}/download  -> the same tabs as an .xlsx file

Layouts:
  consolidated : Summary · Existing partners · Prospects · Meetings & calls (Sama Accounts: Consolidated View)
  tracker      : one tab per owner (Outreach Tracker - Active Conversations)
"""
import io
import json
from datetime import date, datetime
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Header, HTTPException
from fastapi.responses import StreamingResponse

from ..database import get_db, resolve_scoped_actor
from ..services import lookup_service as lk

router = APIRouter(prefix="/api/exports", tags=["Exports"])

CONSOLIDATED_COLUMNS = [
    "Category", "Company", "Stage", "Sama owner", "Their contacts", "Contact location (where known)",
    "What we are discussing", "First contact", "Meetings & calls held", "Current status",
    "Next step (owner: action)", "Upcoming meeting / deadline", "Last activity", "Days since last activity",
    "Full conversation timeline", "Source",
    # Structured CRM fields, after the sheet's own columns (for filtering / pivots in the download)
    "Contribution type", "Outreach channel",
]
MEETING_COLUMNS = ["Date", "Company", "Status", "Sama side", "Their side", "What happened / agenda", "Source"]
TRACKER_COLUMNS = ["Company", "Track", "Contact name", "Designation", "Location", "Email / phone", "Channel",
                   "First outreach", "Last touch", "Next step", "Priority"]


def _fmt(d: Optional[str]) -> str:
    if not d:
        return ""
    try:
        return datetime.fromisoformat(str(d)[:10]).strftime("%d %b %Y").lstrip("0")
    except Exception:
        return str(d)


def _days(d: Optional[str]) -> Any:
    try:
        return (date.today() - date.fromisoformat(str(d)[:10])).days
    except Exception:
        return ""


def _sheet_stage(d: Dict[str, Any]) -> str:
    st = d.get("stage_type")
    if st == "open":
        return d.get("temperature") or d.get("stage_name") or ""
    if st == "parked":
        return "Parked"
    if st == "lost":
        return "Declined"
    return "Existing partner" if (d.get("master_group") or 0) >= 5 else (d.get("stage_name") or "")


def build_layout(conn, layout: str, member_id: Optional[str]) -> Dict[str, Any]:
    users = {u["id"]: u for u in conn.execute("SELECT id, name FROM users").fetchall()}
    q = """SELECT d.*, c.name AS company_name, c.category AS org_category, s.name AS stage_name, s.stage_type, s.master_group,
                  p.name AS pipeline_name
           FROM deals d LEFT JOIN companies c ON c.id = d.company_id LEFT JOIN stages s ON s.id = d.stage_id
           LEFT JOIN pipelines p ON p.id = d.pipeline_id"""
    params: List[Any] = []
    if member_id:
        q += " WHERE d.owner_id = ?"
        params.append(member_id)
    deals = conn.execute(q + " ORDER BY c.name", params).fetchall()
    ids = [d["id"] for d in deals]
    tps: Dict[str, List[Dict[str, Any]]] = {}
    contacts: Dict[str, List[Dict[str, Any]]] = {}
    if ids:
        for t in conn.execute("SELECT * FROM touchpoints WHERE deal_id IS NOT NULL ORDER BY occurred_at ASC").fetchall():
            if t["deal_id"] in tps or t["deal_id"] in ids:
                tps.setdefault(t["deal_id"], []).append(t)
        for ct in conn.execute("SELECT * FROM contacts WHERE company_id IS NOT NULL ORDER BY created_at").fetchall():
            contacts.setdefault(ct["company_id"], []).append(ct)

    def owner_name(d):
        return users.get(d.get("owner_id"), {}).get("name") or d.get("owner_label") or "(to confirm)"

    def contacts_text(d):
        people = contacts.get(d.get("company_id"), [])
        if people:
            return "; ".join(f"{p['first_name']} {p.get('last_name') or ''}".strip() + (f" ({p['title']})" if p.get("title") else "") for p in people)
        return (d.get("contacts_raw") or "").split("\n")[0]

    def meetings_held_text(d):
        """The sheet's own summary, plus meetings/calls logged in the CRM since (rows with no import source)."""
        base = (d.get("meetings_summary") or "").strip()
        today = date.today().isoformat()
        logged = [t for t in tps.get(d["id"], []) if not t.get("source") and t.get("channel") in ("Meeting", "Call")
                  and str(t.get("occurred_at") or "")[:10] <= today]
        if not logged:
            return base
        meetings = sum(1 for t in logged if t.get("channel") == "Meeting")
        calls = len(logged) - meetings
        last = max(logged, key=lambda t: str(t.get("occurred_at") or ""))
        parts = ([f"{meetings} meeting{'s' if meetings != 1 else ''}"] if meetings else []) + ([f"{calls} call{'s' if calls != 1 else ''}"] if calls else [])
        crm = f"{' + '.join(parts)} logged in CRM (latest {_fmt(last.get('occurred_at'))}, {last.get('outcome') or last.get('channel')})"
        return crm if (not base or base.lower() == "none logged") else f"{base}; {crm}"

    def timeline_text(d):
        lines = []
        for t in tps.get(d["id"], []):
            if t.get("channel") == "Meeting":
                continue
            when = "Date not recorded" if t.get("date_unknown") else _fmt(t.get("occurred_at"))
            lines.append(f"{when} · {t.get('channel')}: {(t.get('note') or '').strip()}")
        return "\n".join(lines)

    if layout == "consolidated":
        partners, prospects = [], []
        for d in deals:
            row = {
                "Category": d.get("category") or d.get("org_category") or "",
                "Company": d.get("company_name") or d.get("title"),
                "Stage": _sheet_stage(d),
                "Sama owner": owner_name(d),
                "Their contacts": contacts_text(d),
                "Contact location (where known)": d.get("location") or "",
                "What we are discussing": d.get("discussing") or " + ".join(lk._decode(d.get("contribution_types")) or []),
                "First contact": _fmt(d.get("first_contact_at")),
                "Meetings & calls held": meetings_held_text(d),
                "Current status": d.get("current_status") or "",
                "Next step (owner: action)": d.get("next_step") or "",
                "Upcoming meeting / deadline": d.get("upcoming_meeting") or "",
                "Last activity": _fmt(d.get("last_activity_at")),
                "Days since last activity": _days(d.get("last_activity_at")),
                "Full conversation timeline": timeline_text(d),
                "Source": d.get("lead_source") or d.get("source") or "",
                "Contribution type": ", ".join(lk._decode(d.get("contribution_types")) or []),
                "Outreach channel": d.get("outreach_channel") or "",
                "_deal_id": d["id"], "_pipeline": d.get("pipeline_name"),
            }
            (partners if (d.get("master_group") or 0) in (5, 6) else prospects).append(row)
        meetings = []
        for d in deals:
            for t in tps.get(d["id"], []):
                if t.get("channel") != "Meeting":
                    continue
                note = t.get("note") or ""
                agenda = note.split("\n", 1)[1] if note.startswith("Meeting (") and "\n" in note else note
                meetings.append({"Date": "Date not recorded" if t.get("date_unknown") else _fmt(t.get("occurred_at")), "Company": d.get("company_name") or d.get("title"),
                                 "Status": t.get("outcome") or "", "Sama side": t.get("sama_side") or users.get(t.get("user_id"), {}).get("name", ""),
                                 "Their side": t.get("their_side") or "", "What happened / agenda": agenda.strip(),
                                 "Source": t.get("source") or "Logged in CRM", "_deal_id": d["id"], "_sort": str(t.get("occurred_at") or "")})
        meetings.sort(key=lambda r: r.pop("_sort"))
        stage_counts: Dict[str, int] = {}
        for d in deals:
            stage_counts[_sheet_stage(d)] = stage_counts.get(_sheet_stage(d), 0) + 1
        asks = [{"Company": d.get("company_name"), "Owner": owner_name(d), "Decision / input needed": d.get("leadership_ask") or "", "_deal_id": d["id"]}
                for d in deals if d.get("needs_leadership")]
        summary = [{"Stage": k, "Companies": v} for k, v in sorted(stage_counts.items(), key=lambda kv: -kv[1])]
        return {"tabs": [
            {"name": "Summary", "columns": ["Stage", "Companies"], "rows": summary,
             "extra": {"title": "Decisions and inputs needed from leadership", "columns": ["Company", "Owner", "Decision / input needed"], "rows": asks}},
            {"name": "Existing partners", "columns": CONSOLIDATED_COLUMNS, "rows": partners},
            {"name": "Prospects", "columns": CONSOLIDATED_COLUMNS, "rows": prospects},
            {"name": "Meetings & calls", "columns": MEETING_COLUMNS, "rows": meetings},
        ]}

    if layout == "tracker":
        by_owner: Dict[str, List[Dict[str, Any]]] = {}
        for d in deals:
            if d.get("stage_type") == "lost" and not d.get("track"):
                continue
            people = contacts.get(d.get("company_id"), [])
            row = {
                "Company": d.get("company_name") or d.get("title"),
                "Track": d.get("track") or d.get("pipeline_name") or "",
                "Contact name": "; ".join(f"{p['first_name']} {p.get('last_name') or ''}".strip() for p in people),
                "Designation": "; ".join(f"{p['title']} ({p['first_name']})" for p in people if p.get("title")),
                "Location": d.get("location") or "",
                "Email / phone": "; ".join(x for p in people for x in (p.get("email"), p.get("phone")) if x),
                "Channel": d.get("outreach_channel") or "",
                "First outreach": (d.get("first_contact_at") or "")[:10],
                "Last touch": (d.get("last_activity_at") or "")[:10],
                "Next step": d.get("next_step") or d.get("current_status") or "",
                "Priority": d.get("priority") or "",
                "_deal_id": d["id"],
            }
            by_owner.setdefault(owner_name(d), []).append(row)
        return {"tabs": [{"name": o, "columns": TRACKER_COLUMNS, "rows": rows} for o, rows in sorted(by_owner.items())]}

    raise HTTPException(status_code=404, detail="Unknown layout (use consolidated or tracker)")


@router.get("/{layout}/rows")
def layout_rows(layout: str, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        return build_layout(conn, layout, actor["id"] if actor and actor["is_member"] else None)


@router.get("/{layout}/download")
def layout_download(layout: str, x_user_id: Optional[str] = Header(default=None)):
    import openpyxl
    from openpyxl.styles import Alignment, Font, PatternFill
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        data = build_layout(conn, layout, actor["id"] if actor and actor["is_member"] else None)
    wb = openpyxl.Workbook()
    wb.remove(wb.active)
    head_font = Font(bold=True, color="FFFFFF")
    head_fill = PatternFill("solid", fgColor="0F766E")
    for tab in data["tabs"]:
        ws = wb.create_sheet(tab["name"][:31])
        if tab["name"] == "Summary":
            ws.append(["Status as of", date.today().strftime("%d %b %Y").lstrip("0")])
            ws.append([])
        ws.append(tab["columns"])
        hr = ws.max_row
        for c in ws[hr]:
            c.font, c.fill = head_font, head_fill
        for r in tab["rows"]:
            ws.append([r.get(c, "") for c in tab["columns"]])
        if tab.get("extra"):
            ws.append([])
            ws.append([tab["extra"]["title"]])
            ws.append(tab["extra"]["columns"])
            for c in ws[ws.max_row]:
                c.font, c.fill = head_font, head_fill
            for r in tab["extra"]["rows"]:
                ws.append([r.get(c, "") for c in tab["extra"]["columns"]])
        for col in ws.columns:
            width = max((len(str(c.value or "")) for c in col[:60]), default=10)
            ws.column_dimensions[col[0].column_letter].width = min(max(width + 2, 10), 60)
        for row in ws.iter_rows(min_row=hr + 1):
            for c in row:
                c.alignment = Alignment(wrap_text=True, vertical="top")
        ws.freeze_panes = ws.cell(row=hr + 1, column=1)
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    name = {"consolidated": "Sama Accounts - Consolidated View", "tracker": "Outreach Tracker - Active Conversations"}[layout]
    fname = f"{name} ({date.today().isoformat()}).xlsx"
    return StreamingResponse(buf, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                             headers={"Content-Disposition": f'attachment; filename="{fname}"'})
