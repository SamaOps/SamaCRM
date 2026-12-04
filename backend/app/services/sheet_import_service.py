"""
Structured import of Sama's outreach sheets into the CRM.

Sources (any combination):
  1. "Sama Accounts: Consolidated View" — tabs Summary, Existing partners, Prospects, Meetings & calls
     (Google Sheet by id, an .xlsx download of it, or a text export with "## Sheet name:" separators)
  2. "Outreach Tracker - Active Conversations" — one tab per owner (Brendon / Aritra / Bhavik) with
     contact email/phone, designation, channel and P0-P2 priority (.xlsx, or the bundled CSV)

What it creates, idempotently (stable ids + external_ref, safe to re-run):
  organisations, contacts (one row per person), partnership records with NGO stages,
  temperature (Hot / Warm / Waiting on them / Gone quiet), priority, contribution types,
  programmes, next step + task, leadership asks, a dated activity timeline parsed from the
  "Full conversation timeline" column, meetings, and contributions where the sheet records a
  handover with a count (e.g. "75 laptops handed over").

Re-import policy: if a record was edited in the CRM after the last import, the sheet only fills
empty fields and adds new timeline entries; it never overwrites the team's edits or moves the stage.
Two kinds of value refresh on every record regardless: the sheet's own copies (stage / meetings /
timeline / contacts "as written in the sheet") and the dates (latest touch and earliest outreach win).
A record that already exists for the organisation under another id (old sheet sync) is reused.
"""
import csv
import hashlib
import io
import json
import logging
import re
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import requests

from ..config import settings
from ..database import get_db
from .partnership_service import donation_label, apply_contribution_milestone, as_list

logger = logging.getLogger("sheet_import")

ENRICH_CSV_PATH = Path(__file__).resolve().parent.parent / "data" / "outreach_master_enrich.csv"

# Tab ids of the consolidated Google Sheet live in Settings (app_settings.sheet_tab_gids).

# How the importer reads free text in the sheet. Overridable in app_settings.import_rules.
DEFAULT_IMPORT_RULES = {
    "proposal_pattern": r"proposal|deck (?:sent|shared|approved)|concept note|cost sheet|presentation sent|partner information sent|\bmou\b",
    "held_pattern": r"meeting held|call held|\(held\)|met on|visit(?:ed)? ",
    "closed_pattern": r"no longer being pursued|declined|not interested|closed",
    "handover_pattern": r"(\d{1,5})\s+(?:laptops?|devices?|desktops?)\s+(?:were\s+)?(?:donated|handed over|collected|received|delivered)",
    "existing_partner_values": ["existing partner"],
    "declined_values": ["declined"],
    "parked_values": ["parked"],
}

FREE_DOMAINS = {"gmail.com", "yahoo.com", "yahoo.co.in", "outlook.com", "hotmail.com", "live.com",
                "icloud.com", "proton.me", "protonmail.com", "rediffmail.com"}

# Read-only copies of the sheet's own text, shown on a record as "as written in the sheet"
SHEET_MIRROR_FIELDS = ("sheet_stage", "meetings_summary", "sheet_timeline", "contacts_raw", "owner_label")

MONTHS = {m: i for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], 1)}

# ============================================================ small helpers
def stable_id(prefix: str, key: str, length: int = 8) -> str:
    """Same formula as the previous sheet sync, so re-importing updates earlier records instead of duplicating."""
    return f"{prefix}_{hashlib.sha1(key.strip().lower().encode('utf-8')).hexdigest()[:length]}"


def norm_company_key(name: str) -> str:
    s = (name or "").lower()
    s = re.sub(r"\([^)]*\)", " ", s)
    s = re.sub(r"\b(india|limited|ltd|pvt|private|inc|group|corp|technologies|solutions|services|global|foundation|the)\b", " ", s)
    return re.sub(r"[^a-z0-9]+", "", s)


def company_aliases(name: str) -> List[str]:
    """'Zomato / Eternal' -> ['zomatoeternal','zomato','eternal'], 'Eternal (Zomato)' -> ['eternal','zomato']"""
    keys = {norm_company_key(name)}
    for part in re.split(r"[/()|,]", name or ""):
        k = norm_company_key(part)
        if len(k) >= 3:
            keys.add(k)
    return [k for k in keys if k]


def cell(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, datetime):
        return v.strftime("%Y-%m-%d")
    if isinstance(v, date):
        return v.isoformat()
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v).strip()


class OwnerIndex:
    """Matches sheet owner text ('Brendon', 'Aritro / Bhavik', '(to confirm)') to CRM users using each
    user's name, first name, email name and Settings → Team aliases. Nothing is hardcoded."""

    def __init__(self, users: List[Dict[str, Any]]):
        self.keys: Dict[str, str] = {}
        for u in users:
            if u.get("is_active") is False or u.get("is_active") == 0:
                continue
            names = [u.get("name") or "", (u.get("name") or "").split(" ")[0], (u.get("email") or "").split("@")[0]]
            names += [a.strip() for a in (u.get("aliases") or "").split(",")]
            for n in names:
                k = re.sub(r"[^a-z]", "", n.lower())
                if len(k) >= 3:
                    self.keys.setdefault(k, u["id"])

    def resolve_all(self, text: str) -> List[str]:
        out = []
        for tok in re.split(r"[^A-Za-z.]+", text or ""):
            k = re.sub(r"[^a-z]", "", tok.lower())
            uid = self.keys.get(k)
            if uid and uid not in out:
                out.append(uid)
        return out

    def resolve(self, text: str) -> Optional[str]:
        ids = self.resolve_all(text)
        return ids[0] if ids else None


def resolve_owner(text: str) -> Optional[str]:
    """Back-compat helper: resolves against the current users table."""
    with get_db() as conn:
        return OwnerIndex(conn.execute("SELECT * FROM users").fetchall()).resolve(text)


class DateParser:
    """Parses '30 Nov 2026', 'Thu 29 Oct 2026', '14 Oct', '6-10 Nov', '2026-11-23' relative to the sheet date."""

    def __init__(self, reference: date):
        self.ref = reference

    def _mk(self, d: int, m: int, y: Optional[int]) -> Optional[date]:
        try:
            if y is None:
                cand = date(self.ref.year, m, d)
                if cand > self.ref + timedelta(days=120):
                    cand = date(self.ref.year - 1, m, d)
                return cand
            return date(y, m, d)
        except ValueError:
            return None

    def parse(self, raw: str) -> Optional[date]:
        s = (raw or "").strip()
        if not s:
            return None
        m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", s)
        if m:
            return self._mk(int(m.group(3)), int(m.group(2)), int(m.group(1)))
        m = re.search(r"\b(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?\s+([A-Za-z]{3})[a-z]*\.?(?:,?\s+(\d{4}))?\b", s)
        if m and m.group(3).lower()[:3] in MONTHS:
            day = int(m.group(2) or m.group(1))
            return self._mk(day, MONTHS[m.group(3).lower()[:3]], int(m.group(4)) if m.group(4) else None)
        return None

    def iso(self, raw: str) -> Optional[str]:
        d = self.parse(raw)
        return d.isoformat() if d else None


def split_contacts(contacts_raw: str, designation_raw: str, email_phone_raw: str) -> List[Dict[str, str]]:
    """'Ruchi Khemka (CSR Head); Sabaah Potia' + 'ruchi.khemka@db.com; sabaah.potia@db.com' -> one dict per person."""
    ep = email_phone_raw or ""
    emails = [e.lower() for e in re.findall(r"[\w.+-]+@[\w-]+\.[\w.-]+", ep)]
    phone_re = r"(?:\+91[\s-]?)?\d{5}[\s-]?\d{5}"
    named_phones = {m.group(1).lower(): m.group(2) for m in re.finditer(rf"\b([A-Z][a-z]+)\s+({phone_re})", ep)}
    phones = re.findall(phone_re, ep)
    parts = [p.strip() for p in re.split(r"[;→|]", contacts_raw or "") if p.strip()]
    if not parts and emails:
        parts = [emails[0].split("@")[0].replace(".", " ").title()]

    people = []
    for raw_p in parts[:8]:
        role_note = ""
        m = re.search(r"\(([^)]+)\)", raw_p)
        if m:
            role_note = m.group(1).strip()
        clean = re.sub(r"\([^)]*\)", "", raw_p).strip(" ,.-")
        if not clean or clean.lower() in ("first mail", "looped in", "forwarded") or len(clean) > 60:
            continue
        if re.search(r"\b(team|sez|hr|it)\b", clean.lower()):
            continue  # "Chennai SEZ team" is not a person
        tokens = clean.split()
        people.append({"first_name": tokens[0][:60], "last_name": " ".join(tokens[1:])[:60], "role_note": role_note})

    # 1) emails matched by name, 2) a single leftover email goes to the first person without one
    assigned = {}
    for em in emails:
        local = re.sub(r"[^a-z]", " ", em.split("@")[0])
        for i, p in enumerate(people):
            first = p["first_name"].lower()
            last = (p["last_name"].split()[0].lower() if p["last_name"] else "")
            if i not in assigned and (re.search(rf"\b{re.escape(first)}", local) or (len(last) > 2 and last in local)):
                assigned[i] = em
                break
    leftovers = [e for e in emails if e not in assigned.values()]
    if len(leftovers) == 1 and people:
        idx = next((i for i in range(len(people)) if i not in assigned), None)
        if idx is not None and not assigned:
            assigned[idx] = leftovers[0]

    result = []
    for i, p in enumerate(people):
        first = p["first_name"]
        phone = next((v for k, v in named_phones.items() if first.lower().startswith(k)), "")
        if not phone and phones and not named_phones:
            # an unnamed phone belongs with the email owner, else the first person
            owner_idx = next(iter(assigned.keys()), 0) if len(emails) == 1 else 0
            phone = phones[0] if i == owner_idx else ""
        title = p["role_note"] if p["role_note"] and not p["role_note"].lower().startswith(("referred", "via")) else ""
        if not title and designation_raw:
            dm = re.search(rf"([^;]*)\(\s*{re.escape(first)}\b[^)]*\)", designation_raw, re.I) or \
                 re.search(rf"\b{re.escape(first)}\b[^:;]*:\s*([^;]+)", designation_raw, re.I)
            if dm:
                title = dm.group(1).strip(" ,;")
            elif i == 0 and "(" not in designation_raw and ":" not in designation_raw:
                title = designation_raw.strip()
        result.append({"first_name": first, "last_name": p["last_name"], "title": title[:120],
                       "email": assigned.get(i, ""), "phone": phone, "note": p["role_note"][:120]})
    # Emails that belong to nobody listed by name still become contacts (nothing is dropped)
    for em in emails:
        if em in assigned.values():
            continue
        local = re.sub(r"[._-]+", " ", em.split("@")[0]).strip().title() or em
        parts = local.split(" ", 1)
        result.append({"first_name": parts[0][:60], "last_name": (parts[1] if len(parts) > 1 else "")[:60],
                       "title": "", "email": em, "phone": "", "note": "Added from email address in the tracker"})
    # Phone numbers nobody got
    used = {r["phone"] for r in result if r["phone"]}
    spare = [ph for ph in phones if ph not in used]
    if spare and result:
        result[0]["note"] = (result[0]["note"] + "; " if result[0]["note"] else "") + "Other numbers: " + ", ".join(spare)
    return result


# ============================================================ loading the sheets
def parse_text_export(text: str) -> Dict[str, List[List[str]]]:
    """Text export where each tab starts with '## Sheet name: <tab>' followed by CSV rows."""
    parts = re.split(r"^## Sheet name: (.*)$", text, flags=re.M)
    tabs = {}
    for i in range(1, len(parts), 2):
        tabs[parts[i].strip()] = list(csv.reader(io.StringIO(parts[i + 1].strip("\n"))))
    return tabs


def parse_xlsx(data: bytes) -> Dict[str, List[List[str]]]:
    import openpyxl  # lazy import
    wb = openpyxl.load_workbook(io.BytesIO(data), data_only=True, read_only=True)
    tabs = {}
    for ws in wb.worksheets:
        tabs[ws.title.strip()] = [[cell(v) for v in row] for row in ws.iter_rows(values_only=True)]
    return tabs


def fetch_google_tabs(sheet_id: str, tab_gids: Dict[str, str]) -> Dict[str, List[List[str]]]:
    """Reads the consolidated sheet via CSV export. Works only while the sheet is shared 'anyone with the link'.
    Once the sheet is restricted to the team (recommended), download it as .xlsx and upload it instead."""
    tabs = {}
    if not tab_gids:
        raise RuntimeError("No sheet tabs configured. Add them in Settings → Import.")
    for name, gid in tab_gids.items():
        url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=csv&gid={gid}"
        resp = requests.get(url, timeout=25)
        if resp.status_code != 200 or "<html" in resp.text[:200].lower():
            if name == "Summary":
                continue  # optional tab (leadership asks + "as of" date)
            raise RuntimeError(f"Could not read tab '{name}' from Google Sheets (HTTP {resp.status_code}). "
                               "If the sheet is private, download it as .xlsx and upload it instead.")
        tabs[name] = list(csv.reader(io.StringIO(resp.text)))
    return tabs


def tracker_rows_from_tabs(tabs: Dict[str, List[List[str]]]) -> List[Dict[str, str]]:
    """Per-owner tracker tabs ('Brendon', 'Aritra', 'Bhavik') -> list of dict rows with an Owner field."""
    out = []
    for tab, rows in tabs.items():
        if not rows:
            continue
        hdr_idx = next((i for i, r in enumerate(rows[:6]) if "Company" in r and ("Next step" in r or "Priority" in r)), None)
        if hdr_idx is None:
            continue
        header = rows[hdr_idx]
        for r in rows[hdr_idx + 1:]:
            if not any(r):
                continue
            d = {header[i]: cell(r[i]) if i < len(r) else "" for i in range(len(header)) if header[i]}
            if not d.get("Company"):
                continue
            d.setdefault("Owner", tab)
            if not d.get("Owner"):
                d["Owner"] = tab
            out.append(d)
    return out


def load_bundled_tracker_rows() -> List[Dict[str, str]]:
    if not ENRICH_CSV_PATH.exists():
        return []
    with open(ENRICH_CSV_PATH, "r", encoding="utf-8") as f:
        return [dict(r) for r in csv.DictReader(f) if (r.get("Company") or "").strip()]


def _find_header(rows: List[List[str]]) -> Tuple[Optional[int], Dict[str, int]]:
    for i, r in enumerate(rows[:10]):
        cells = [cell(c) for c in r]
        if "Company" in cells and any(c.startswith("Stage") for c in cells):
            idx = {}
            for j, h in enumerate(cells):
                hl = h.lower()
                key = None
                if hl == "category": key = "category"
                elif hl == "company": key = "company"
                elif hl.startswith("stage"): key = "stage"
                elif hl == "sama owner": key = "owner"
                elif hl.startswith("their contacts"): key = "contacts"
                elif hl.startswith("contact location"): key = "location"
                elif hl.startswith("what we are discussing"): key = "discussing"
                elif hl == "first contact": key = "first_contact"
                elif hl.startswith("meetings & calls held"): key = "meetings_held"
                elif hl == "current status": key = "status"
                elif hl.startswith("next step"): key = "next_step"
                elif hl.startswith("upcoming meeting"): key = "upcoming"
                elif hl == "last activity": key = "last_activity"
                elif hl.startswith("full conversation timeline"): key = "timeline"
                elif hl == "source": key = "source"
                if key and key not in idx:
                    idx[key] = j
            return i, idx
    return None, {}


def _sheet_reference_date(tabs) -> date:
    for r in (tabs.get("Summary") or [])[:8]:
        cells = [cell(c) for c in r]
        if cells and cells[0].lower().startswith("status as of") and len(cells) > 1:
            d = DateParser(date.today()).parse(cells[1])
            if d:
                return d
    return date.today()


def _leadership_rows(tabs) -> List[Dict[str, str]]:
    rows = tabs.get("Summary") or []
    out, active = [], False
    for r in rows:
        cells = [cell(c) for c in r] + ["", "", ""]
        first = cells[0]
        if re.match(r"^\d+\.\s*decisions", first.lower()):
            active = True
            continue
        if active:
            if first.lower() == "topic":
                continue
            if not first or re.match(r"^\d+\.\s", first) or first.lower().startswith(("sources", "each company")):
                if out:
                    break
                continue
            out.append({"topic": first, "need": cells[1], "why": cells[2]})
    return out


# ============================================================ timeline parsing
def parse_timeline(text: str, dp: DateParser, fallback_date: Optional[str]) -> List[Dict[str, Any]]:
    """Turns the 'Full conversation timeline' cell into dated activity entries."""
    entries: List[Dict[str, Any]] = []
    if not text:
        return entries
    normalized = re.sub(r"\s+(First contact:|Follow-ups:|Tracker:|WhatsApp group:|Note:)", r"\n\1", text)
    for line in [l.strip() for l in normalized.split("\n") if l.strip()]:
        m = re.match(r"^(First contact|Follow-ups|Tracker|WhatsApp group|Note):\s*(.*)$", line, re.I)
        label = m.group(1).lower() if m else ""
        body = m.group(2).strip() if m else line
        if label == "first contact":
            d = dp.iso(body)
            if d:
                entries.append({"kind": "first_contact", "date": d, "channel": "Outreach", "direction": "Sent",
                                "outcome": "First contact", "note": "First outreach to the organisation", "source": "Outreach tracker"})
        elif label == "follow-ups":
            for piece in [p.strip() for p in body.split(";") if p.strip()]:
                d = dp.iso(piece)
                if d:
                    entries.append({"kind": "follow_up", "date": d, "channel": "Email", "direction": "Sent",
                                    "outcome": "Follow-up sent", "note": "Follow-up sent", "source": "Outreach tracker"})
        elif label == "whatsapp group":
            for item in [x.strip() for x in body.split(" | ") if x.strip()]:
                im = re.match(r"^(\d{1,2}(?:\s*[-–]\s*\d{1,2})?\s+[A-Za-z]{3}[a-z]*)\s*:\s*(.+)$", item)
                d = dp.iso(im.group(1)) if im else None
                entries.append({"kind": "team_update", "date": d or fallback_date, "channel": "Team update",
                                "direction": "Internal", "outcome": "Team chat update",
                                "note": (im.group(2) if im else item).strip(), "source": "WhatsApp group"})
        else:
            # Tracker lines, notes and dated free lines like "6-10 Nov (Aritro): ..."
            dated = re.match(r"^(\d{1,2}(?:\s*[-–]\s*\d{1,2})?\s+[A-Za-z]{3}[a-z]*)\b[^:]{0,30}:\s*(.+)$", body)
            d = dp.iso(dated.group(1)) if dated else None
            if not d:
                all_dates = [dp.parse(x.group(0)) for x in re.finditer(r"\b\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\b", body)]
                all_dates = [x for x in all_dates if x and x <= dp.ref]
                d = max(all_dates).isoformat() if all_dates else fallback_date
            is_note = label == "note"
            entries.append({"kind": "note" if is_note else "tracker", "date": d, "channel": "Note" if is_note else "Tracker update",
                            "direction": "Internal", "outcome": "Note" if is_note else "Tracker update",
                            "note": body, "source": "Outreach tracker"})
    return entries


# ============================================================ stage mapping (by meaning, not by id)
class StageResolver:
    """Picks the stage for an imported record from the pipeline's own stages (Settings → Pipelines),
    using each stage's type (open / won / lost / parked), master-view group and milestone."""

    def __init__(self, stages: List[Dict[str, Any]]):
        self.by_pipe: Dict[str, List[Dict[str, Any]]] = {}
        for st in sorted(stages, key=lambda x: (x["pipeline_id"], x["stage_order"])):
            self.by_pipe.setdefault(st["pipeline_id"], []).append(st)

    def _first(self, pipe, pred, last=False):
        items = [s for s in self.by_pipe.get(pipe, []) if pred(s)]
        return (items[-1] if last else items[0]) if items else None

    def pick(self, pipe: str, meaning: str) -> Optional[Dict[str, Any]]:
        g = lambda s: s.get("master_group") or 0
        open_ = lambda s: s["stage_type"] == "open"
        options = {
            "first_contribution": [lambda: self._first(pipe, lambda s: s.get("milestone") == "first_contribution"),
                                   lambda: self._first(pipe, lambda s: s["stage_type"] == "won")],
            "declined": [lambda: self._first(pipe, lambda s: s["stage_type"] == "lost")],
            "parked": [lambda: self._first(pipe, lambda s: s["stage_type"] == "parked"),
                       lambda: self._first(pipe, lambda s: s["stage_type"] == "lost")],
            "proposal": [lambda: self._first(pipe, lambda s: open_(s) and g(s) == 4)],
            "held": [lambda: self._first(pipe, lambda s: open_(s) and g(s) == 3, last=True)],
            "conversation": [lambda: self._first(pipe, lambda s: open_(s) and g(s) == 3)],
            "reached_out": [lambda: self._first(pipe, lambda s: open_(s) and g(s) == 2)],
        }
        for f in options.get(meaning, []) + [lambda: self._first(pipe, open_), lambda: (self.by_pipe.get(pipe) or [None])[0]]:
            st = f()
            if st:
                return st
        return None


def classify_sheet_stage(rules: Dict[str, Any], temperatures: List[str], sheet_stage: str, status: str,
                         next_step: str, meetings_held: str) -> Tuple[str, Optional[str]]:
    """Sheet stage text (which mixes lifecycle and warmth) -> (meaning, temperature)."""
    st = (sheet_stage or "").strip().lower()
    temperature = next((t for t in temperatures if t.lower() == st), None)
    if st in [v.lower() for v in rules.get("existing_partner_values", [])]:
        return "first_contribution", None
    if st in [v.lower() for v in rules.get("declined_values", [])]:
        return "declined", None
    if st in [v.lower() for v in rules.get("parked_values", [])]:
        return "parked", None
    if re.search(rules["proposal_pattern"], f"{status} {next_step}", re.I):
        return "proposal", temperature
    if re.search(rules["held_pattern"], meetings_held or "", re.I) or re.search(rules["held_pattern"], status or "", re.I):
        return "held", temperature
    return "conversation", temperature


# ============================================================ main import
def run_import(tabs: Optional[Dict[str, List[List[str]]]] = None,
               tracker_rows: Optional[List[Dict[str, str]]] = None,
               run_by: Optional[str] = None,
               source_label: str = "sheet") -> Dict[str, Any]:
    from . import lookup_service as lk

    tabs = tabs or {}
    tracker_rows = tracker_rows if tracker_rows is not None else load_bundled_tracker_rows()
    ref_date = _sheet_reference_date(tabs) if tabs else date.today()
    dp = DateParser(ref_date)
    now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")

    stats = {"organisations": 0, "contacts": 0, "records_created": 0, "records_updated": 0, "records_kept_crm_edits": 0,
             "activities": 0, "meetings": 0, "tasks": 0, "contributions": 0, "leadership_asks": 0, "sheet_rows": 0}
    warnings: List[str] = []

    with get_db() as conn:
        rules = {**DEFAULT_IMPORT_RULES, **(lk.get_setting(conn, "import_rules", {}) or {})}
        temperatures = lk.values(conn, "temperature")
        follow_days = int(lk.get_setting(conn, "follow_up_days", 7) or 7)
        default_pipe = lk.get_setting(conn, "default_pipeline_id", None)
        pipelines = [p["id"] for p in conn.execute("SELECT id FROM pipelines ORDER BY sort_order, created_at").fetchall()]
        if default_pipe not in pipelines:
            default_pipe = pipelines[0] if pipelines else None
        if not default_pipe:
            raise RuntimeError("Create a pipeline first (Settings → Pipelines).")
        owners = OwnerIndex(conn.execute("SELECT * FROM users").fetchall())
        stages = StageResolver(conn.execute("SELECT * FROM stages").fetchall())
        device_types = [r for r in lk.contribution_types(conn) if (r["meta"] or {}).get("unit") == "devices"]
        device_type = device_types[0]["value"] if device_types else None
        edited_by_audit = {r["entity_id"] for r in conn.execute(
            "SELECT DISTINCT entity_id FROM audit_log WHERE entity = 'deal' AND action IN ('Stage Changed', 'Stage changed', 'Updated Initiative', 'Updated record')"
        ).fetchall()}

    # ---- tracker rows grouped by company (one company can be on several owners' tabs)
    tracker_groups: Dict[str, List[Dict[str, str]]] = {}
    for r in tracker_rows:
        comp = (r.get("Company") or "").strip()
        if comp:
            tracker_groups.setdefault(norm_company_key(comp), []).append(dict(r))

    def find_tracker(company: str) -> Tuple[Optional[str], List[Dict[str, str]]]:
        aliases = company_aliases(company)
        for a in aliases:
            if a in tracker_groups:
                return a, tracker_groups[a]
        for k, rows in tracker_groups.items():
            row_aliases = company_aliases(rows[0].get("Company", ""))
            if set(aliases) & set(row_aliases):
                return k, rows
            for a in aliases:
                for b in row_aliases:
                    short, long_ = sorted((a, b), key=len)
                    if len(short) >= 6 and long_.startswith(short):
                        return k, rows
        return None, []

    # ---- accounts from the consolidated view (row numbers kept for the raw copy)
    accounts: List[Dict[str, Any]] = []
    for tab in ("Existing partners", "Prospects"):
        rows = tabs.get(tab) or []
        hi, idx = _find_header(rows)
        if hi is None:
            if rows:
                warnings.append(f"Tab '{tab}': header row with 'Company' and 'Stage' not found")
            continue
        header = [cell(h) for h in rows[hi]]
        for rn, r in enumerate(rows[hi + 1:], start=hi + 2):
            get = lambda k: cell(r[idx[k]]) if (k in idx and idx[k] < len(r)) else ""
            if not get("company"):
                continue
            raw = {header[j]: cell(r[j]) for j in range(min(len(header), len(r))) if header[j] and cell(r[j])}
            accounts.append({k: get(k) for k in idx} | {"tab": tab, "_row": rn, "_raw": raw})

    matched_keys = set()
    for a in accounts:
        k, rows = find_tracker(a["company"])
        a["_tracker_rows"] = rows
        if k:
            matched_keys.add(k)

    # Tracker-only companies (newer conversations not yet in the consolidated view)
    for k, rows in tracker_groups.items():
        if k in matched_keys:
            continue
        first = rows[0]
        ns = first.get("Next step", "")
        stage = (rules.get("declined_values") or ["declined"])[0] if re.search(rules["closed_pattern"], ns, re.I) else ""
        accounts.append({
            "tab": "Tracker", "category": first.get("Track", ""), "company": first["Company"], "stage": stage,
            "owner": " / ".join(r.get("Owner", "") for r in rows), "contacts": "", "location": first.get("Location", ""),
            "discussing": "", "first_contact": first.get("First outreach", ""), "meetings_held": "", "status": ns,
            "next_step": ns, "upcoming": "", "last_activity": max((r.get("Last touch", "") for r in rows), default=""),
            "timeline": "", "source": "Tracker", "_tracker_rows": rows, "_raw": None,
        })

    # ---- meetings tab
    meetings = []
    mrows = tabs.get("Meetings & calls") or []
    m_hdr = next((i for i, r in enumerate(mrows[:5]) if "Company" in [cell(c) for c in r]), None)
    if m_hdr is not None:
        h = [cell(c) for c in mrows[m_hdr]]
        col = {name: h.index(name) for name in h if name}
        for rn, r in enumerate(mrows[m_hdr + 1:], start=m_hdr + 2):
            g = lambda name: cell(r[col[name]]) if name in col and col[name] < len(r) else ""
            if not g("Company"):
                continue
            meetings.append({"date_raw": g("Date"), "company": g("Company"), "status": g("Status") or "Held",
                             "sama": g("Sama side"), "their": g("Their side"), "agenda": g("What happened / agenda"),
                             "source": g("Source"), "_row": rn,
                             "_raw": {h[j]: cell(r[j]) for j in range(min(len(h), len(r))) if h[j] and cell(r[j])}})

    leadership = _leadership_rows(tabs)

    with get_db() as conn:
        company_to_deal: Dict[str, Dict[str, Any]] = {}

        def save_raw(workbook, tab, row_number, company, owner_label, comp_id, deal_id, data):
            rid = stable_id("sr", f"{workbook}|{tab}|{company}|{owner_label or ''}", 12)
            payload = json.dumps(data, ensure_ascii=False)
            if conn.execute("SELECT id FROM sheet_rows WHERE id = ?", (rid,)).fetchone():
                conn.execute("UPDATE sheet_rows SET row_number = ?, company_name = ?, company_id = ?, deal_id = ?, data = ?, imported_at = ? WHERE id = ?",
                             (row_number, company, comp_id, deal_id, payload, now_iso, rid))
            else:
                conn.execute("INSERT INTO sheet_rows (id, workbook, tab, row_number, company_name, owner_label, company_id, deal_id, data, imported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                             (rid, workbook, tab, row_number, company, owner_label, comp_id, deal_id, payload, now_iso))
            stats["sheet_rows"] += 1

        for a in accounts:
            comp_name = a["company"].strip()
            trs = a.get("_tracker_rows") or []
            # Owners: consolidated "Sama owner" first, then every tracker tab the company appears on
            owner_ids = owners.resolve_all(a.get("owner", ""))
            for tr in trs:
                for uid in owners.resolve_all(tr.get("Owner", "")):
                    if uid not in owner_ids:
                        owner_ids.append(uid)
            owner_id = owner_ids[0] if owner_ids else None
            collaborators = owner_ids[1:]
            owner_label = a.get("owner") or None
            if a.get("owner") and not owner_ids and "confirm" not in a["owner"].lower():
                warnings.append(f"{comp_name}: owner '{a['owner']}' is not a CRM user (add them or an alias in Settings → Team)")
            primary_tr = next((tr for tr in trs if owner_id and owners.resolve(tr.get("Owner", "")) == owner_id), trs[0] if trs else {})
            track = primary_tr.get("Track", "") or ""
            org_types = lk.values(conn, "org_category")
            org_category = (lk.org_category_for_sheet(conn, a.get("category", ""), "")     # the sheet's own Category
                            or lk.org_category_from_name(conn, comp_name)                # "Project Shiksha (NGO)"
                            or lk.org_category_for_sheet(conn, track, "")                 # tracker Track
                            or (org_types[0] if org_types else None))
            pipeline_id = (lk.pipeline_for_org_category(conn, org_category) or lk.pipeline_for_track(conn, track)
                           or lk.pipeline_for_track(conn, a.get("category", "")) or default_pipe)
            if pipeline_id not in pipelines:
                pipeline_id = default_pipe

            # Organisation
            comp_id = stable_id("comp", comp_name)
            if not conn.execute("SELECT id FROM companies WHERE id = ?", (comp_id,)).fetchone():
                # The organisation may already exist under another id (added in the CRM before this import)
                from .record_rules import find_company
                same = find_company(conn, comp_name)
                if same:
                    comp_id = same["id"]
            people: List[Dict[str, str]] = []
            for tr in trs:
                for c in split_contacts(tr.get("Contact name", ""), tr.get("Designation", ""), tr.get("Email / phone", "")):
                    if not any(p["first_name"].lower() == c["first_name"].lower() and p["last_name"].lower() == c["last_name"].lower() for p in people):
                        people.append(c)
            for extra in split_contacts(a.get("contacts", ""), "", ""):
                if not any(p["first_name"].lower() == extra["first_name"].lower() for p in people):
                    people.append(extra)
            website = next((f"https://{c['email'].split('@', 1)[1]}" for c in people
                            if c["email"] and c["email"].split("@", 1)[1] not in FREE_DOMAINS), None)
            locs = [x.strip() for x in [a.get("location", "")] + [tr.get("Location", "") for tr in trs] if x and x.strip()]
            location = "; ".join(dict.fromkeys(locs))
            other_names = [tr.get("Company", "").strip() for tr in trs if tr.get("Company", "").strip() and tr.get("Company", "").strip() != comp_name]
            prev_aka = conn.execute("SELECT also_known_as FROM companies WHERE id = ?", (comp_id,)).fetchone()
            aka_list = [x.strip() for x in ((prev_aka or {}).get("also_known_as") or "").split(";") if x.strip()]
            aka = "; ".join(dict.fromkeys(aka_list + other_names)) or None
            if conn.execute("SELECT id FROM companies WHERE id = ?", (comp_id,)).fetchone():
                conn.execute("UPDATE companies SET also_known_as = ? WHERE id = ?", (aka, comp_id))
                conn.execute("""UPDATE companies SET name = ?, website = COALESCE(website, ?), category = COALESCE(category, ?),
                                industry = COALESCE(industry, ?), location = COALESCE(NULLIF(location, ''), ?),
                                owner_id = COALESCE(owner_id, ?), external_ref = ? WHERE id = ?""",
                             (comp_name, website, org_category, org_category, location, owner_id, f"sheet:{comp_name}", comp_id))
            else:
                conn.execute("""INSERT INTO companies (id, name, website, industry, location, owner_id, tags, category, external_ref, also_known_as)
                                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                             (comp_id, comp_name, website, org_category, location, owner_id, "[]", org_category, f"sheet:{comp_name}", aka))
            stats["organisations"] += 1

            # Contacts (fill blanks only; never overwrite CRM edits)
            primary_contact_id = None
            from .record_rules import find_contact_by_email, clean_email
            for c in people:
                c["email"] = clean_email(c.get("email")) or ""
                ct_id = stable_id("ct", f"{comp_id}:{c['first_name']}:{c['last_name']}")
                if c["email"]:
                    owner_of_email = find_contact_by_email(conn, c["email"], exclude_id=ct_id)
                    if owner_of_email and not conn.execute("SELECT id FROM contacts WHERE id = ?", (ct_id,)).fetchone():
                        ct_id = owner_of_email["id"]      # same person already in the CRM (e.g. added by hand)
                    elif owner_of_email:
                        c["email"] = ""                   # another contact already holds this email; don't duplicate it
                primary_contact_id = primary_contact_id or ct_id
                if conn.execute("SELECT id FROM contacts WHERE id = ?", (ct_id,)).fetchone():
                    conn.execute("""UPDATE contacts SET email = COALESCE(NULLIF(email, ''), NULLIF(?, '')),
                                    phone = COALESCE(NULLIF(phone, ''), NULLIF(?, '')), title = COALESCE(NULLIF(title, ''), NULLIF(?, '')),
                                    notes = COALESCE(NULLIF(notes, ''), NULLIF(?, '')), location = COALESCE(NULLIF(location, ''), NULLIF(?, '')),
                                    company_id = COALESCE(company_id, ?), owner_id = COALESCE(owner_id, ?) WHERE id = ?""",
                                 (c["email"], c["phone"], c["title"], c.get("note", ""), location, comp_id, owner_id, ct_id))
                else:
                    conn.execute("""INSERT INTO contacts (id, first_name, last_name, email, phone, title, company_id, source, owner_id,
                                    status, location, notes, external_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                                 (ct_id, c["first_name"], c["last_name"], c["email"] or None, c["phone"] or None, c["title"] or None,
                                  comp_id, f"Outreach sheet ({primary_tr.get('Channel') or 'Tracker'})", owner_id, "Active", location or None,
                                  c.get("note") or None, f"sheet:{comp_name}:{c['first_name']} {c['last_name']}".strip()))
                stats["contacts"] += 1

            # Stage / temperature / types
            meaning, temperature = classify_sheet_stage(rules, temperatures, a.get("stage", ""), a.get("status", ""),
                                                        a.get("next_step", ""), a.get("meetings_held", ""))
            stage = stages.pick(pipeline_id, meaning)
            if not stage:
                warnings.append(f"{comp_name}: pipeline '{pipeline_id}' has no stages")
                continue
            stage_id = stage["id"]
            is_closed = stage["stage_type"] in ("lost", "parked")
            discussing = a.get("discussing", "")
            types = lk.infer_contribution_types(conn, discussing)
            if not types and a.get("tab") == "Tracker":
                types = lk.infer_contribution_types(conn, a.get("status", ""))
            programmes = lk.infer_programmes(conn, discussing, a.get("status", ""), a.get("next_step", ""))
            prios = lk.values(conn, "priority")
            priority = next(((tr.get("Priority") or "").strip().upper() for tr in ([primary_tr] + trs)
                             if (tr.get("Priority") or "").strip().upper() in prios), None)
            first_candidates = [d for d in [dp.iso(a.get("first_contact", ""))] + [dp.iso(tr.get("First outreach", "")) for tr in trs] if d]
            first_contact = min(first_candidates) if first_candidates else None
            last_candidates = [d for d in [dp.iso(a.get("last_activity", ""))] + [dp.iso(tr.get("Last touch", "")) for tr in trs] if d]
            last_activity = max(last_candidates) if last_candidates else None
            upcoming = a.get("upcoming", "")
            upcoming_date = dp.iso(upcoming.split(":", 1)[0]) if upcoming else None
            next_step = a.get("next_step", "")          # kept exactly as written ("None (closed)" included)
            actionable = bool(next_step) and not next_step.lower().startswith("none")
            next_due = upcoming_date or (None if is_closed or not actionable else
                                         ((date.fromisoformat(last_activity) + timedelta(days=follow_days)).isoformat() if last_activity else ref_date.isoformat()))
            lost_reason = (a.get("status") or "")[:300] if is_closed else None
            deal_id = stable_id("dl", f"{pipeline_id}:{comp_name}")

            sheet_fields = {
                "category": a.get("category") or track or None, "discussing": discussing or None,
                "current_status": a.get("status") or None, "next_step": next_step or None, "next_step_due": next_due,
                "upcoming_meeting": upcoming or None, "first_contact_at": first_contact, "last_activity_at": last_activity,
                "location": location or None, "priority": priority, "sheet_timeline": a.get("timeline") or None,
                "sheet_stage": a.get("stage") or None, "meetings_summary": a.get("meetings_held") or None,
                "lead_source": a.get("source") or None, "track": track or None,
                "outreach_channel": _canon_channel(conn, primary_tr.get("Channel")), "owner_label": owner_label,
                "contacts_raw": _contacts_raw(a.get("contacts", ""), trs) or None,
            }
            existing = conn.execute("SELECT * FROM deals WHERE id = ?", (deal_id,)).fetchone()
            other_pipeline = False
            if not existing:
                # Same organisation already has a record under another id (old sheet sync, or added by hand):
                # reuse it rather than create a second record. Same pipeline first; else a never-imported one.
                same = conn.execute("""SELECT * FROM deals WHERE company_id = ? AND pipeline_id = ?
                                       ORDER BY CASE WHEN imported_at IS NULL THEN 1 ELSE 0 END, created_at LIMIT 1""",
                                    (comp_id, pipeline_id)).fetchone()
                if not same:
                    same = conn.execute("SELECT * FROM deals WHERE company_id = ? AND imported_at IS NULL ORDER BY created_at LIMIT 1",
                                        (comp_id,)).fetchone()
                    other_pipeline = bool(same)
                if same:
                    existing, deal_id = same, same["id"]
            crm_edited = False
            if not existing:
                cols = ["id", "title", "contact_id", "company_id", "pipeline_id", "stage_id", "amount", "currency", "probability",
                        "closing_date", "owner_id", "source", "donation_type", "contribution_types", "programmes", "temperature",
                        "lost_reason", "tags", "external_ref", "updated_at", "imported_at", "needs_leadership", "collaborators"] + list(sheet_fields)
                vals = [deal_id, comp_name, primary_contact_id, comp_id, pipeline_id, stage_id, 0, "₹", stage["probability"],
                        next_due or last_activity or ref_date.isoformat(), owner_id, "Google Sheet Sync", donation_label(types),
                        json.dumps(types), json.dumps(programmes), temperature, lost_reason, "[]", f"sheet:{comp_name}",
                        now_iso, now_iso, False, json.dumps(collaborators)] + list(sheet_fields.values())
                conn.execute(f"INSERT INTO deals ({', '.join(cols)}) VALUES ({', '.join('?' for _ in cols)})", vals)
                stats["records_created"] += 1
            else:
                if existing.get("imported_at"):
                    crm_edited = bool(existing.get("updated_at")) and str(existing["updated_at"]) > str(existing["imported_at"])
                else:
                    crm_edited = deal_id in edited_by_audit  # records from the old sync: any stage move/edit counts
                crm_edited = crm_edited or other_pipeline    # never move a record between pipelines on import
                # Dates are facts, not edits: the latest touch and the earliest outreach win, whoever recorded them
                prev_last = str(existing.get("last_activity_at") or "")[:10]
                if prev_last and (not last_activity or prev_last > last_activity):
                    sheet_fields["last_activity_at"] = prev_last  # emails / logged calls may be newer than the sheet
                prev_first = str(existing.get("first_contact_at") or "")[:10]
                if prev_first and (not first_contact or prev_first < first_contact):
                    sheet_fields["first_contact_at"] = prev_first
                if crm_edited:
                    # The CRM owns this record now: keep the team's stage/owner/text and only fill empty fields.
                    # The sheet's own copies (shown as "as written in the sheet") and the two dates always refresh.
                    always = SHEET_MIRROR_FIELDS + ("first_contact_at", "last_activity_at")
                    sets, params = [], []
                    for k, v in sheet_fields.items():
                        if (k in always and v and v != existing.get(k)) or (v and not existing.get(k)):
                            sets.append(f"{k} = ?")
                            params.append(v)
                    if not as_list(existing.get("contribution_types")) and types:
                        sets += ["contribution_types = ?", "donation_type = ?"]
                        params += [json.dumps(types), donation_label(types)]
                    if sets:
                        conn.execute(f"UPDATE deals SET {', '.join(sets)} WHERE id = ?", params + [deal_id])
                    stats["records_kept_crm_edits"] += 1
                else:
                    merged_types = list(dict.fromkeys(types + as_list(existing.get("contribution_types"))))
                    upd = {**sheet_fields, "title": comp_name, "company_id": comp_id, "stage_id": stage_id,
                           "probability": stage["probability"], "owner_id": owner_id, "temperature": temperature,
                           "closing_date": next_due or sheet_fields["last_activity_at"] or ref_date.isoformat(),
                           "contribution_types": json.dumps(merged_types), "donation_type": donation_label(merged_types),
                           "programmes": json.dumps(programmes), "lost_reason": lost_reason, "external_ref": f"sheet:{comp_name}",
                           "collaborators": json.dumps(collaborators), "updated_at": now_iso, "imported_at": now_iso}
                    conn.execute(f"UPDATE deals SET {', '.join(k + ' = ?' for k in upd)}, contact_id = COALESCE(contact_id, ?) WHERE id = ?",
                                 list(upd.values()) + [primary_contact_id, deal_id])
                    stats["records_updated"] += 1

            apply_contribution_milestone(conn, deal_id)
            conn.execute("DELETE FROM touchpoints WHERE id = ?", (stable_id("tp", f"sheet_tl:{deal_id}"),))

            # Verbatim copies of the source rows
            if a.get("_raw"):
                save_raw("consolidated", a["tab"], a.get("_row"), comp_name, None, comp_id, deal_id, a["_raw"])
            for tr in trs:
                save_raw("tracker", tr.get("Owner", ""), None, comp_name, tr.get("Owner", ""), comp_id, deal_id,
                         {k: v for k, v in tr.items() if v})

            # Timeline: parsed conversation history + each owner's tracker status
            for e in parse_timeline(a.get("timeline", ""), dp, last_activity or first_contact):
                ref = "sheet:" + hashlib.sha1(f"{deal_id}|{e['kind']}|{e['date']}|{e['note'][:120]}".encode()).hexdigest()[:16]
                _upsert_touchpoint(conn, ref, deal_id, primary_contact_id, e, owner_id)
                stats["activities"] += 1
            for tr in trs:
                if not tr.get("Next step"):
                    continue
                d = dp.iso(tr.get("Last touch", "")) or last_activity
                uid = owners.resolve(tr.get("Owner", "")) or owner_id
                e = {"date": d, "channel": "Tracker update", "direction": "Internal", "outcome": f"Tracker ({tr.get('Owner', '')})",
                     "note": f"{tr['Next step']}" + (f"\nChannel: {tr['Channel']}" if tr.get("Channel") else ""),
                     "source": f"Outreach tracker · {tr.get('Owner', '')}"}
                ref = "sheet:" + hashlib.sha1(f"{deal_id}|tracker|{tr.get('Owner', '')}|{d}|{tr['Next step'][:120]}".encode()).hexdigest()[:16]
                _upsert_touchpoint(conn, ref, deal_id, primary_contact_id, e, uid)
                stats["activities"] += 1

            # Next step -> task (stable id; a task the team completed is never reopened)
            if actionable and not is_closed:
                task_id = stable_id("tsk", f"sheet_ns:{deal_id}")
                prio = lk.task_priority_for(conn, priority, temperature)
                subject = f"{comp_name}: {next_step}"[:220]
                t = conn.execute("SELECT id, status FROM tasks WHERE id = ?", (task_id,)).fetchone()
                if t:
                    if t["status"] != "Completed" and not crm_edited:
                        conn.execute("UPDATE tasks SET subject = ?, due_at = ?, priority = ?, owner_id = ? WHERE id = ?",
                                     (subject, next_due or ref_date.isoformat(), prio, owner_id, task_id))
                else:
                    conn.execute("""INSERT INTO tasks (id, subject, due_at, priority, status, owner_id, related_type, related_id)
                                    VALUES (?, ?, ?, ?, 'Pending', ?, 'deal', ?)""",
                                 (task_id, subject, next_due or ref_date.isoformat(), prio, owner_id, deal_id))
                stats["tasks"] += 1

            for alias in company_aliases(comp_name):
                company_to_deal.setdefault(alias, {"deal_id": deal_id, "company": comp_name, "owner_id": owner_id,
                                                   "contact_id": primary_contact_id, "comp_id": comp_id})

        # ---- Meetings & calls
        def find_deal(name):
            for al in company_aliases(name):
                if al in company_to_deal:
                    return company_to_deal[al]
            for al in company_aliases(name):
                for k, v in company_to_deal.items():
                    short, long_ = sorted((al, k), key=len)
                    if len(short) >= 6 and long_.startswith(short):
                        return v
            return None

        for m in meetings:
            target = find_deal(m["company"])
            save_raw("consolidated", "Meetings & calls", m["_row"], m["company"], f"{m['date_raw']}|{m['agenda'][:60]}",
                     target["comp_id"] if target else None, target["deal_id"] if target else None, m["_raw"])
            if not target:
                warnings.append(f"Meeting with '{m['company']}' ({m['date_raw'] or 'no date'}) has no matching organisation")
                continue
            m_date = dp.iso(m["date_raw"])
            legacy_id = stable_id("tp", f"mtg:{_legacy_date(dp, m['date_raw'])}:{m['company']}:{m['agenda'][:40]}")
            when = m_date or m["date_raw"] or "date not recorded"
            note = f"Meeting ({m['status']}) — Sama: {m['sama'] or '—'} | Partner: {m['their'] or '—'}\n{m['agenda']}".strip()
            if not m_date and m["date_raw"]:
                note += f"\nDate in sheet: {m['date_raw']}"
            user_id = owners.resolve(m["sama"]) or target["owner_id"]
            occurred = f"{m_date}T11:00:00+05:30" if m_date else None
            # No date in the sheet: the meeting is kept on the record, marked "date not recorded", and left
            # out of date-based reports. occurred_at then only orders it (at the record's first contact).
            date_unknown = not m_date
            if date_unknown:
                fc = conn.execute("SELECT first_contact_at FROM deals WHERE id = ?", (target["deal_id"],)).fetchone()
                occurred = f"{str((fc or {}).get('first_contact_at') or ref_date.isoformat())[:10]}T09:00:00+05:30"
            row = conn.execute("SELECT id FROM touchpoints WHERE id = ?", (legacy_id,)).fetchone()
            if row:
                conn.execute("""UPDATE touchpoints SET deal_id = ?, channel = 'Meeting', outcome = ?, note = ?, user_id = ?,
                                occurred_at = ?, date_unknown = ?, sama_side = ?, their_side = ?, source = ?, external_ref = ? WHERE id = ?""",
                             (target["deal_id"], m["status"], note, user_id, occurred, date_unknown, m["sama"], m["their"],
                              m["source"] or "Outreach sheet", f"sheet:mtg:{legacy_id}", legacy_id))
            else:
                conn.execute("""INSERT INTO touchpoints (id, contact_id, deal_id, channel, direction, outcome, note, user_id, occurred_at,
                                date_unknown, sama_side, their_side, source, external_ref)
                                VALUES (?, ?, ?, 'Meeting', 'Outbound', ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                             (legacy_id, target["contact_id"], target["deal_id"], m["status"], note, user_id,
                              occurred, date_unknown, m["sama"], m["their"],
                              m["source"] or "Outreach sheet", f"sheet:mtg:{legacy_id}"))
            stats["meetings"] += 1

            if m_date and m["status"].lower() in ("planned", "upcoming", "deadline") and m_date >= ref_date.isoformat():
                tid = stable_id("tsk", f"sheet_mtg:{legacy_id}")
                if not conn.execute("SELECT id FROM tasks WHERE id = ?", (tid,)).fetchone():
                    label = "Deadline" if m["status"].lower() == "deadline" else "Meeting"
                    conn.execute("""INSERT INTO tasks (id, subject, due_at, priority, status, owner_id, related_type, related_id)
                                    VALUES (?, ?, ?, 'High', 'Pending', ?, 'deal', ?)""",
                                 (tid, f"{label}: {target['company']} — {m['agenda']}"[:220], m_date, user_id, target["deal_id"]))
                    stats["tasks"] += 1

            # Recorded handovers become contributions (only when the sheet gives a count)
            hm = re.search(rules["handover_pattern"], m["agenda"], re.I)
            if hm and device_type and m["status"].lower() == "held" and m_date:
                cref = f"sheet:contrib:{legacy_id}"
                if not conn.execute("SELECT id FROM contributions WHERE external_ref = ?", (cref,)).fetchone():
                    conn.execute("""INSERT INTO contributions (id, deal_id, company_id, contribution_type, description, quantity,
                                    received_on, source, external_ref, recorded_by, acknowledgement_sent)
                                    VALUES (?, ?, ?, ?, ?, ?, ?, 'Sheet import', ?, ?, ?)""",
                                 (f"cb_{uuid.uuid4().hex[:10]}", target["deal_id"], target["comp_id"], device_type,
                                  m["agenda"], int(hm.group(1)), m_date, cref, run_by, False))
                    stats["contributions"] += 1
                d = conn.execute("SELECT contribution_types FROM deals WHERE id = ?", (target["deal_id"],)).fetchone()
                types = as_list(d["contribution_types"]) if d else []
                if device_type not in types:
                    types = [device_type] + types
                    conn.execute("UPDATE deals SET contribution_types = ?, donation_type = ? WHERE id = ?",
                                 (json.dumps(types), donation_label(types), target["deal_id"]))
                apply_contribution_milestone(conn, target["deal_id"])

        # ---- Leadership asks (Summary tab, "Decisions ... needed from leadership")
        for did in _previous_flagged(conn):
            conn.execute("UPDATE deals SET needs_leadership = ?, leadership_ask = NULL WHERE id = ?", (False, did))
        flagged: Dict[str, List[str]] = {}
        all_names: Dict[str, Tuple[str, set]] = {}
        for alias, v in company_to_deal.items():
            all_names.setdefault(v["deal_id"], (v["company"], set()))[1].add(alias)

        def probes_for(cname, aliases):
            words = [w for w in re.split(r"[^a-z0-9]+", re.sub(r"\([^)]*\)", " ", cname.lower())) if len(w) >= 4]
            return set(words[:1]) | {al for al in aliases if len(al) >= 4}

        for item in leadership:
            save_raw("consolidated", "Summary: leadership asks", None, item["topic"], None, None, None, item)
            blob_topic = re.sub(r"[^a-z0-9]+", " ", item["topic"].lower())
            blob_why = re.sub(r"[^a-z0-9]+", " ", item["why"].lower())
            hits = [did for did, (cn, al) in all_names.items() if any(re.search(rf"\b{re.escape(p)}\b", blob_topic) for p in probes_for(cn, al))]
            if not hits:
                hits = [did for did, (cn, al) in all_names.items() if any(re.search(rf"\b{re.escape(p)}\b", blob_why) for p in probes_for(cn, al))]
            if not hits:
                warnings.append(f"Leadership ask '{item['topic']}' did not match an organisation")
            for did in hits:
                flagged.setdefault(did, []).append(f"{item['topic']}: {item['need']}" + (f" (why: {item['why']})" if item["why"] else ""))
        for did, asks in flagged.items():
            conn.execute("UPDATE deals SET needs_leadership = ?, leadership_ask = ? WHERE id = ?", (True, "\n".join(asks)[:2000], did))
            stats["leadership_asks"] += 1

        summary = {"status": "ok", "source": source_label, "sheet_date": ref_date.isoformat(), **stats,
                   "warnings": warnings[:80], "leadership_flagged": list(flagged.keys())}
        conn.execute("INSERT INTO sync_runs (id, source, status, summary, run_by) VALUES (?, ?, ?, ?, ?)",
                     (f"sync_{uuid.uuid4().hex[:10]}", f"sheet_import:{source_label}", "ok", json.dumps(summary), run_by))
    summary.pop("leadership_flagged", None)
    return summary


def _contacts_raw(consolidated_contacts: str, tracker_rows: List[Dict[str, str]]) -> str:
    """Contact details exactly as written in the sheets (names, designations, numbers incl. extensions)."""
    lines = []
    if consolidated_contacts:
        lines.append(consolidated_contacts)
    for tr in tracker_rows:
        bits = [f"{k}: {tr[k]}" for k in ("Contact name", "Designation", "Email / phone") if tr.get(k)]
        if bits:
            lines.append(f"[{tr.get('Owner', 'Tracker')}] " + " | ".join(bits))
    return "\n".join(lines)


def _legacy_date(dp: DateParser, raw: str) -> str:
    """The previous sync keyed meetings by its own parsed date; reproduce it so ids match."""
    d = dp.iso(raw)
    return d or "2026-11-15"


def _upsert_touchpoint(conn, ref: str, deal_id: str, contact_id: Optional[str], e: Dict[str, Any], owner_id: Optional[str]):
    occurred = f"{e['date']}T10:00:00+05:30" if e.get("date") else None
    row = conn.execute("SELECT id FROM touchpoints WHERE external_ref = ?", (ref,)).fetchone()
    if row:
        conn.execute("UPDATE touchpoints SET note = ?, outcome = ?, channel = ?, source = ? WHERE id = ?",
                     (e["note"][:2500], e["outcome"], e["channel"], e["source"], row["id"]))
        return
    conn.execute("""INSERT INTO touchpoints (id, contact_id, deal_id, channel, direction, outcome, note, user_id, occurred_at, source, external_ref)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                 (f"tp_{uuid.uuid4().hex[:10]}", contact_id, deal_id, e["channel"], e["direction"], e["outcome"],
                  e["note"][:2500], owner_id, occurred or datetime.now(timezone.utc).isoformat(timespec="seconds"),
                  e["source"], ref))


def _previous_flagged(conn) -> List[str]:
    row = conn.execute("SELECT summary FROM sync_runs WHERE source LIKE 'sheet_import:%' AND status = 'ok' ORDER BY started_at DESC LIMIT 1").fetchone()
    if not row:
        return []
    s = row["summary"]
    if isinstance(s, str):
        try:
            s = json.loads(s)
        except Exception:
            return []
    return list((s or {}).get("leadership_flagged") or [])


# ============================================================ data check (sheet → CRM coverage)
def coverage_report(conn, samples_per_field: int = 5) -> Dict[str, Any]:
    """
    For every original sheet cell kept in `sheet_rows`, checks whether its value is stored in the CRM's
    structured data for that record (record fields, organisation, contacts, timeline, tasks, contributions,
    owner). Returns per-column counts and examples of anything not found.
    """
    def norm(v):
        return re.sub(r"\s+", " ", str(v or "")).strip().lower()

    users = {u["id"]: f"{u.get('name') or ''} {u.get('email') or ''} {u.get('aliases') or ''}" for u in conn.execute("SELECT * FROM users").fetchall()}
    hay: Dict[str, List[str]] = {}

    def add(key, row):
        if key:
            hay.setdefault(key, []).extend(str(v) for v in row.values() if v not in (None, ""))

    for d in conn.execute("SELECT d.*, s.name AS stage_name FROM deals d LEFT JOIN stages s ON s.id = d.stage_id").fetchall():
        add(d["id"], d)
        hay[d["id"]].append(users.get(d.get("owner_id"), ""))
        for uid in (as_list(d.get("collaborators")) or []):
            hay[d["id"]].append(users.get(uid, ""))
        co = conn.execute("SELECT * FROM companies WHERE id = ?", (d.get("company_id"),)).fetchone()
        if co:
            add(d["id"], co)
        for ct in conn.execute("SELECT * FROM contacts WHERE company_id = ?", (d.get("company_id"),)).fetchall():
            add(d["id"], ct)
    for table, col in (("touchpoints", "deal_id"), ("tasks", "related_id"), ("contributions", "deal_id")):
        for r in conn.execute(f"SELECT * FROM {table} WHERE {col} IS NOT NULL").fetchall():
            add(r[col], r)
            if table == "touchpoints":
                hay.setdefault(r[col], []).append(users.get(r.get("user_id"), ""))
    blob = {k: norm(" | ".join(v)) for k, v in hay.items()}
    dp = DateParser(date.today())

    def found(b, value) -> bool:
        v = norm(value)
        if not v or v in b:
            return True
        d = dp.iso(value)
        if d and d in b:
            return True
        parts = [p.strip() for p in re.split(r"[;|\n]|→", str(value)) if p.strip()]
        if len(parts) > 1:
            return all(found(b, p) for p in parts)
        toks = re.findall(r"[\w.+-]+@[\w-]+\.[\w.-]+|\d{5}[\s-]?\d{5}", str(value))
        return bool(toks) and all(norm(t) in b or norm(t).replace(" ", "") in b.replace(" ", "") for t in toks)

    fields: Dict[str, Dict[str, Any]] = {}
    total = missing = 0
    unlinked = 0
    for r in conn.execute("SELECT * FROM sheet_rows").fetchall():
        if r["tab"].startswith("Summary"):
            continue
        data = r["data"] if isinstance(r["data"], dict) else (json.loads(r["data"]) if r["data"] else {})
        b = blob.get(r.get("deal_id") or "", "")
        if not r.get("deal_id"):
            unlinked += 1
        tab_label = "Outreach tracker" if r["workbook"] == "tracker" else r["tab"]
        for col, val in data.items():
            if col.lower().startswith("days since") or col == "Owner":
                continue
            key = f"{tab_label} › {col}"
            f = fields.setdefault(key, {"field": key, "cells": 0, "missing": 0, "examples": []})
            f["cells"] += 1
            total += 1
            if not found(b, val):
                f["missing"] += 1
                missing += 1
                if len(f["examples"]) < samples_per_field:
                    f["examples"].append({"company": r.get("company_name"), "value": str(val)[:160], "deal_id": r.get("deal_id")})
    return {
        "cells_checked": total,
        "cells_stored": total - missing,
        "cells_not_found": missing,
        "rows_without_record": unlinked,
        "fields": sorted(fields.values(), key=lambda x: (-x["missing"], x["field"])),
        "note": "Values not found are still kept verbatim under each record's 'original sheet rows'. Where the consolidated "
                "view and an owner's tab disagree on a date, the CRM keeps the newer one.",
    }


def _canon_channel(conn, raw):
    """'Email + call' and 'Email + Call' are stored the same way (spelling from Settings → Lists → Channel)."""
    from . import channel_service as chs
    return chs.canonical_for_record(conn, raw) if raw else None
