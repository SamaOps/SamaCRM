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

settings = Settings()
