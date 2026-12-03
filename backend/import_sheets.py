#!/usr/bin/env python3
"""
Import Sama's outreach sheets into the CRM from the command line.

Usage (from the backend/ folder; uses DATABASE_URL from backend/.env if set, else the local SQLite file):
  python3 import_sheets.py                                  # Google Sheet (must be link-shared) + bundled tracker CSV
  python3 import_sheets.py consolidated.xlsx tracker.xlsx   # downloaded .xlsx files (works when the sheet is private)
  python3 import_sheets.py consolidated_export.txt          # text export with "## Sheet name:" sections

Safe to re-run: records are matched by organisation, and anything the team edited in the CRM
after the last import is kept (the sheet only fills blanks and adds new timeline entries).
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from app.database import init_db  # noqa: E402
from app.config import settings  # noqa: E402
from app.services import sheet_import_service as si  # noqa: E402


def main(paths):
    init_db()
    consolidated, tracker = {}, []
    if not paths:
        from app.database import get_db
        from app.services import lookup_service as lk
        with get_db() as conn:
            sid = lk.get_setting(conn, "outreach_sheet_id", settings.OUTREACH_SHEET_ID)
            gids = lk.get_setting(conn, "sheet_tab_gids", {})
        consolidated = si.fetch_google_tabs(sid, gids)
    for p in paths:
        raw = Path(p).read_bytes()
        tabs = si.parse_xlsx(raw) if raw[:2] == b"PK" else si.parse_text_export(raw.decode("utf-8", errors="replace"))
        if any(t in tabs for t in ("Prospects", "Existing partners", "Meetings & calls")):
            consolidated.update(tabs)
        tracker += si.tracker_rows_from_tabs({k: v for k, v in tabs.items()
                                              if k not in ("Summary", "Existing partners", "Prospects", "Meetings & calls")})
    if not tracker:
        tracker = si.load_bundled_tracker_rows()
    result = si.run_import(consolidated, tracker, run_by=None, source_label="cli")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main(sys.argv[1:])
