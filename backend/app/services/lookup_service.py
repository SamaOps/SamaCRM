"""
Database-backed vocabulary and settings.

Everything the UI shows as a list (contribution types, temperatures, priorities, decline reasons,
organisation types, tracks, channels, master-view columns), the programmes and the app settings
live in the database and are edited by admins in Settings. Nothing here is hardcoded at runtime;
constants.py only provides first-run seed values (see migrations._m002_dynamic_and_lossless).
"""
import copy
import json
import re
import threading
import time
from typing import Any, Dict, List, Optional

# ---------------------------------------------------------------------------
# These lists change rarely (only when an admin edits Settings) but are read on
# almost every request, so they are kept in memory for a short time.
# Every write below / in Settings calls invalidate_cache(). Reads made inside an
# open write transaction bypass the cache so they always see their own changes.
# ---------------------------------------------------------------------------
_CACHE_TTL = 30
_cache: Dict[str, Any] = {}
_cache_lock = threading.Lock()


def invalidate_cache():
    with _cache_lock:
        _cache.clear()


def _in_write_tx(conn) -> bool:
    return bool(getattr(conn, "in_tx", False) or getattr(conn, "in_transaction", False))


def _cached(conn, name: str, loader):
    if _in_write_tx(conn):
        return loader()
    hit = _cache.get(name)
    if hit and time.time() - hit[0] < _CACHE_TTL:
        return copy.deepcopy(hit[1])
    value = loader()
    with _cache_lock:
        _cache[name] = (time.time(), value)
    return copy.deepcopy(value)


def _decode(v: Any) -> Any:
    if isinstance(v, (dict, list)) or v is None:
        return v
    if isinstance(v, (bytes, bytearray)):
        v = v.decode("utf-8")
    try:
        return json.loads(v)
    except Exception:
        return v


def _all_lookup_rows(conn) -> List[Dict[str, Any]]:
    def load():
        rows = conn.execute("SELECT * FROM lookups ORDER BY kind, sort_order, value").fetchall()
        out = []
        for r in rows:
            r = dict(r)
            r["meta"] = _decode(r.get("meta")) or {}
            r["is_active"] = bool(r.get("is_active"))
            out.append(r)
        return out
    return _cached(conn, "lookups", load)


def get_lookups(conn, kind: Optional[str] = None, include_inactive: bool = False) -> List[Dict[str, Any]]:
    return [r for r in _all_lookup_rows(conn)
            if (not kind or r["kind"] == kind) and (include_inactive or r["is_active"])]


def values(conn, kind: str) -> List[str]:
    return [r["value"] for r in get_lookups(conn, kind)]


def get_setting(conn, key: str, default: Any = None) -> Any:
    v = all_settings(conn).get(key)
    return default if v is None else v


def set_setting(conn, key: str, value: Any, user_id: Optional[str] = None):
    invalidate_cache()
    payload = json.dumps(value)
    if conn.execute("SELECT key FROM app_settings WHERE key = ?", (key,)).fetchone():
        conn.execute("UPDATE app_settings SET value = ?, updated_by = ? WHERE key = ?", (payload, user_id, key))
    else:
        conn.execute("INSERT INTO app_settings (key, value, updated_by) VALUES (?, ?, ?)", (key, payload, user_id))


def all_settings(conn) -> Dict[str, Any]:
    return _cached(conn, "settings", lambda: {
        r["key"]: _decode(r["value"]) for r in conn.execute("SELECT key, value FROM app_settings").fetchall()})


def programmes(conn, include_inactive: bool = False) -> List[Dict[str, Any]]:
    rows = _cached(conn, "products", lambda: [dict(r) for r in conn.execute("SELECT * FROM products ORDER BY name").fetchall()])
    if include_inactive:
        return rows
    return [r for r in rows if r.get("is_active") is None or bool(r.get("is_active"))]


def contribution_types(conn) -> List[Dict[str, Any]]:
    return get_lookups(conn, "contribution_type")


def fund_types(conn) -> List[str]:
    return [r["value"] for r in contribution_types(conn) if (r["meta"] or {}).get("is_fund")]


def unit_for(conn, ctype: str) -> str:
    for r in contribution_types(conn):
        if r["value"] == ctype:
            return (r["meta"] or {}).get("unit") or ""
    return ""


def meta_payload(conn) -> Dict[str, Any]:
    """Everything the UI needs for dropdowns, chips and colours, in one call."""
    lk = get_lookups(conn)
    by_kind: Dict[str, List[Dict[str, Any]]] = {}
    for r in lk:
        by_kind.setdefault(r["kind"], []).append(r)
    ctypes = by_kind.get("contribution_type", [])
    groups = sorted(by_kind.get("master_group", []), key=lambda r: (r["meta"] or {}).get("group", 99))
    return {
        "contribution_types": [r["value"] for r in ctypes],
        "units": {r["value"]: (r["meta"] or {}).get("unit", "") for r in ctypes},
        "fund_types": [r["value"] for r in ctypes if (r["meta"] or {}).get("is_fund")],
        "programmes": [p["name"] for p in programmes(conn)],
        "decline_reasons": [r["value"] for r in by_kind.get("decline_reason", [])],
        "park_reasons": [r["value"] for r in by_kind.get("park_reason", [])],
        "temperatures": [r["value"] for r in by_kind.get("temperature", [])],
        "priorities": [r["value"] for r in by_kind.get("priority", [])],
        "org_categories": [r["value"] for r in by_kind.get("org_category", [])],
        "tracks": [r["value"] for r in by_kind.get("track", [])],
        "channels": [r["value"] for r in by_kind.get("channel", [])],
        "master_groups": [{"group": (r["meta"] or {}).get("group"), "name": r["value"], "color": r["color"]} for r in groups],
        "colors": {f"{r['kind']}:{r['value']}": r["color"] for r in lk if r.get("color")},
        "short_labels": {r["value"]: (r["meta"] or {}).get("short") for r in ctypes if (r["meta"] or {}).get("short")},
        "settings": {k: v for k, v in all_settings(conn).items() if k in ("follow_up_days", "quiet_after_days", "default_pipeline_id")},
    }


# ---------------- text inference used by imports and AI ingest (keywords live in the DB) ----------------
def infer_contribution_types(conn, *texts: str) -> List[str]:
    t = " ".join(x for x in texts if x).lower()
    found = []
    for r in contribution_types(conn):
        kw = (r["meta"] or {}).get("keywords")
        pattern = kw or re.escape(r["value"].lower())
        try:
            if re.search(pattern, t):
                found.append(r["value"])
        except re.error:
            if r["value"].lower() in t:
                found.append(r["value"])
    # a generic "grant" mention next to CSR funds is the same money
    fund_names = set(fund_types(conn))
    if "CSR funds" in found and "Grant / fellowship" in found and len(fund_names) > 1:
        found.remove("Grant / fellowship")
    return found


def infer_programmes(conn, *texts: str) -> List[str]:
    t = " ".join(x for x in texts if x).lower()
    out = []
    for p in programmes(conn):
        words = [p["name"]] + [w.strip() for w in (p.get("keywords") or "").split(",") if w.strip()]
        if any(w.lower() in t for w in words):
            out.append(p["name"])
    return out


def org_category_for_sheet(conn, sheet_category: str, default: str = "Corporate") -> str:
    low = (sheet_category or "").strip().lower()
    for r in get_lookups(conn, "org_category"):
        if low and low in [v.lower() for v in (r["meta"] or {}).get("sheet_values", [])]:
            return r["value"]
    return default


def org_category_from_name(conn, company_name: str) -> Optional[str]:
    """'Project Shiksha (NGO)' -> 'NGO', using each organisation type's name hints."""
    hints = " ".join(re.findall(r"\(([^)]*)\)", company_name or "")).lower()
    if not hints:
        return None
    for r in get_lookups(conn, "org_category"):
        for h in (r["meta"] or {}).get("name_hints", []):
            if h and re.search(rf"\b{re.escape(h.lower())}\b", hints):
                return r["value"]
    return None


def pipeline_for_org_category(conn, category: str) -> Optional[str]:
    for r in get_lookups(conn, "org_category"):
        if r["value"] == category:
            return (r["meta"] or {}).get("pipeline_id")
    return None


def pipeline_for_track(conn, track: str) -> Optional[str]:
    low = (track or "").strip().lower()
    for r in get_lookups(conn, "track"):
        if r["value"].lower() == low:
            return (r["meta"] or {}).get("pipeline_id")
    return None


def task_priority_for(conn, priority: Optional[str], temperature: Optional[str] = None) -> str:
    for r in get_lookups(conn, "priority"):
        if r["value"] == priority:
            return (r["meta"] or {}).get("task_priority") or "Medium"
    return "High" if temperature == "Hot" else "Low"
