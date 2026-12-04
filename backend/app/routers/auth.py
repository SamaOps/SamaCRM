import re
import requests
from fastapi import APIRouter, HTTPException, Header
from pydantic import BaseModel
from typing import Optional
from ..database import get_db, resolve_scoped_actor
from ..config import settings
from ..security import issue_session_token

router = APIRouter(prefix="/api/auth", tags=["Authentication"])


class GoogleTokenLogin(BaseModel):
    credential: Optional[str] = None  # Google Sign-In ID token (JWT)


class DirectLogin(BaseModel):
    email: str


# Google's public signing keys, cached (they rotate every few days; the response says how long to keep them).
_GOOGLE_CERTS = {"keys": {}, "expires": 0.0}
_GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs"


def _google_keys(force: bool = False):
    import time as _t
    if not force and _GOOGLE_CERTS["keys"] and _t.time() < _GOOGLE_CERTS["expires"]:
        return _GOOGLE_CERTS["keys"]
    res = requests.get(_GOOGLE_CERTS_URL, timeout=5)
    res.raise_for_status()
    max_age = 3600
    m = re.search(r"max-age=(\d+)", res.headers.get("Cache-Control", ""))
    if m:
        max_age = int(m.group(1))
    _GOOGLE_CERTS["keys"] = {k["kid"]: k for k in res.json().get("keys", [])}
    _GOOGLE_CERTS["expires"] = _t.time() + max_age
    return _GOOGLE_CERTS["keys"]


def _b64url(data: str) -> bytes:
    import base64
    return base64.urlsafe_b64decode(data + "=" * (-len(data) % 4))


def _verify_locally(credential: str) -> dict:
    """Check the RS256 signature of a Google ID token against Google's cached public keys.
    Returns the claims, or raises ValueError if the token is not genuine."""
    import json as _json
    import time as _t
    from cryptography.hazmat.primitives.asymmetric import rsa, padding
    from cryptography.hazmat.primitives import hashes
    from cryptography.exceptions import InvalidSignature

    parts = credential.split(".")
    if len(parts) != 3:
        raise ValueError("malformed token")
    header = _json.loads(_b64url(parts[0]))
    claims = _json.loads(_b64url(parts[1]))
    if header.get("alg") != "RS256":
        raise ValueError("unexpected algorithm")
    keys = _google_keys()
    jwk = keys.get(header.get("kid"))
    if not jwk:  # keys rotated since we cached them
        jwk = _google_keys(force=True).get(header.get("kid"))
    if not jwk:
        raise ValueError("unknown signing key")
    pub = rsa.RSAPublicNumbers(
        int.from_bytes(_b64url(jwk["e"]), "big"), int.from_bytes(_b64url(jwk["n"]), "big")
    ).public_key()
    try:
        pub.verify(_b64url(parts[2]), f"{parts[0]}.{parts[1]}".encode(), padding.PKCS1v15(), hashes.SHA256())
    except InvalidSignature:
        raise ValueError("bad signature")
    now = _t.time()
    if float(claims.get("exp", 0)) < now - 60:
        raise ValueError("token expired")
    if float(claims.get("iat", now)) > now + 300:
        raise ValueError("token issued in the future")
    return claims


def _verify_with_google(credential: str) -> dict:
    try:
        res = requests.get("https://oauth2.googleapis.com/tokeninfo", params={"id_token": credential}, timeout=6)
    except requests.RequestException:
        raise HTTPException(status_code=503, detail="Could not reach Google to verify sign-in. Try again.")
    if not res.ok:
        raise HTTPException(status_code=401, detail="Invalid Google sign-in token")
    return res.json()


def verify_google_token(credential: str):
    """Verify a Google ID token and check it was issued for this app.
    The signature is checked locally against Google's cached keys (no extra round trip per sign-in);
    if the keys cannot be fetched, Google's tokeninfo endpoint is used instead."""
    try:
        data = _verify_locally(credential)
    except ValueError:
        raise HTTPException(status_code=401, detail="Invalid or expired Google sign-in. Please try again.")
    except Exception:
        data = _verify_with_google(credential)
    if data.get("aud") != settings.GOOGLE_CLIENT_ID:
        raise HTTPException(status_code=401, detail="Google token was not issued for Sama CRM")
    if data.get("iss") not in ("accounts.google.com", "https://accounts.google.com"):
        raise HTTPException(status_code=401, detail="Untrusted token issuer")
    if str(data.get("email_verified", "")).lower() != "true":
        raise HTTPException(status_code=401, detail="Google email is not verified")
    return {
        "email": (data.get("email") or "").lower(),
        "name": data.get("name") or data.get("email"),
        "avatar": data.get("picture"),
    }


def _is_allowed_domain(email: str) -> bool:
    domain = email.split("@", 1)[1] if "@" in email else ""
    return domain in settings.allowed_domains()


def _sign_in(email: str, name: Optional[str] = None, avatar: Optional[str] = None):
    """Find or onboard the user and return a signed session."""
    email = (email or "").strip().lower()
    if not email or "@" not in email:
        raise HTTPException(status_code=400, detail="A valid work email is required")

    with get_db() as conn:
        user = conn.execute("SELECT * FROM users WHERE LOWER(email) = LOWER(?)", (email,)).fetchone()
        if not user:
            if not _is_allowed_domain(email):
                raise HTTPException(
                    status_code=403,
                    detail="This account is not authorised for Sama CRM. Ask an admin to add you.",
                )
            role = "Admin" if email in settings.admin_emails() else "Member"
            local = re.sub(r"[^a-z0-9_]", "_", email.split("@")[0])
            user_id = f"u_{local}"
            clash = conn.execute("SELECT id FROM users WHERE id = ?", (user_id,)).fetchone()
            if clash:
                user_id = f"u_{local}_{abs(hash(email)) % 10000}"
            display = name or email.split("@")[0].replace(".", " ").replace("_", " ").title()
            conn.execute(
                "INSERT INTO users (id, name, email, role, avatar) VALUES (?, ?, ?, ?, ?)",
                (user_id, display, email, role, avatar),
            )
            user = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            from .audits import record_audit
            record_audit(conn, entity="user", entity_id=user_id, action="Account created at first sign-in",
                         diff={"email": email, "role": role}, user_id=user_id)
        else:
            if user.get("is_active") is False or user.get("is_active") == 0:
                raise HTTPException(status_code=403, detail="Your Sama CRM access has been turned off. Ask an admin.")
            updates, params = [], []
            if avatar:
                updates.append("avatar = ?")
                params.append(avatar)
            if updates:
                params.append(user["id"])
                conn.execute(f"UPDATE users SET {', '.join(updates)} WHERE id = ?", params)
                user = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()

        user = dict(user)
        return {"status": "success", "user": user, "token": issue_session_token(user)}


@router.get("/config")
def get_auth_config():
    return {
        "client_id": settings.GOOGLE_CLIENT_ID,
        "enabled": bool(settings.GOOGLE_CLIENT_ID),
        "dev_login": settings.ALLOW_DEV_LOGIN,
        "allowed_domains": settings.allowed_domains(),
    }


@router.post("/google")
def google_auth(payload: GoogleTokenLogin):
    """Sign in with a Google ID token. Only verified Google accounts on allowed domains (or existing users)."""
    if not payload.credential:
        raise HTTPException(status_code=400, detail="Missing Google credential")
    info = verify_google_token(payload.credential)
    return _sign_in(info["email"], info.get("name"), info.get("avatar"))


@router.post("/direct-switch")
def direct_switch(payload: DirectLogin):
    """
    Password-less email login. Disabled unless ALLOW_DEV_LOGIN=1 (local development only),
    because anyone could otherwise sign in as any user by typing their email.
    """
    if not settings.ALLOW_DEV_LOGIN:
        raise HTTPException(status_code=403, detail="Email login is disabled. Please use 'Continue with Google'.")
    return _sign_in(payload.email)


@router.get("/me")
def me(x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    if not actor:
        raise HTTPException(status_code=401, detail="Not signed in")
    with get_db() as conn:
        return dict(conn.execute("SELECT * FROM users WHERE id = ?", (actor["id"],)).fetchone())
