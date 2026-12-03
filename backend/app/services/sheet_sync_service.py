import csv
import hashlib
import io
import json
import logging
import re
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
import requests

from ..database import get_db

logger = logging.getLogger("sheet_sync_service")

DEFAULT_SHEET_ID = "19Ygg1LcayxiJy4yS_KZMfZim68C84NdcSIb0daBQqds"
TAB_GIDS = {
    "existing": "10",
    "prospects": "11",
    "meetings": "2005993859",
}
ENRICH_CSV_PATH = Path(__file__).resolve().parent.parent / "data" / "outreach_master_enrich.csv"

OWNER_NAME_TO_ID = {
    "brendon": "u_brendon",
    "aritro": "u_aritra",
    "aritra": "u_aritra",
    "bhavik": "u_bhavik",
    "chelsy": "u_chelsy",
    "manisha": "u_manisha",
    "sahil": "u_sahil",
    "ganesh": "u_ganesh",
    "soumili": "u_soumili",
    "shweta": "u_shweta",
}

SHEET_STAGE_TO_CORP_ID = {
    "warm": ("corp_s1", 35),
    "waiting on them": ("corp_s2", 50),
    "hot": ("corp_s3", 75),
    "gone quiet": ("corp_s4", 20),
    "existing partner": ("corp_s5", 100),
    "parked": ("corp_s6", 10),
    "declined": ("corp_s7", 0),
}

FREE_DOMAINS = {
    "gmail.com", "yahoo.com", "yahoo.co.in", "outlook.com", "hotmail.com",
    "live.com", "icloud.com", "proton.me", "protonmail.com",
}

_SHEET_SYNC_LOCK = threading.Lock()
_SHEET_RUN_LOCK = threading.Lock()
_LAST_SHEET_SYNC_TS = 0.0
_SHEET_SYNC_TTL_SECONDS = 600  # 10 minutes


def _stable_id(prefix: str, key: str, length: int = 8) -> str:
    h = hashlib.sha1(key.strip().lower().encode("utf-8")).hexdigest()[:length]
    return f"{prefix}_{h}"


def _norm_company_key(name: str) -> str:
    s = (name or "").lower()
    s = re.sub(r"\([^)]*\)", " ", s)
    s = re.sub(r"\b(india|limited|ltd|pvt|private|inc|group|corp|technologies|solutions|services|global|foundation|the)\b", " ", s)
    s = re.sub(r"[^a-z0-9]+", "", s)
    return s


def _resolve_owner_id(owner_text: str) -> Optional[str]:
    low = (owner_text or "").strip().lower()
    if not low or "to confirm" in low:
        return None
    for k, uid in OWNER_NAME_TO_ID.items():
        if k in low:
            return uid
    return None


def _infer_donation_type(discussing: str, next_step: str = "") -> str:
    txt = f"{discussing} {next_step}".lower()
    has_laptop = any(w in txt for w in ("laptop", "desktop", "device", "hardware", "macbook", "renew desk"))
    has_csr = any(w in txt for w in ("csr", "fund", "grant", "sama saathi", "volunteering", "scholarship", "apprenticeship"))
    if has_laptop and has_csr:
        return "Both"
    if has_laptop:
        return "Laptops"
    return "CSR Funds"


def _parse_date_str(raw: str, default: str = "2026-12-15") -> str:
    s = (raw or "").strip()
    if not s:
        return default
    if re.match(r"^\d{4}-\d{2}-\d{2}$", s):
        return s
    for fmt in ("%d %b %Y", "%a %d %b %Y", "%d %b", "%d-%m-%Y"):
        try:
            dt = datetime.strptime(s, fmt)
            if dt.year == 1900:
                dt = dt.replace(year=2026)
            return dt.strftime("%Y-%m-%d")
        except Exception:
            pass
    return default


def _split_contacts(contacts_raw: str, designation_raw: str, email_phone_raw: str) -> List[Dict[str, str]]:
    emails = re.findall(r"[\w.+-]+@[\w-]+\.[\w.-]+", email_phone_raw or "")
    phones = re.findall(r"(?:\+91[\s-]?)?\d{5}[\s-]?\d{5}", email_phone_raw or "")

    # Split multiple people on ; or → or |
    parts = [p.strip() for p in re.split(r"[;→|]", contacts_raw or "") if p.strip()]
    if not parts and emails:
        parts = [emails[0].split("@")[0].replace(".", " ").title()]

    result: List[Dict[str, str]] = []
    for idx, raw_p in enumerate(parts[:6]):
        # Extract parenthetical role/note
        role_note = ""
        m = re.search(r"\(([^)]+)\)", raw_p)
        if m:
            role_note = m.group(1).strip()
        clean_name = re.sub(r"\([^)]*\)", "", raw_p).strip(" ,.-")
        if not clean_name or clean_name.lower() in ("first mail", "looped in", "forwarded"):
            continue
        name_tokens = clean_name.split()
        first_name = name_tokens[0]
        last_name = " ".join(name_tokens[1:]) if len(name_tokens) > 1 else ""

        # Match email to this person's first/last name if multiple emails exist
        matched_email = ""
        for em in emails:
            local = em.split("@")[0].lower()
            if first_name.lower() in local or (last_name and last_name.split()[0].lower() in local):
                matched_email = em.lower()
                break
        if not matched_email and idx == 0 and emails:
            matched_email = emails[0].lower()

        matched_phone = phones[0] if idx == 0 and phones else ""
        title = role_note or (designation_raw.strip() if idx == 0 else "")

        result.append({
            "first_name": first_name[:60],
            "last_name": last_name[:60],
            "title": title[:120],
            "email": matched_email,
            "phone": matched_phone,
        })
    return result


def _load_enrichment_rows() -> Dict[str, Dict[str, Any]]:
    """
    Loads the structured outreach enrichment CSV (Brendon / Aritro / Bhavik)
    keyed by normalized company name.
    """
    by_norm: Dict[str, Dict[str, Any]] = {}
    if not ENRICH_CSV_PATH.exists():
        return by_norm

    with open(ENRICH_CSV_PATH, "r", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        for row in reader:
            comp = (row.get("Company") or "").strip()
            if not comp or comp == "Company":
                continue
            nk = _norm_company_key(comp)
            existing = by_norm.get(nk)
            # Merge if a company appears under multiple owners (e.g. Tech Mahindra)
            if existing:
                if row.get("Email / phone") and not existing.get("Email / phone"):
                    existing["Email / phone"] = row["Email / phone"]
                if row.get("Designation") and not existing.get("Designation"):
                    existing["Designation"] = row["Designation"]
                if row.get("Contact name"):
                    existing["Contact name"] = f"{existing.get('Contact name', '')}; {row['Contact name']}".strip("; ")
            else:
                by_norm[nk] = dict(row)
    return by_norm


def _fetch_csv_rows(sheet_id: str, gid: str) -> List[List[str]]:
    url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=csv&gid={gid}"
    resp = requests.get(url, timeout=25)
    resp.raise_for_status()
    return list(csv.reader(io.StringIO(resp.text)))


def sync_from_google_sheet(sheet_id: str = DEFAULT_SHEET_ID, clear_samatracker: bool = False) -> Dict[str, Any]:
    """
    Fetches 'Existing partners', 'Prospects', and 'Meetings & calls' directly from
    the shared Google Sheet, enriches them with the structured contact/email/priority CSV,
    and upserts cleanly into Sama CRM without altering the sheet.
    """
    with _SHEET_RUN_LOCK:
        return _sync_from_google_sheet_impl(sheet_id=sheet_id, clear_samatracker=clear_samatracker)


def _sync_from_google_sheet_impl(sheet_id: str = DEFAULT_SHEET_ID, clear_samatracker: bool = False) -> Dict[str, Any]:
    existing_rows = _fetch_csv_rows(sheet_id, TAB_GIDS["existing"])
    prospect_rows = _fetch_csv_rows(sheet_id, TAB_GIDS["prospects"])
    meeting_rows = _fetch_csv_rows(sheet_id, TAB_GIDS["meetings"])
    enrich_map = _load_enrichment_rows()

    # Combine sheet rows (skipping 4 header/banner rows; data starts at index 4)
    combined_accounts: List[Tuple[str, List[str]]] = []
    for r in existing_rows[4:]:
        if len(r) >= 4 and r[1].strip():
            combined_accounts.append(("Existing partner", r))
    for r in prospect_rows[4:]:
        if len(r) >= 4 and r[1].strip():
            combined_accounts.append(("Prospect", r))

    matched_enrich_keys = set()
    companies_upserted = 0
    contacts_upserted = 0
    deals_upserted = 0
    tasks_upserted = 0
    meetings_upserted = 0

    with get_db() as conn:
        if clear_samatracker:
            conn.execute("DELETE FROM touchpoints WHERE deal_id IN (SELECT id FROM deals WHERE source != 'Google Sheet Sync' AND source != 'Manual')")
            conn.execute("DELETE FROM tasks WHERE related_id IN (SELECT id FROM deals WHERE source != 'Google Sheet Sync' AND source != 'Manual')")
            conn.execute("DELETE FROM deals WHERE source != 'Google Sheet Sync' AND source != 'Manual'")
            conn.execute("DELETE FROM contacts WHERE source NOT LIKE 'Google Sheet%' AND source != 'Email Inbox'")
            conn.execute("DELETE FROM companies WHERE id NOT IN (SELECT DISTINCT company_id FROM deals WHERE company_id IS NOT NULL) AND id NOT IN (SELECT DISTINCT company_id FROM contacts WHERE company_id IS NOT NULL)")
            conn.execute("DELETE FROM tracker_sync_log")

        company_name_to_id: Dict[str, str] = {}

        def _upsert_account(
            *,
            company_name: str,
            category: str,
            stage_label: str,
            owner_name: str,
            contacts_raw: str,
            location: str,
            discussing: str,
            current_status: str,
            next_step: str,
            upcoming_date: str,
            last_activity: str,
            timeline_text: str,
            enrich_row: Optional[Dict[str, Any]],
        ):
            nonlocal companies_upserted, contacts_upserted, deals_upserted, tasks_upserted

            owner_id = _resolve_owner_id(owner_name or (enrich_row.get("Owner") if enrich_row else ""))
            track = (enrich_row.get("Track") if enrich_row else "") or "Corporate CSR"
            priority = (enrich_row.get("Priority") if enrich_row else "") or ""
            email_phone = (enrich_row.get("Email / phone") if enrich_row else "") or ""
            designation = (enrich_row.get("Designation") if enrich_row else "") or ""
            channel = (enrich_row.get("Channel") if enrich_row else "") or "Outreach"
            merged_contacts_raw = contacts_raw or (enrich_row.get("Contact name") if enrich_row else "") or ""
            loc_final = location or (enrich_row.get("Location") if enrich_row else "") or ""

            # Determine industry & pipeline
            industry = "Corporate CSR Partner"
            pipeline_id = "corporate"
            if "ngo" in track.lower() or "ngo" in company_name.lower():
                industry = "NGO Partner"
                pipeline_id = "ngo"
            elif "university" in track.lower():
                industry = "University / Research Partner"
            elif "government" in track.lower():
                industry = "Government / Institutional"

            # Infer website domain from first non-free contact email
            parsed_contacts = _split_contacts(merged_contacts_raw, designation, email_phone)
            website = None
            for pc in parsed_contacts:
                if pc["email"] and "@" in pc["email"]:
                    dom = pc["email"].split("@", 1)[1].lower()
                    if dom not in FREE_DOMAINS:
                        website = f"https://{dom}"
                        break

            comp_id = _stable_id("comp", company_name)
            company_name_to_id[_norm_company_key(company_name)] = comp_id

            existing_co = conn.execute("SELECT id FROM companies WHERE id = ?", (comp_id,)).fetchone()
            if existing_co:
                conn.execute(
                    "UPDATE companies SET name = ?, website = COALESCE(?, website), industry = ?, location = ?, owner_id = ? WHERE id = ?",
                    (company_name, website, industry, loc_final, owner_id, comp_id),
                )
            else:
                conn.execute(
                    "INSERT INTO companies (id, name, website, industry, location, owner_id, tags) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (comp_id, company_name, website, industry, loc_final, owner_id, json.dumps([t for t in [track, priority] if t])),
                )
            companies_upserted += 1

            primary_contact_id = None
            for pc in parsed_contacts:
                ct_key = f"{comp_id}:{pc['first_name']}:{pc['last_name']}"
                ct_id = _stable_id("ct", ct_key)
                if not primary_contact_id:
                    primary_contact_id = ct_id
                ex_ct = conn.execute("SELECT id FROM contacts WHERE id = ?", (ct_id,)).fetchone()
                if ex_ct:
                    conn.execute(
                        """
                        UPDATE contacts SET first_name = ?, last_name = ?, email = COALESCE(NULLIF(?, ''), email),
                               phone = COALESCE(NULLIF(?, ''), phone), title = COALESCE(NULLIF(?, ''), title),
                               company_id = ?, owner_id = ?, source = ?
                        WHERE id = ?
                        """,
                        (pc["first_name"], pc["last_name"], pc["email"], pc["phone"], pc["title"], comp_id, owner_id, f"Google Sheet ({channel})", ct_id),
                    )
                else:
                    conn.execute(
                        """
                        INSERT INTO contacts (id, first_name, last_name, email, phone, title, company_id, source, owner_id, status)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (ct_id, pc["first_name"], pc["last_name"], pc["email"] or None, pc["phone"] or None, pc["title"] or None, comp_id, f"Google Sheet ({channel})", owner_id, stage_label or "Warm"),
                    )
                contacts_upserted += 1

            # Map stage
            st_low = (stage_label or "").strip().lower()
            if pipeline_id == "ngo":
                stage_id, prob = ("ngo_s2", 25)
                if st_low == "hot":
                    stage_id, prob = ("ngo_s3", 50)
                elif st_low == "existing partner":
                    stage_id, prob = ("ngo_s5", 100)
                elif st_low == "declined":
                    stage_id, prob = ("ngo_s7", 0)
            else:
                stage_id, prob = SHEET_STAGE_TO_CORP_ID.get(st_low, ("corp_s1", 35))

            donation_type = _infer_donation_type(discussing, next_step)
            closing_date = _parse_date_str(upcoming_date or last_activity, "2026-12-15")
            deal_id = _stable_id("dl", f"{pipeline_id}:{company_name}")
            deal_title = f"{company_name} — {discussing[:60]}" if discussing else f"{company_name} — {track}"
            tags = [t for t in [priority, track, stage_label] if t]

            ex_dl = conn.execute("SELECT id FROM deals WHERE id = ?", (deal_id,)).fetchone()
            if ex_dl:
                conn.execute(
                    """
                    UPDATE deals SET title = ?, contact_id = COALESCE(?, contact_id), company_id = ?,
                           pipeline_id = ?, stage_id = ?, probability = ?, closing_date = ?,
                           owner_id = ?, source = 'Google Sheet Sync', donation_type = ?, tags = ?
                    WHERE id = ?
                    """,
                    (deal_title, primary_contact_id, comp_id, pipeline_id, stage_id, prob, closing_date, owner_id, donation_type, json.dumps(tags), deal_id),
                )
            else:
                conn.execute(
                    """
                    INSERT INTO deals (id, title, contact_id, company_id, pipeline_id, stage_id, amount, probability, closing_date, owner_id, source, donation_type, tags)
                    VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'Google Sheet Sync', ?, ?)
                    """,
                    (deal_id, deal_title, primary_contact_id, comp_id, pipeline_id, stage_id, prob, closing_date, owner_id, donation_type, json.dumps(tags)),
                )
            deals_upserted += 1

            # Store Current Status + Full Conversation Timeline as a structured Touchpoint
            if current_status or timeline_text:
                tp_id = _stable_id("tp", f"sheet_tl:{deal_id}")
                note_body = f"Status: {current_status}\n\n{timeline_text}".strip()
                ex_tp = conn.execute("SELECT id FROM touchpoints WHERE id = ?", (tp_id,)).fetchone()
                if ex_tp:
                    conn.execute("UPDATE touchpoints SET note = ?, outcome = ?, user_id = ? WHERE id = ?", (note_body[:2500], stage_label or "Updated", owner_id, tp_id))
                else:
                    conn.execute(
                        "INSERT INTO touchpoints (id, contact_id, deal_id, channel, direction, outcome, note, user_id) VALUES (?, ?, ?, ?, 'outbound', ?, ?, ?)",
                        (tp_id, primary_contact_id, deal_id, channel or "Tracker", stage_label or "Updated", note_body[:2500], owner_id),
                    )

            # Create/update Next Step Task
            if next_step and stage_id != "corp_s7":
                task_id = _stable_id("tsk", f"sheet_ns:{deal_id}")
                prio = "High" if priority == "P0" or st_low == "hot" else ("Medium" if priority == "P1" else "Low")
                ex_tsk = conn.execute("SELECT id FROM tasks WHERE id = ?", (task_id,)).fetchone()
                if ex_tsk:
                    conn.execute("UPDATE tasks SET subject = ?, due_at = ?, priority = ?, owner_id = ? WHERE id = ?", (f"{company_name}: {next_step}"[:220], closing_date, prio, owner_id, task_id))
                else:
                    conn.execute(
                        "INSERT INTO tasks (id, subject, due_at, priority, status, owner_id, related_type, related_id) VALUES (?, ?, ?, ?, 'Pending', ?, 'deal', ?)",
                        (task_id, f"{company_name}: {next_step}"[:220], closing_date, prio, owner_id, deal_id),
                    )
                tasks_upserted += 1

        # 1. Process all 126 accounts from Google Sheet + match enrichment CSV
        for category, row in combined_accounts:
            padded = row + [""] * (15 - len(row))
            comp_name = padded[1].strip()
            nk = _norm_company_key(comp_name)
            enrich_row = enrich_map.get(nk)
            if enrich_row:
                matched_enrich_keys.add(nk)

            _upsert_account(
                company_name=comp_name,
                category=category,
                stage_label=padded[2].strip(),
                owner_name=padded[3].strip(),
                contacts_raw=padded[4].strip(),
                location=padded[5].strip(),
                discussing=padded[6].strip(),
                current_status=padded[9].strip(),
                next_step=padded[10].strip(),
                upcoming_date=padded[11].strip(),
                last_activity=padded[12].strip(),
                timeline_text=padded[14].strip(),
                enrich_row=enrich_row,
            )

        # 2. Process any remaining accounts present only in Dataset 2 CSV (e.g. Universities, Project Shiksha)
        for nk, erow in enrich_map.items():
            if nk in matched_enrich_keys:
                continue
            comp_name = erow["Company"].strip()
            ns = erow.get("Next step") or ""
            inferred_stage = "Declined" if any(w in ns.lower() for w in ("no longer being pursued", "declined", "closed")) else "Warm"
            _upsert_account(
                company_name=comp_name,
                category="Prospect",
                stage_label=inferred_stage,
                owner_name=erow.get("Owner") or "",
                contacts_raw=erow.get("Contact name") or "",
                location=erow.get("Location") or "",
                discussing=erow.get("Track") or "Corporate CSR",
                current_status=ns,
                next_step=ns,
                upcoming_date="",
                last_activity=erow.get("Last touch") or "",
                timeline_text=f"First outreach: {erow.get('First outreach') or 'N/A'}\nLast touch: {erow.get('Last touch') or 'N/A'}\nNext step: {ns}",
                enrich_row=erow,
            )

        # 3. Import all 'Meetings & calls' tab rows as Touchpoints
        for mrow in meeting_rows[1:]:
            if len(mrow) < 6 or not mrow[1].strip():
                continue
            m_date = _parse_date_str(mrow[0].strip(), "2026-11-15")
            m_comp = mrow[1].strip()
            m_status = mrow[2].strip() or "Held"
            m_sama = mrow[3].strip()
            m_their = mrow[4].strip()
            m_agenda = mrow[5].strip()
            comp_id = company_name_to_id.get(_norm_company_key(m_comp))
            deal_id = None
            if comp_id:
                dl = conn.execute("SELECT id FROM deals WHERE company_id = ? LIMIT 1", (comp_id,)).fetchone()
                if dl:
                    deal_id = dl["id"]
            if not deal_id:
                continue
            tp_id = _stable_id("tp", f"mtg:{m_date}:{m_comp}:{m_agenda[:40]}")
            owner_id = _resolve_owner_id(m_sama)
            note_txt = f"Meeting ({m_status}) — Sama: {m_sama} | Partner: {m_their}\n{m_agenda}".strip()
            ex_tp = conn.execute("SELECT id FROM touchpoints WHERE id = ?", (tp_id,)).fetchone()
            if not ex_tp:
                conn.execute(
                    "INSERT INTO touchpoints (id, deal_id, channel, direction, outcome, note, user_id, occurred_at) VALUES (?, ?, 'Meeting', 'outbound', ?, ?, ?, ?)",
                    (tp_id, deal_id, m_status, note_txt[:1000], owner_id, f"{m_date}T10:00:00Z"),
                )
            meetings_upserted += 1

    return {
        "status": "synced",
        "companies": companies_upserted,
        "contacts": contacts_upserted,
        "initiatives": deals_upserted,
        "tasks": tasks_upserted,
        "meetings": meetings_upserted,
    }


def maybe_auto_sync_sheet_in_background() -> None:
    global _LAST_SHEET_SYNC_TS
    now = time.time()
    with _SHEET_SYNC_LOCK:
        if now - _LAST_SHEET_SYNC_TS < _SHEET_SYNC_TTL_SECONDS:
            return
        _LAST_SHEET_SYNC_TS = now

    def _worker():
        try:
            sync_from_google_sheet(clear_samatracker=False)
        except Exception as e:
            logger.warning(f"Background Google Sheet sync failed: {e}")

    threading.Thread(target=_worker, daemon=True).start()
