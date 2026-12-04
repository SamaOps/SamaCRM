"""
Duplicate contacts: find them, merge them, or mark them as different people sharing an address.

A duplicate is two or more contacts with the same email (case and surrounding spaces ignored).
Merging keeps one contact and moves everything that points at the others onto it, so no history is lost:
partnership records, timeline entries (calls, meetings, notes), tasks, emails and documents. Blank fields on
the kept contact are filled from the others; notes are combined. Nothing else is deleted.

"Different people" is for a shared inbox (e.g. csr@company.com used by two people): the address stays on
one contact and the others keep it in their notes, so each person stays separate and the address is never
lost. After either action an email belongs to one contact, which the database then enforces
(uq_contacts_email, see migrations 006).
"""
import json
from typing import Any, Dict, List, Optional

# Columns that point at a contact. Tasks and legacy notes use (related_type, related_id) instead.
_REFERENCES = [("deals", "contact_id"), ("touchpoints", "contact_id"), ("emails", "contact_id"), ("documents", "contact_id")]
# Fields copied onto the kept contact when it has none
_FILL = ["last_name", "phone", "whatsapp", "linkedin", "title", "company_id", "location", "owner_id", "source", "status"]


def _norm(email: Optional[str]) -> str:
    return (email or "").strip().lower()


def _blank(v) -> bool:
    return v is None or (isinstance(v, str) and not v.strip())


def _as_list(v) -> List[Any]:
    if isinstance(v, list):
        return v
    try:
        x = json.loads(v) if v else []
        return x if isinstance(x, list) else []
    except Exception:
        return []


def _tables(conn) -> set:
    try:
        rows = conn.execute("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public'").fetchall()
    except Exception:
        rows = conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
    return {r["name"] for r in rows}


def link_counts(conn, contact_id: str) -> Dict[str, int]:
    tables = _tables(conn)
    out = {}
    for table, col in _REFERENCES:
        if table in tables:
            out[table] = conn.execute(f"SELECT COUNT(*) AS n FROM {table} WHERE {col} = ?", (contact_id,)).fetchone()["n"]
    out["tasks"] = conn.execute("SELECT COUNT(*) AS n FROM tasks WHERE related_type = 'contact' AND related_id = ?",
                                (contact_id,)).fetchone()["n"]
    return out


def duplicate_groups(conn) -> List[Dict[str, Any]]:
    """Contacts sharing an email, with what hangs off each one and a suggested contact to keep
    (the one with most linked history, then the oldest)."""
    rows = conn.execute("""
        SELECT c.*, co.name AS company_name, u.name AS owner_name
        FROM contacts c
        LEFT JOIN companies co ON co.id = c.company_id
        LEFT JOIN users u ON u.id = c.owner_id
        WHERE LOWER(TRIM(c.email)) IN (
            SELECT LOWER(TRIM(email)) FROM contacts WHERE COALESCE(TRIM(email), '') <> ''
            GROUP BY LOWER(TRIM(email)) HAVING COUNT(*) > 1)
        ORDER BY LOWER(TRIM(c.email)), c.created_at
    """).fetchall()
    groups: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        r = dict(r)
        counts = link_counts(conn, r["id"])
        g = groups.setdefault(_norm(r["email"]), {"email": _norm(r["email"]), "contacts": []})
        g["contacts"].append({
            "id": r["id"], "first_name": r.get("first_name"), "last_name": r.get("last_name"),
            "title": r.get("title"), "phone": r.get("phone"), "company_id": r.get("company_id"),
            "company_name": r.get("company_name"), "owner_name": r.get("owner_name"), "source": r.get("source"),
            "created_at": str(r.get("created_at") or ""), "links": counts, "total_links": sum(counts.values()),
        })
    out = []
    for g in groups.values():
        cs = g["contacts"]
        keep = sorted(cs, key=lambda c: (-c["total_links"], c["created_at"] or "", c["id"]))[0]
        names = {f"{c['first_name'] or ''} {c['last_name'] or ''}".strip().lower() for c in cs}
        g["suggested_keep_id"] = keep["id"]
        g["same_name"] = len(names) == 1   # different names usually mean a shared inbox, not one person
        out.append(g)
    return out


def merge_contacts(conn, keep_id: str, merge_ids: List[str]) -> Dict[str, Any]:
    """Move everything from merge_ids onto keep_id, fill blanks, then remove the merged contacts.
    All in the caller's transaction: it either completes fully or not at all."""
    merge_ids = [m for m in dict.fromkeys(merge_ids or []) if m and m != keep_id]
    if not merge_ids:
        raise ValueError("Choose at least one other contact to merge")
    keep = conn.execute("SELECT * FROM contacts WHERE id = ?", (keep_id,)).fetchone()
    if not keep:
        raise LookupError("The contact to keep was not found")
    others = []
    for mid in merge_ids:
        row = conn.execute("SELECT * FROM contacts WHERE id = ?", (mid,)).fetchone()
        if not row:
            raise LookupError(f"Contact {mid} was not found")
        others.append(dict(row))
    keep = dict(keep)

    # 1. Fill the kept contact's blank fields, combine notes / tags / counters
    updates: Dict[str, Any] = {}
    for f in _FILL:
        if f in keep and _blank(keep.get(f)):
            for o in others:
                if not _blank(o.get(f)):
                    updates[f] = o[f]
                    break
    if _blank(keep.get("email")):
        for o in others:
            if not _blank(o.get("email")):
                updates["email"] = o["email"]
                break
    notes = [n.strip() for n in [keep.get("notes")] + [o.get("notes") for o in others] if n and str(n).strip()]
    merged_notes = "\n".join(dict.fromkeys(notes))
    if merged_notes != (keep.get("notes") or ""):
        updates["notes"] = merged_notes
    if "tags" in keep:
        tags = list(dict.fromkeys(_as_list(keep.get("tags")) + [t for o in others for t in _as_list(o.get("tags"))]))
        if tags != _as_list(keep.get("tags")):
            updates["tags"] = json.dumps(tags)
    if "outreach_touches" in keep:
        total = sum(int(c.get("outreach_touches") or 0) for c in [keep] + others)
        if total != int(keep.get("outreach_touches") or 0):
            updates["outreach_touches"] = total
    if "last_contacted" in keep:
        last = max([str(c.get("last_contacted")) for c in [keep] + others if c.get("last_contacted")] or [""])
        if last and last != str(keep.get("last_contacted") or ""):
            updates["last_contacted"] = last

    # 2. Re-point everything that referred to the merged contacts
    moved: Dict[str, int] = {}
    tables = _tables(conn)
    for table, col in _REFERENCES:
        if table not in tables:
            continue
        n = 0
        for mid in merge_ids:
            n += conn.execute(f"SELECT COUNT(*) AS n FROM {table} WHERE {col} = ?", (mid,)).fetchone()["n"]
            conn.execute(f"UPDATE {table} SET {col} = ? WHERE {col} = ?", (keep_id, mid))
        moved[table] = n
    n = 0
    for mid in merge_ids:
        n += conn.execute("SELECT COUNT(*) AS n FROM tasks WHERE related_type = 'contact' AND related_id = ?", (mid,)).fetchone()["n"]
        conn.execute("UPDATE tasks SET related_id = ? WHERE related_type = 'contact' AND related_id = ?", (keep_id, mid))
        if "notes" in tables:
            conn.execute("UPDATE notes SET related_id = ? WHERE related_type = 'contact' AND related_id = ?", (keep_id, mid))
    moved["tasks"] = n

    # 3. Remove the merged contacts (nothing points at them any more), then save the kept contact.
    #    Deleting first frees the email for the kept contact under the one-contact-per-email rule.
    for mid in merge_ids:
        conn.execute("DELETE FROM contacts WHERE id = ?", (mid,))
    if updates:
        conn.execute(f"UPDATE contacts SET {', '.join(k + ' = ?' for k in updates)} WHERE id = ?",
                     tuple(updates.values()) + (keep_id,))
    return {"kept": keep_id, "merged": merge_ids, "moved": moved, "filled": sorted(k for k in updates if k != "notes"),
            "names": [f"{o.get('first_name') or ''} {o.get('last_name') or ''}".strip() for o in others]}


def keep_separate(conn, email_owner_id: str, other_ids: List[str]) -> Dict[str, Any]:
    """Different people sharing one address: it stays on email_owner_id; the others keep it in their notes."""
    owner = conn.execute("SELECT id, email, first_name, last_name FROM contacts WHERE id = ?", (email_owner_id,)).fetchone()
    if not owner or _blank(owner["email"]):
        raise LookupError("Choose the contact who keeps the email address")
    owner_name = f"{owner['first_name'] or ''} {owner['last_name'] or ''}".strip()
    changed = []
    for oid in dict.fromkeys(other_ids or []):
        if oid == email_owner_id:
            continue
        o = conn.execute("SELECT id, email, notes FROM contacts WHERE id = ?", (oid,)).fetchone()
        if not o:
            raise LookupError(f"Contact {oid} was not found")
        if _norm(o["email"]) != _norm(owner["email"]):
            continue
        line = f"Shared email address: {owner['email']} (also used by {owner_name})"
        notes = "\n".join(x for x in [(o["notes"] or "").strip(), line] if x)
        conn.execute("UPDATE contacts SET email = NULL, notes = ? WHERE id = ?", (notes, oid))
        changed.append(oid)
    return {"email": owner["email"], "kept_on": email_owner_id, "moved_to_notes": changed}
