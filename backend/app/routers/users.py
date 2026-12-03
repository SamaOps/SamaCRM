import re
from fastapi import APIRouter, Header, HTTPException
from typing import Optional
from ..database import get_db, resolve_scoped_actor
from ..models import UserCreate
from ..security import require_admin

router = APIRouter(prefix="/api/users", tags=["Users"])


@router.get("")
def list_users():
    with get_db() as conn:
        return conn.execute("SELECT id, name, email, role, avatar, aliases, is_active, created_at FROM users ORDER BY name ASC").fetchall()


@router.post("")
def create_user(payload: UserCreate, x_user_id: Optional[str] = Header(default=None)):
    """Admins can add team members (they then sign in with Google)."""
    require_admin(resolve_scoped_actor(x_user_id))
    email = payload.email.strip().lower()
    if "@" not in email:
        raise HTTPException(status_code=400, detail="Valid email required")
    role = payload.role if payload.role in ("Admin", "Member") else "Member"
    with get_db() as conn:
        if conn.execute("SELECT id FROM users WHERE LOWER(email) = ?", (email,)).fetchone():
            raise HTTPException(status_code=409, detail="User already exists")
        uid = "u_" + re.sub(r"[^a-z0-9_]", "_", email.split("@")[0])
        conn.execute(
            "INSERT INTO users (id, name, email, role, avatar, aliases, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (uid, payload.name.strip(), email, role, payload.avatar, getattr(payload, "aliases", None), True),
        )
        return {"id": uid, "status": "created"}
