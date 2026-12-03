from fastapi import APIRouter, Header
from typing import Any, Dict, Optional
import json
import uuid
from ..database import get_db, resolve_scoped_actor

router = APIRouter(prefix="/api/audits", tags=["Audit Log"])


def record_audit(
    conn,
    *,
    entity: str,
    entity_id: str,
    action: str,
    diff: Optional[Dict[str, Any]] = None,
    user_id: Optional[str] = None,
) -> None:
    """Writes a structured audit entry to audit_log inside the active DB transaction."""
    try:
        aid = f"aud_{uuid.uuid4().hex[:10]}"
        diff_str = json.dumps(diff or {}, default=str)
        conn.execute(
            "INSERT INTO audit_log (id, entity, entity_id, action, diff, user_id) VALUES (?, ?, ?, ?, ?, ?)",
            (aid, entity, entity_id, action, diff_str, user_id),
        )
    except Exception:
        pass


@router.get("")
def list_audits(
    entity: Optional[str] = None,
    entity_id: Optional[str] = None,
    user_id: Optional[str] = None,
    limit: int = 100,
    x_user_id: Optional[str] = Header(default=None, alias="X-User-Id"),
):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        query = """
            SELECT a.*, u.name AS user_name, u.email AS user_email
            FROM audit_log a
            LEFT JOIN users u ON a.user_id = u.id
            WHERE 1=1
        """
        params = []
        if actor and actor["is_member"]:
            query += " AND (a.user_id = ? OR a.user_id IS NULL)"
            params.append(actor["id"])
        elif user_id:
            query += " AND a.user_id = ?"
            params.append(user_id)

        if entity:
            query += " AND a.entity = ?"
            params.append(entity)
        if entity_id:
            query += " AND a.entity_id = ?"
            params.append(entity_id)

        query += " ORDER BY a.at DESC LIMIT ?"
        params.append(min(max(limit, 1), 300))

        rows = conn.execute(query, params).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            raw_diff = d.get("diff")
            if isinstance(raw_diff, str):
                try:
                    d["diff"] = json.loads(raw_diff)
                except Exception:
                    d["diff"] = {"note": raw_diff}
            out.append(d)
        return out
