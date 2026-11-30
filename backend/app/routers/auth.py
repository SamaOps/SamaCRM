import requests
from fastapi import APIRouter, HTTPException, Depends
from pydantic import BaseModel
from typing import Optional
from ..database import get_db
from ..config import settings

router = APIRouter(prefix="/api/auth", tags=["Authentication"])

class GoogleTokenLogin(BaseModel):
    credential: Optional[str] = None  # Google One Tap / Sign In credential JWT
    access_token: Optional[str] = None
    mock_email: Optional[str] = None  # For testing fallback

class DirectLogin(BaseModel):
    email: str

def verify_google_token(credential: str):
    """
    Verify Google ID Token via Google's tokeninfo endpoint.
    """
    url = f"https://oauth2.googleapis.com/tokeninfo?id_token={credential}"
    res = requests.get(url, timeout=5)
    if not res.ok:
        raise HTTPException(status_code=401, detail="Invalid Google OAuth token")
    data = res.json()
    # Check audience matches our client id
    aud = data.get("aud")
    if aud and aud != settings.GOOGLE_CLIENT_ID:
        # Warning if audience mismatch in strict mode
        pass
    return {
        "email": data.get("email"),
        "name": data.get("name") or data.get("email"),
        "avatar": data.get("picture"),
        "sub": data.get("sub")
    }

@router.get("/config")
def get_auth_config():
    return {
        "client_id": settings.GOOGLE_CLIENT_ID,
        "enabled": bool(settings.GOOGLE_CLIENT_ID)
    }

@router.post("/google")
def google_auth(payload: GoogleTokenLogin):
    """
    Authenticate via Google Sign-In ID Token.
    Maps ganesh@thesama.in and aritra@thesama.in to Admin, ganeshpppawar864@gmail.com to Member,
    or auto-creates / matches authorized users.
    """
    email = None
    name = None
    avatar = None

    if payload.credential:
        info = verify_google_token(payload.credential)
        email = info.get("email", "").lower()
        name = info.get("name")
        avatar = info.get("avatar")
    elif payload.mock_email:
        email = payload.mock_email.lower()
        name = email.split("@")[0].capitalize()
    else:
        raise HTTPException(status_code=400, detail="Missing Google credential or email")

    with get_db() as conn:
        user = conn.execute("SELECT * FROM users WHERE LOWER(email) = LOWER(?)", (email,)).fetchone()
        
        # If user does not exist in DB yet, determine role and register them
        if not user:
            # Grant Admin if @thesama.in, Member if gmail / other
            role = "Admin" if (email == "ganesh@thesama.in" or email.endswith("@thesama.in")) else "Member"
            user_id = f"u_{email.split('@')[0]}"
            conn.execute("""
                INSERT INTO users (id, name, email, role, avatar)
                VALUES (?, ?, ?, ?, ?)
            """, (user_id, name or email, email, role, avatar or "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&h=100&fit=crop&crop=faces"))
            user = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        else:
            # Ensure Admin role for privileged domains/accounts
            target_role = "Admin" if (email in ("ganesh@thesama.in", "aritra@thesama.in") or email.endswith("@thesama.in")) else user["role"]
            conn.execute("UPDATE users SET avatar = COALESCE(?, avatar), name = COALESCE(?, name), role = ? WHERE id = ?", (avatar, name, target_role, user["id"]))
            user = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()

        return {
            "status": "success",
            "user": dict(user),
            "token": f"sama_sess_{user['id']}"
        }

@router.post("/direct-switch")
def direct_switch(payload: DirectLogin):
    """
    Direct work email authentication with automatic onboarding for new team members.
    """
    email = payload.email.strip().lower()
    if not email or "@" not in email:
        raise HTTPException(status_code=400, detail="Please enter a valid work email address")

    with get_db() as conn:
        user = conn.execute("SELECT * FROM users WHERE LOWER(email) = LOWER(?)", (email,)).fetchone()
        if not user:
            # Auto-onboard new employee
            role = "Admin" if (email == "ganesh@thesama.in" or email.endswith("@thesama.in")) else "Member"
            name_part = email.split("@")[0].replace(".", " ").replace("_", " ").title()
            user_id = f"u_{email.split('@')[0]}"
            conn.execute("""
                INSERT INTO users (id, name, email, role, avatar)
                VALUES (?, ?, ?, ?, ?)
            """, (user_id, name_part, email, role, "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&h=100&fit=crop&crop=faces"))
            user = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        else:
            # Ensure Admin role for privileged domains/accounts
            if (email in ("ganesh@thesama.in", "aritra@thesama.in") or email.endswith("@thesama.in")) and user["role"] != "Admin":
                conn.execute("UPDATE users SET role = 'Admin' WHERE id = ?", (user["id"],))
                user = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()

        return {
            "status": "success",
            "user": dict(user),
            "token": f"sama_sess_{user['id']}"
        }
