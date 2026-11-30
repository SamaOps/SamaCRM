import sys
import os
import shutil
from pathlib import Path

# Add backend directory to sys.path
root_dir = Path(__file__).resolve().parent.parent
backend_dir = root_dir / "backend"
if str(backend_dir) not in sys.path:
    sys.path.insert(0, str(backend_dir))

# In Vercel serverless environment, ensure writable SQLite DB in /tmp only if no remote PostgreSQL is configured
if "VERCEL" in os.environ:
    if not os.environ.get("DATABASE_URL") and not os.environ.get("SUPABASE_DB_URL"):
        tmp_db = Path("/tmp/crm.db")
        # Freshly sync seed db to /tmp if not present or on new build
        bundled_db = Path(__file__).resolve().parent / "crm.db"
        if not bundled_db.exists():
            bundled_db = backend_dir / "crm.db"
        
        if bundled_db.exists():
            if not tmp_db.exists() or bundled_db.stat().st_mtime > tmp_db.stat().st_mtime:
                shutil.copyfile(bundled_db, tmp_db)
        
        os.environ["DB_PATH"] = str(tmp_db)

from app.main import app
