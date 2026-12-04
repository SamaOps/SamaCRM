import re
from fastapi import APIRouter, Header, HTTPException
from typing import Optional
from ..database import get_db, resolve_scoped_actor
from ..models import UserCreate
from ..security import require_admin
from .audits import record_audit

router = APIRouter(prefix="/api/users", tags=["Users"])


@router.get("")
def list_users():
    with get_db() as conn:
        return conn.execute("SELECT id, name, email, role, avatar, aliases, is_active, created_at FROM users ORDER BY name ASC").fetchall()


@router.post("")
def create_user(payload: UserCreate, x_user_id: Optional[str] = Header(default=None)):
    """Admins can add team members (they then sign in with Google)."""
    actor = resolve_scoped_actor(x_user_id)
    require_admin(actor)
    email = payload.email.strip().lower()
    if "@" not in email:
        raise HTTPException(status_code=400, detail="Valid email required")
    role = payload.role if payload.role in ("Admin", "Member") else "Member"
    with get_db() as conn:
        if conn.execute("SELECT id FROM users WHERE LOWER(email) = ?", (email,)).fetchone():
            raise HTTPException(status_code=409, detail="User already exists")
        uid = "u_" + re.sub(r"[^a-z0-9_]", "_", email.split("@")[0])
        n = 2
        while conn.execute("SELECT id FROM users WHERE id = ?", (uid,)).fetchone():  # same name at another domain
            uid = "u_" + re.sub(r"[^a-z0-9_]", "_", email.split("@")[0]) + f"_{n}"
            n += 1
        conn.execute(
            "INSERT INTO users (id, name, email, role, avatar, aliases, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (uid, payload.name.strip(), email, role, payload.avatar, getattr(payload, "aliases", None), True),
        )
        record_audit(conn, entity="user", entity_id=uid, action="Team member added",
                     diff={"name": payload.name.strip(), "email": email, "role": role}, user_id=actor["id"])
        return {"id": uid, "status": "created"}
