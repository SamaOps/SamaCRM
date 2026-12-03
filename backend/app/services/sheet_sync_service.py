"""
Superseded by sheet_import_service.py (structured import into the NGO partnership model).
Kept as a thin wrapper so any old script that imports `sync_from_google_sheet` still works.
"""
from typing import Any, Dict

from ..config import settings
from . import sheet_import_service


def sync_from_google_sheet(sheet_id: str = None, clear_samatracker: bool = False) -> Dict[str, Any]:
    from ..database import get_db
    from . import lookup_service as lk
    with get_db() as conn:
        sid = sheet_id or lk.get_setting(conn, "outreach_sheet_id", settings.OUTREACH_SHEET_ID)
        gids = lk.get_setting(conn, "sheet_tab_gids", {})
    tabs = sheet_import_service.fetch_google_tabs(sid, gids)
    return sheet_import_service.run_import(tabs, sheet_import_service.load_bundled_tracker_rows(), source_label="google")


def maybe_auto_sync_sheet_in_background() -> None:
    """Automatic background sync is intentionally disabled: the CRM is the source of truth."""
    return None
