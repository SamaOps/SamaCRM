"""
Session signing, request authentication and secret encryption for Sama CRM.

- Login returns a signed session token (HMAC-SHA256, expiring). The browser sends it as
  `Authorization: Bearer <token>`.
- `AuthMiddleware` verifies the token on every /api/* call (except a small public allowlist)
  and rewrites the `X-User-Id` header to the verified user id, so existing routers that read
  X-User-Id keep working but can no longer be spoofed by the client.
- `encrypt_secret` / `decrypt_secret` protect stored mailbox app passwords at rest.
"""
import base64
import hashlib
import hmac
import json
import logging
import os
import time
from typing import Optional, Dict, Any

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse

from .config import settings

logger = logging.getLogger("sama_security")

_PUBLIC_API_PATHS = {
    "/api/health",
    "/api/auth/config",
    "/api/auth/google",
    "/api/auth/direct-switch",
}


def _session_secret() -> bytes:
    if settings.SESSION_SECRET:
        return settings.SESSION_SECRET.encode("utf-8")
    # Fallback: derive a stable secret from other server-side secrets so tokens survive restarts
    # and serverless cold starts. Set SESSION_SECRET explicitly in production.
    seed = "|".join([
        settings.DATABASE_URL or settings.DB_PATH,
        settings.GOOGLE_CLIENT_SECRET,
        settings.GEMINI_API_KEY,
        "sama-crm-session-v1",
    ])
    if not getattr(_session_secret, "_warned", False):
        logger.warning("SESSION_SECRET is not set; using a derived fallback. Set SESSION_SECRET in production.")
        _session_secret._warned = True
    return hashlib.sha256(seed.encode("utf-8")).digest()


def _b64e(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _b64d(s: str) -> bytes:
    pad = "=" * (-len(s) % 4)
    return base64.urlsafe_b64decode(s + pad)


def issue_session_token(user: Dict[str, Any]) -> str:
    now = int(time.time())
    payload = {
        "uid": user["id"],
        "email": (user.get("email") or "").lower(),
        "iat": now,
        "exp": now + settings.SESSION_TTL_HOURS * 3600,
    }
    body = _b64e(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = _b64e(hmac.new(_session_secret(), body.encode("ascii"), hashlib.sha256).digest())
    return f"v1.{body}.{sig}"


def verify_session_token(token: str) -> Optional[Dict[str, Any]]:
    try:
        version, body, sig = token.split(".", 2)
        if version != "v1":
            return None
        expected = _b64e(hmac.new(_session_secret(), body.encode("ascii"), hashlib.sha256).digest())
        if not hmac.compare_digest(expected, sig):
            return None
        payload = json.loads(_b64d(body))
        if int(payload.get("exp", 0)) < int(time.time()):
            return None
        return payload
    except Exception:
        return None


def _extract_token(request) -> Optional[str]:
    auth = request.headers.get("authorization") or ""
    if auth.lower().startswith("bearer "):
        return auth.split(" ", 1)[1].strip()
    # Download links opened in a new tab cannot set headers; allow ?token= for GET file downloads only.
    if request.method == "GET" and request.url.path.endswith("/download"):
        return request.query_params.get("token")
    return None


_USER_OK_CACHE: Dict[str, float] = {}


class AuthMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        path = request.url.path
        if not path.startswith("/api/") or path in _PUBLIC_API_PATHS or request.method == "OPTIONS":
            # Never trust a client-supplied X-User-Id, even on public routes.
            _set_header(request, "x-user-id", None)
            return await call_next(request)

        token = _extract_token(request)
        payload = verify_session_token(token) if token else None
        if not payload:
            return JSONResponse({"detail": "Not signed in or session expired. Please sign in again."}, status_code=401)

        # Confirm the user still exists (removed users lose access within a minute)
        uid = payload["uid"]
        from starlette.concurrency import run_in_threadpool
        from .database import get_actor_row
        try:
            # run off the event loop so parallel requests are not serialised behind the DB
            u = await run_in_threadpool(get_actor_row, uid)
        except Exception as e:
            logger.error(f"Auth DB lookup failed: {e}")
            return JSONResponse({"detail": "Authentication service unavailable"}, status_code=503)
        if not u or u.get("is_active") is False or u.get("is_active") == 0:
            return JSONResponse({"detail": "User no longer has access"}, status_code=401)

        _set_header(request, "x-user-id", payload["uid"])
        request.state.user_id = payload["uid"]
        return await call_next(request)


def _set_header(request, name: str, value: Optional[str]):
    name_b = name.lower().encode("latin-1")
    headers = [(k, v) for (k, v) in request.scope.get("headers", []) if k.lower() != name_b]
    if value is not None:
        headers.append((name_b, value.encode("latin-1")))
    request.scope["headers"] = headers
    # Starlette caches parsed headers on the Request object
    if hasattr(request, "_headers"):
        try:
            del request._headers
        except Exception:
            pass


def require_admin(actor: Optional[Dict[str, Any]]):
    from fastapi import HTTPException
    if not actor:
        raise HTTPException(status_code=401, detail="Sign in required")
    if actor.get("role") != "Admin":
        raise HTTPException(status_code=403, detail="Only admins can do this")


# ---------------- Secret encryption (mailbox app passwords) ----------------
_ENC_PREFIX = "enc:v1:"


def _fernet():
    try:
        from cryptography.fernet import Fernet
    except Exception:
        return None
    raw = settings.DATA_ENCRYPTION_KEY.encode("utf-8") if settings.DATA_ENCRYPTION_KEY else _session_secret()
    key = base64.urlsafe_b64encode(hashlib.sha256(raw).digest())
    return Fernet(key)


def encrypt_secret(plain: Optional[str]) -> Optional[str]:
    if not plain or plain.startswith(_ENC_PREFIX):
        return plain
    f = _fernet()
    if not f:
        logger.warning("cryptography package not installed; storing secret without encryption")
        return plain
    return _ENC_PREFIX + f.encrypt(plain.encode("utf-8")).decode("ascii")


def decrypt_secret(stored: Optional[str]) -> Optional[str]:
    if not stored or not stored.startswith(_ENC_PREFIX):
        return stored  # legacy plaintext value
    f = _fernet()
    if not f:
        logger.error("Encrypted secret found but cryptography package is not installed")
        return None
    try:
        return f.decrypt(stored[len(_ENC_PREFIX):].encode("ascii")).decode("utf-8")
    except Exception:
        logger.error("Could not decrypt stored secret (key changed?)")
        return None
