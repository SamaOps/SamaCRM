import sys
from pathlib import Path

# Add backend directory to sys.path so 'app' imports work seamlessly
root_dir = Path(__file__).resolve().parent.parent
backend_dir = root_dir / "backend"
if str(backend_dir) not in sys.path:
    sys.path.insert(0, str(backend_dir))

# Also ensure DB_PATH points to a persistent or /tmp location in Vercel serverless environment
import os
if "VERCEL" in os.environ:
    # Use existing crm.db if bundled, or copy to /tmp for write access
    db_source = backend_dir / "crm.db"
    tmp_db = Path("/tmp/crm.db")
    if db_source.exists() and not tmp_db.exists():
        import shutil
        shutil.copyfile(db_source, tmp_db)
    os.environ["DB_PATH"] = str(tmp_db)

from app.main import app
