from fastapi import APIRouter
from ..database import get_db
from ..models import UserCreate

router = APIRouter(prefix="/api/users", tags=["Users"])

@router.get("")
def list_users():
    with get_db() as conn:
        return conn.execute("SELECT * FROM users ORDER BY created_at ASC").fetchall()

@router.post("")
def create_user(payload: UserCreate):
    with get_db() as conn:
        count = conn.execute("SELECT COUNT(*) as c FROM users").fetchone()["c"]
        uid = f"u_{count + 1}"
        avatar = payload.avatar or "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&h=100&fit=crop&crop=faces"
        conn.execute("INSERT INTO users (id, name, email, role, avatar) VALUES (?, ?, ?, ?, ?)", (uid, payload.name, payload.email, payload.role, avatar))
        return {"id": uid, "status": "created"}
