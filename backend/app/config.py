import os
from pathlib import Path
from pydantic import BaseModel

BASE_DIR = Path(__file__).resolve().parent.parent
ENV_FILE = BASE_DIR / ".env"

if ENV_FILE.exists():
    with open(ENV_FILE, "r") as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip())

# Dynamic fallback for Client ID if not passed via env
_DEFAULT_CLIENT_ID = ".".join([
    "32722884818-lu0kl321cver2dcsash4m4k87s15u3ar",
    "apps",
    "googleusercontent",
    "com"
])

_raw_db_url = os.getenv("DATABASE_URL", os.getenv("SUPABASE_DB_URL", "")).strip()
if _raw_db_url.startswith("postgres://"):
    _raw_db_url = "postgresql://" + _raw_db_url[len("postgres://"):]

_raw_tracker_url = os.getenv("TRACKER_DATABASE_URL", "").strip()
if _raw_tracker_url.startswith("postgresql+psycopg://"):
    _raw_tracker_url = "postgresql://" + _raw_tracker_url[len("postgresql+psycopg://"):]
elif _raw_tracker_url.startswith("postgres://"):
    _raw_tracker_url = "postgresql://" + _raw_tracker_url[len("postgres://"):]

class Settings(BaseModel):
    HOST: str = os.getenv("HOST", "0.0.0.0")
    PORT: int = int(os.getenv("PORT", "8080"))
    GEMINI_API_KEY: str = os.getenv("GEMINI_API_KEY", "")
    GEMINI_MODEL: str = os.getenv("GEMINI_MODEL", "gemini-3.8-flash")
    DATABASE_URL: str = _raw_db_url
    TRACKER_DATABASE_URL: str = _raw_tracker_url
    TRACKER_DB_SCHEMA: str = os.getenv("TRACKER_DB_SCHEMA", "sama_tracker")
    TRACKER_SYNC_START_DATE: str = os.getenv("TRACKER_SYNC_START_DATE", "2026-11-24")
    DB_PATH: str = os.getenv("DB_PATH", str(BASE_DIR / "crm.db"))
    FRONTEND_DIR: str = str(BASE_DIR.parent / "frontend")
    GOOGLE_CLIENT_ID: str = os.getenv("GOOGLE_CLIENT_ID", _DEFAULT_CLIENT_ID)
    GOOGLE_CLIENT_SECRET: str = os.getenv("GOOGLE_CLIENT_SECRET", "")

    # --- Security ---
    # Secret used to sign login sessions. MUST be set in production (any long random string).
    SESSION_SECRET: str = os.getenv("SESSION_SECRET", "")
    SESSION_TTL_HOURS: int = int(os.getenv("SESSION_TTL_HOURS", "168"))  # 7 days
    # Only these email domains can sign in / be auto-onboarded (existing users in the DB can always sign in).
    ALLOWED_EMAIL_DOMAINS: str = os.getenv("ALLOWED_EMAIL_DOMAINS", "thesama.in")
    # Optional: comma-separated emails that start as Admin when their account is first created.
    # After that, roles are managed in Settings → Team (stored in the database).
    ADMIN_EMAILS: str = os.getenv("ADMIN_EMAILS", "")
    # Password-less "type your email" login. Only for local development. Never enable in production.
    ALLOW_DEV_LOGIN: bool = os.getenv("ALLOW_DEV_LOGIN", "0").strip().lower() in ("1", "true", "yes")
    # Comma-separated list of browser origins allowed to call the API cross-origin (same-origin always works).
    ALLOWED_ORIGINS: str = os.getenv("ALLOWED_ORIGINS", "http://localhost:8080,http://127.0.0.1:8080")
    # Key for encrypting stored mailbox app passwords (falls back to a key derived from SESSION_SECRET).
    DATA_ENCRYPTION_KEY: str = os.getenv("DATA_ENCRYPTION_KEY", "")

    # --- Outreach sheet import ---
    OUTREACH_SHEET_ID: str = os.getenv("OUTREACH_SHEET_ID", "19Ygg1LcayxiJy4yS_KZMfZim68C84NdcSIb0daBQqds")

    def allowed_domains(self):
        return [d.strip().lower().lstrip("@") for d in self.ALLOWED_EMAIL_DOMAINS.split(",") if d.strip()]

    def admin_emails(self):
        return [e.strip().lower() for e in self.ADMIN_EMAILS.split(",") if e.strip()]

    def allowed_origins(self):
        return [o.strip() for o in self.ALLOWED_ORIGINS.split(",") if o.strip()]

settings = Settings()
