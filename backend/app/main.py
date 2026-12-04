import os
from pathlib import Path
from contextlib import asynccontextmanager
from fastapi import FastAPI, Header, HTTPException
from typing import Optional
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.gzip import GZipMiddleware

from .config import settings
from .database import init_db
from . import models
from .routers import deals, contacts, companies, pipelines, activities, users, reports, ai, auth, integrations, documents, emails, audits, contributions, settings as settings_router, exports, bootstrap, analytics
from .security import AuthMiddleware

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Initialize DB schema and seed data on startup
    init_db()
    yield

app = FastAPI(
    title="Sama CRM Backend",
    version="2.0.0",
    lifespan=lifespan
)

# Every /api/* call (except login/health) must carry a valid signed session.
app.add_middleware(AuthMiddleware)

# Compress JSON and assets (the first data load is ~1 MB of JSON, ~10x smaller gzipped)
app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=6)

# The UI is served from the same origin, so CORS only matters for explicitly listed origins.
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins(),
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)

# Register API Routers
app.include_router(auth.router)
app.include_router(deals.router)
app.include_router(contacts.router)
app.include_router(companies.router)
app.include_router(pipelines.router)
app.include_router(activities.router)
app.include_router(users.router)
app.include_router(reports.router)
app.include_router(ai.router)
app.include_router(integrations.router)
app.include_router(documents.router)
app.include_router(emails.router)
app.include_router(audits.router)
app.include_router(contributions.router)
app.include_router(settings_router.router)
app.include_router(exports.router)
app.include_router(bootstrap.router)
app.include_router(analytics.router)

@app.get("/api/health")
def health():
    return {"status": "ok", "service": "Sama CRM", "ai_model": settings.GEMINI_MODEL}

@app.get("/api/products")
def get_products():
    """Programmes (Sama Saathi, DigiKendra...). Stored in `products`; editable in Settings."""
    import json as _json
    from .database import get_db
    from .services import lookup_service as lk
    with get_db() as conn:
        rows = lk.programmes(conn, include_inactive=True)
        counts = {}
        for d in conn.execute("SELECT programmes FROM deals").fetchall():
            for name in (lk._decode(d["programmes"]) or []):
                counts[name] = counts.get(name, 0) + 1
        contrib = {r["programme"]: r["n"] for r in conn.execute("SELECT programme, COUNT(*) AS n FROM contributions WHERE programme IS NOT NULL GROUP BY programme").fetchall()}
        for r in rows:
            r["partnerships"] = counts.get(r["name"], 0)
            r["contributions"] = contrib.get(r["name"], 0)
            r["is_active"] = r.get("is_active") in (None, True, 1)
        return rows


@app.post("/api/products")
def create_product(payload: models.ProgramCreate, x_user_id: Optional[str] = Header(default=None)):
    from .services.lookup_service import invalidate_cache as _inv; _inv()
    import uuid
    from .database import get_db, resolve_scoped_actor
    from .security import require_admin
    require_admin(resolve_scoped_actor(x_user_id))
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Name is required")
    with get_db() as conn:
        if conn.execute("SELECT id FROM products WHERE LOWER(name) = LOWER(?)", (name,)).fetchone():
            raise HTTPException(status_code=409, detail="A programme with this name exists")
        pid = f"prd_{uuid.uuid4().hex[:6]}"
        conn.execute("INSERT INTO products (id, name, price, description, is_active, keywords) VALUES (?, ?, 0, ?, ?, ?)",
                     (pid, name, (payload.description or "").strip(), True, payload.keywords))
        return {"id": pid, "name": name, "status": "created"}


@app.delete("/api/products/{product_id}")
def delete_product(product_id: str, x_user_id: Optional[str] = Header(default=None)):
    """Programmes are hidden rather than deleted so past records keep their history."""
    from .services.lookup_service import invalidate_cache as _inv; _inv()
    from .database import get_db, resolve_scoped_actor
    from .security import require_admin
    require_admin(resolve_scoped_actor(x_user_id))
    with get_db() as conn:
        conn.execute("UPDATE products SET is_active = ? WHERE id = ?", (False, product_id))
        return {"id": product_id, "status": "hidden"}

class CachedStaticFiles(StaticFiles):
    """Versioned assets (/js/app.js?v=<hash>) are cached for a year; everything else,
    including index.html, is revalidated on each visit so a new release shows up at once."""

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        query = scope.get("query_string", b"") or b""
        if b"v=" in query and response.status_code in (200, 304):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        else:
            response.headers["Cache-Control"] = "no-cache"
        return response


# Mount Frontend static directory at the very end
frontend_path = Path(settings.FRONTEND_DIR)
if frontend_path.exists():
    app.mount("/", CachedStaticFiles(directory=str(frontend_path), html=True), name="frontend")
