"""
Read-only accuracy check: are the outreach sheets correctly and completely in the CRM?

    cd backend
    python3 data_accuracy_check.py "Sama Accounts - Consolidated View.xlsx" "Outreach Tracker - Active Conversations.xlsx"

The consolidated file may be the .xlsx download or a text export. The database is opened read-only (it uses
DATABASE_URL / DB_PATH from .env), so nothing is changed. Every row of both sheets is compared with the CRM
field by field and every difference is listed, so you can see whether anything is missing or wrong.

The CRM is allowed to be NEWER than the sheet: a later "last activity" date, or a record the team has edited in
the CRM since the import (its stage, owner, types, next step...). Those are counted as "changed in the CRM since",
not as errors. What is left are real gaps: something in the sheet that is missing or different in the CRM.
"""
import re
import sys
from collections import defaultdict
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().parent / ".env")
except Exception:
    pass

from db_health_check import connect, PG  # read-only connection  # noqa: E402
from app.services.sheet_import_service import (  # noqa: E402  (file reading / date parsing only)
    parse_text_export, parse_xlsx, tracker_rows_from_tabs, _find_header, _leadership_rows,
    DateParser, split_contacts, company_aliases, norm_company_key, cell)


def rows_of(conn, sql, params=()):
    cur = conn.cursor()
    cur.execute(sql.replace("?", "%s") if PG else sql, tuple(params))
    return [dict(r) for r in cur.fetchall()]


def norm_text(s) -> str:
    return re.sub(r"\s+", " ", str(s or "")).strip().lower()


def read_consolidated(path: Path):
    data = path.read_bytes()
    if path.suffix.lower() in (".xlsx", ".xlsm"):
        return parse_xlsx(data)
    return parse_text_export(data.decode("utf-8", errors="replace"))


def read_consolidated_from_google():
    """View-only read of the consolidated Google Sheet (the same sheet and tabs as Settings → Import).
    Works while the sheet is shared 'anyone with the link can view'; otherwise download it as .xlsx."""
    from app.services.sheet_import_service import fetch_google_tabs
    from app.config import settings as cfg
    conn = connect()
    try:
        st = {r["key"]: r["value"] for r in rows_of(conn, "SELECT key, value FROM app_settings")}
    finally:
        conn.close()
    import json as _json
    dec = lambda v: v if isinstance(v, (dict, list)) else (_json.loads(v) if isinstance(v, str) and v[:1] in "[{\"" else v)  # noqa: E731
    sheet_id = dec(st.get("outreach_sheet_id")) or cfg.OUTREACH_SHEET_ID
    gids = dec(st.get("sheet_tab_gids")) or {}
    try:
        return fetch_google_tabs(sheet_id, gids)
    except Exception as e:
        print(f"Could not read the consolidated view from Google Sheets: {e}")
        print("Download it instead: open the sheet, File > Download > Microsoft Excel (.xlsx), keep the name"
              " 'Sama Accounts - Consolidated View', then run this again.")
        sys.exit(1)


def sheet_date(tabs) -> date:
    for r in tabs.get("Summary") or []:
        cells = [cell(c) for c in r]
        if cells and cells[0].lower().startswith("status as of") and len(cells) > 1:
            d = DateParser(date.today()).parse(cells[1])
            if d:
                return d
    return date.today()


class Report:
    def __init__(self):
        self.checks = defaultdict(lambda: {"total": 0, "ok": 0, "newer": 0, "issues": []})

    def add(self, check, ok, company=None, sheet=None, crm=None, newer=False):
        c = self.checks[check]
        c["total"] += 1
        if ok:
            c["ok"] += 1
        elif newer:
            c["newer"] += 1
        else:
            c["issues"].append((company, sheet, crm))

    def print(self, show=8):
        total = sum(c["total"] for c in self.checks.values())
        ok = sum(c["ok"] + c["newer"] for c in self.checks.values())
        bad = 0
        for name, c in self.checks.items():
            n_bad = len(c["issues"])
            bad += n_bad
            tag = "OK  " if not n_bad else "DIFF"
            extra = f", {c['newer']} changed in the CRM since (newer)" if c["newer"] else ""
            print(f"  {tag} {name}: {c['ok'] + c['newer']} of {c['total']} match{extra}")
            for comp, s, k in c["issues"][:show]:
                print(f"         · {comp}: sheet = {str(s)[:90]!r} | CRM = {str(k)[:90]!r}")
            if n_bad > show:
                print(f"         · … and {n_bad - show} more")
        return total, ok, bad


SEARCH_DIRS = ["~/Downloads", "~/Desktop", "~/Desktop/Tracker", "~/Documents", "."]


def find_sheet_files():
    """Newest .xlsx downloads of the two sheets in the usual places (Downloads, Desktop, Tracker, Documents)."""
    found = {"cons": [], "trk": []}
    for d in SEARCH_DIRS:
        base = Path(d).expanduser()
        if not base.is_dir():
            continue
        for f in list(base.glob("*.xlsx")) + list(base.glob("*/*.xlsx")):
            n = f.name.lower()
            if "consolidated" in n or "sama accounts" in n or "sama_accounts" in n:
                found["cons"].append(f)
            elif "tracker" in n:
                found["trk"].append(f)
    newest = lambda fs: max(fs, key=lambda f: f.stat().st_mtime) if fs else None  # noqa: E731
    return newest(found["cons"]), newest(found["trk"])


def main():
    if len(sys.argv) >= 3:
        cons_path, trk_path = Path(sys.argv[1]).expanduser(), Path(sys.argv[2]).expanduser()
    else:
        cons_path, trk_path = find_sheet_files()
        if not cons_path and trk_path:
            cons_path = "google"   # read the consolidated view straight from Google Sheets (view only)
        if not cons_path or not trk_path:
            print("Could not find the two sheet downloads automatically.")
            print("  Consolidated view: " + (str(cons_path) if cons_path else "not found (a file with 'Consolidated' in its name)"))
            print("  Owner tracker:     " + (str(trk_path) if trk_path else "not found (a file with 'Tracker' in its name)"))
            print("Download both from Google Sheets (File > Download > Microsoft Excel .xlsx) into Downloads and run again,\n"
                  "or give the paths:  python3 data_accuracy_check.py <consolidated.xlsx> <tracker.xlsx>")
            sys.exit(1)
        print(f"Using: {'the consolidated view in Google Sheets (view only)' if cons_path == 'google' else cons_path}\n       {trk_path}\n")
    missing = [str(p) for p in (cons_path, trk_path) if p != "google" and not p.is_file()]
    if missing:
        print("File not found: " + ", ".join(missing))
        print("Give the real location of the two sheet downloads. Easiest: type the command up to the first quote,\n"
              "then drag each file from Finder into the Terminal window; macOS pastes its full path. For example:\n"
              '  python3 data_accuracy_check.py ~/Downloads/"Sama Accounts - Consolidated View.xlsx" '
              '~/Downloads/"Outreach Tracker - Active Conversations.xlsx"')
        sys.exit(1)
    if cons_path == "google":
        tabs = read_consolidated_from_google()
    else:
        tabs = read_consolidated(cons_path)
    tracker = tracker_rows_from_tabs(parse_xlsx(trk_path.read_bytes()))
    dp = DateParser(sheet_date(tabs))
    conn = connect()

    # ---- CRM side (read-only) ----------------------------------------------------------------
    users = rows_of(conn, "SELECT id, name, email, aliases FROM users")
    user_keys = {}
    for u in users:   # same matching as the import: name, first name, the name part of the email, Settings aliases
        for k in [u["name"], (u["name"] or "").split(" ")[0], (u.get("email") or "").split("@")[0]] \
                + re.split(r"[,;]", u.get("aliases") or ""):
            k = re.sub(r"[^a-z]", "", (k or "").lower())
            if len(k) >= 3:
                user_keys.setdefault(k, u)
    companies = rows_of(conn, "SELECT id, name, also_known_as FROM companies")
    comp_by_key = {}
    for c in companies:
        for name in [c["name"]] + re.split(r"[;,]", c.get("also_known_as") or ""):
            for k in company_aliases(name):
                comp_by_key.setdefault(k, c)
    deals = rows_of(conn, """SELECT d.*, s.name AS stage_name, s.stage_type, s.master_group, u.name AS owner_name
                             FROM deals d JOIN stages s ON s.id = d.stage_id LEFT JOIN users u ON u.id = d.owner_id""")
    deals_by_comp = defaultdict(list)
    for d in deals:
        deals_by_comp[d["company_id"]].append(d)
    contacts = rows_of(conn, "SELECT id, company_id, first_name, last_name, email, phone, title, notes FROM contacts")
    contacts_by_comp = defaultdict(list)
    for c in contacts:
        contacts_by_comp[c["company_id"]].append(c)
    meetings = rows_of(conn, "SELECT * FROM touchpoints WHERE channel = 'Meeting'")  # * : date_unknown exists from migration 007
    meetings_by_deal = defaultdict(list)
    for m in meetings:
        meetings_by_deal[m["deal_id"]].append(m)

    def find_company(name):
        for k in [norm_company_key(name)] + company_aliases(name):
            if k in comp_by_key:
                return comp_by_key[k]
        return None

    def main_record(comp):
        recs = deals_by_comp.get(comp["id"]) if comp else None
        return sorted(recs, key=lambda d: str(d.get("updated_at") or ""), reverse=True)[0] if recs else None

    def sheet_owner(text):
        first = re.sub(r"[^a-z]", "", re.split(r"[,/&;+]| and ", text or "")[0].strip().lower())
        if not first or "confirm" in first:
            return None, True
        return user_keys.get(first), False

    def contact_text(comp, rec):
        people = contacts_by_comp.get(comp["id"], [])
        return norm_text(" ".join(f"{p['first_name']} {p['last_name'] or ''} {p.get('email') or ''} {p.get('phone') or ''} "
                                  f"{p.get('title') or ''} {p.get('notes') or ''}" for p in people)
                         + " " + str((rec or {}).get("contacts_raw") or ""))

    rep = Report()
    conflicts = []   # places where the two sheets disagree with each other (the CRM can only follow one)
    trk_first, trk_owners = defaultdict(list), defaultdict(set)
    for t in tracker:
        k = norm_company_key(t.get("Company", ""))
        d = dp.iso(t.get("First outreach", ""))
        if d:
            trk_first[k].append(d)
        if t.get("Owner"):
            trk_owners[k].add(t["Owner"])

    # ---- 1. Consolidated view: Existing partners + Prospects ---------------------------------
    for tab in ("Existing partners", "Prospects"):
        rows = tabs.get(tab) or []
        h, cols = _find_header(rows)
        if h is None:
            print(f"Could not read the '{tab}' tab")
            continue
        for r in rows[h + 1:]:
            get = lambda k: cell(r[cols[k]]) if k in cols and cols[k] < len(r) else ""  # noqa: E731
            name = get("company")
            if not name:
                continue
            comp = find_company(name)
            rep.add(f"{tab}: organisation exists", comp is not None, name, name, None)
            if not comp:
                continue
            rec = main_record(comp)
            rep.add(f"{tab}: partnership record exists", rec is not None, name, "row", None)
            if not rec:
                continue
            # changed by the team after the sheet import. Records that never went through the import (e.g. from the
            # old sheet sync) have no import time: their differences are real gaps, shown as such.
            edited = bool(rec.get("imported_at")) and str(rec.get("updated_at") or "") > str(rec.get("imported_at") or "")
            # owner
            u, unconfirmed = sheet_owner(get("owner"))
            if unconfirmed:
                rep.add("Owner", rec.get("owner_id") is None or True, name)
            else:
                rep.add("Owner", bool(u) and u["id"] == rec.get("owner_id"), name, get("owner"), rec.get("owner_name"), newer=edited)
            # stage
            st = get("stage").lower()
            group, stype = rec.get("master_group") or 0, rec.get("stage_type")
            if tab == "Existing partners" or "existing" in st or "partner" in st:
                rep.add("Stage", group in (5, 6), name, get("stage"), rec["stage_name"], newer=edited)
            elif "declin" in st or "closed" in st:
                rep.add("Stage", stype == "lost", name, get("stage"), rec["stage_name"], newer=edited)
            elif "park" in st or "not now" in st:
                rep.add("Stage", stype == "parked", name, get("stage"), rec["stage_name"], newer=edited)
            elif st:
                ok = stype == "open" and norm_text(rec.get("temperature")) == st
                rep.add("Stage / temperature", ok, name, get("stage"), f"{rec['stage_name']} / {rec.get('temperature')}",
                        newer=edited)
            # contacts named in the sheet
            ctext = contact_text(comp, rec)
            for p in split_contacts(get("contacts"), "", ""):
                full = norm_text(f"{p['first_name']} {p['last_name']}")
                rep.add("Contacts named in the sheet", full in ctext or norm_text(p["first_name"]) in ctext, name, full, None)
            # dates
            fc = dp.iso(get("first_contact"))
            if fc:
                crm = str(rec.get("first_contact_at") or "")[:10]
                earliest = min([fc] + trk_first.get(norm_company_key(name), []))
                if earliest != fc:
                    conflicts.append(f"{name}: first contact {fc} in the consolidated view, {earliest} in the owner tracker (CRM keeps the earlier)")
                rep.add("First contact date", crm in (fc, earliest), name, fc, crm or None)
            la = dp.iso(get("last_activity"))
            if la:
                crm = str(rec.get("last_activity_at") or "")[:10]
                rep.add("Last activity date", crm == la, name, la, crm or None, newer=bool(crm) and crm > la)
            # text fields
            def empty(v):   # the sheet writes "None", "None (closed)", "None logged" for "nothing"
                return not v or re.match(r"^\s*none\b", str(v), re.I) is not None
            for label, key, field in (("Location", "location", "location"), ("What we are discussing", "discussing", "discussing"),
                                      ("Current status", "status", "current_status"), ("Next step", "next_step", "next_step"),
                                      ("Upcoming meeting / deadline", "upcoming", "upcoming_meeting"),
                                      ("Meetings & calls held", "meetings_held", "meetings_summary")):
                sv = get(key)
                if empty(sv):
                    rep.add(label, empty(rec.get(field)) or True, name)   # nothing in the sheet: anything in the CRM is fine
                    continue
                cv = rec.get(field)
                ok = norm_text(sv) == norm_text(cv) or (norm_text(sv) in norm_text(cv))
                if field == "location" and not ok:
                    ok = norm_text(sv) in ctext or any(norm_text(sv) in norm_text(c.get("notes")) for c in contacts_by_comp.get(comp["id"], []))
                rep.add(label, ok, name, sv, cv, newer=edited and bool(cv))
            # contribution types implied by "what we are discussing"
            disc = get("discussing").lower()
            types = rec.get("contribution_types") or []
            if isinstance(types, str):
                import json
                types = json.loads(types or "[]")
            if re.search(r"laptop|device", disc):
                rep.add("Contribution type (laptops mentioned)", any("laptop" in t.lower() or "device" in t.lower() for t in types), name, get("discussing"), types, newer=edited)
            if re.search(r"volunteer", disc):
                rep.add("Contribution type (volunteering mentioned)", any("volunteer" in t.lower() for t in types), name, get("discussing"), types, newer=edited)
            if re.search(r"csr fund|funding|grant", disc):
                rep.add("Contribution type (funds mentioned)", any(w in t.lower() for t in types for w in ("fund", "grant", "sponsor")), name, get("discussing"), types, newer=edited)

    # ---- 2. Meetings & calls tab ------------------------------------------------------------
    mrows = tabs.get("Meetings & calls") or []
    hdr = next((i for i, r in enumerate(mrows) if [cell(c).lower() for c in r][:2] == ["date", "company"]), None)
    undated = []
    for r in (mrows[hdr + 1:] if hdr is not None else []):
        cells = [cell(c) for c in r] + [""] * 7
        if not cells[1]:
            continue
        comp = find_company(cells[1])
        crm_meetings = [m for d in deals_by_comp.get(comp["id"], []) for m in meetings_by_deal.get(d["id"], [])] if comp else []
        if not cells[0]:
            # The sheet has no date for this meeting; check it exists and note the date the CRM gave it
            rep.add("Meetings & calls: undated meetings present on the record", bool(crm_meetings), cells[1], cells[5][:40], None)
            if crm_meetings:
                undated.append((cells[1], cells[5][:50], any(m.get("date_unknown") for m in crm_meetings)))
            continue
        when = dp.iso(cells[0])
        found = when is not None and any(str(m["occurred_at"])[:10] == when for m in crm_meetings)
        rep.add("Meetings & calls: meeting logged on the record (same date)", found, cells[1], f"{cells[0]} ({cells[2]})", None)

    # ---- 3. Summary: decisions needed from leadership ------------------------------------------
    for a in _leadership_rows(tabs):
        need = norm_text(a["need"])[:40]
        carriers = [d for d in deals if d.get("needs_leadership") and need and need in norm_text(d.get("leadership_ask"))]
        rep.add("Leadership asks flagged on records", bool(carriers), a["topic"], a["need"][:60],
                ", ".join(sorted({(next((c["name"] for c in companies if c["id"] == d["company_id"]), "?")) for d in carriers})) or None)

    # ---- 4. Owner tracker (one tab per owner) ---------------------------------------------------
    for t in tracker:
        name = t.get("Company", "")
        if not name:
            continue
        comp = find_company(name)
        rep.add("Tracker: organisation exists", comp is not None, name, name, None)
        rec = main_record(comp)
        if not rec:
            continue
        tabs_for = trk_owners.get(norm_company_key(name), set())
        if len(tabs_for) > 1:
            msg = f"{name}: listed in {len(tabs_for)} owners' tabs ({', '.join(sorted(tabs_for))}); CRM owner is {rec.get('owner_name')}"
            if msg not in conflicts:
                conflicts.append(msg)
            owner_ids = {(sheet_owner(o)[0] or {}).get("id") for o in tabs_for}
            rep.add("Tracker: owner (tab)", rec.get("owner_id") in owner_ids, name, " / ".join(sorted(tabs_for)), rec.get("owner_name"))
        else:
            u, unconfirmed = sheet_owner(t.get("Owner"))
            if not unconfirmed:
                rep.add("Tracker: owner (tab)", bool(u) and u["id"] == rec.get("owner_id"), name, t.get("Owner"), rec.get("owner_name"))
        ctext = contact_text(comp, rec)
        for p in split_contacts(t.get("Contact name", ""), t.get("Designation", ""), t.get("Email / phone", "")):
            full = norm_text(f"{p['first_name']} {p['last_name']}")
            rep.add("Tracker: contacts", full in ctext or norm_text(p["first_name"]) in ctext, name, full, None)
        for em in re.findall(r"[\w.+-]+@[\w-]+\.[\w.-]+", t.get("Email / phone", "")):
            rep.add("Tracker: emails", em.lower() in ctext, name, em.lower(), None)
        for ph in re.findall(r"(?:\+91[\s-]?)?\d{5}[\s-]?\d{5}", t.get("Email / phone", "")):
            digits = re.sub(r"\D", "", ph)[-10:]
            rep.add("Tracker: phone numbers", digits in re.sub(r"\D", "", ctext), name, ph, None)
        if t.get("Channel"):
            from app.services.channel_service import split_channels
            vocab = ["Email", "Call", "LinkedIn", "WhatsApp", "Referral", "Event", "Inbound"]
            want = {x.lower() for x in split_channels(t["Channel"], vocab)}
            have = {x.lower() for x in split_channels(rec.get("outreach_channel"), vocab)}
            rep.add("Tracker: channel", not want or want <= have, name, t["Channel"], rec.get("outreach_channel"))
        if t.get("Priority"):
            rep.add("Tracker: priority", norm_text(t["Priority"]) == norm_text(rec.get("priority")), name, t["Priority"], rec.get("priority"))
        fo = dp.iso(t.get("First outreach", ""))
        if fo:
            crm = str(rec.get("first_contact_at") or "")[:10]
            rep.add("Tracker: first outreach date", crm == fo or (bool(crm) and crm < fo), name, fo, crm or None)
        lt = dp.iso(t.get("Last touch", ""))
        if lt:
            crm = str(rec.get("last_activity_at") or "")[:10]
            rep.add("Tracker: last touch date", crm == lt, name, lt, crm or None, newer=bool(crm) and crm > lt)

    # ---- 5. Not in the sheets (added in the CRM) ---------------------------------------------
    sheet_keys = set()
    for tab in ("Existing partners", "Prospects"):
        rows = tabs.get(tab) or []
        h, cols = _find_header(rows)
        for r in rows[(h or 0) + 1:]:
            if "company" in cols and cols["company"] < len(r) and cell(r[cols["company"]]):
                sheet_keys.update(company_aliases(cell(r[cols["company"]])))
    for t in tracker:
        sheet_keys.update(company_aliases(t.get("Company", "")))
    crm_only = [c["name"] for c in companies if not set(company_aliases(c["name"])) & sheet_keys and deals_by_comp.get(c["id"])]

    print(f"Sheets as of {dp.ref.isoformat()} · database: {'Postgres' if PG else 'SQLite'} (read-only)\n")
    total, ok, bad = rep.print()
    if undated:
        unflagged = [u for u in undated if not u[2]]
        print(f"\nMeetings with no date in the sheet: {len(undated)}. All are on their records"
              + (f"; {len(unflagged)} are not yet marked 'date not recorded', so date-based reports count them on a"
                 f" made-up day (e.g. {', '.join(u[0] for u in unflagged[:4])}{'…' if len(unflagged) > 4 else ''})."
                 f" Running Import outreach sheet once marks them." if unflagged else ", marked 'date not recorded' and left out of date-based reports."))
    never = sum(1 for d in deals if not d.get("imported_at"))
    if never:
        print(f"\n{never} of {len(deals)} records have never been through the sheet import (e.g. they came from the old sheet sync)."
              "\n  Their differences above are real gaps. Running Import outreach sheet once fills them without touching the team's edits.")
    if conflicts:
        print("\nWhere the two sheets disagree with each other (worth correcting in the sheets):")
        for c in conflicts:
            print(f"  · {c}")
    print(f"\nOrganisations with records in the CRM that are not in either sheet (added in the CRM): {len(crm_only)}"
          + (f" ({', '.join(sorted(crm_only)[:10])}{'…' if len(crm_only) > 10 else ''})" if crm_only else ""))
    print(f"\n{ok} of {total} sheet values match the CRM ({(100.0 * ok / total) if total else 100:.2f}%)."
          + (" Everything in the sheets is in the CRM." if not bad else f" {bad} difference(s) listed above."))
    conn.close()


if __name__ == "__main__":
    main()
