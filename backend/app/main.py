import os
from pathlib import Path
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from .config import settings
from .database import init_db
from .services.sheet_sync_service import maybe_auto_sync_sheet_in_background
from . import models
from .routers import deals, contacts, companies, pipelines, activities, users, reports, ai, auth, integrations, documents, emails, audits

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Initialize DB schema and seed data on startup
    init_db()
    maybe_auto_sync_sheet_in_background()
    yield

app = FastAPI(
    title="Sama CRM Backend (Bigin Clone with Gemini 3.8 Flash)",
    version="2.0.0",
    lifespan=lifespan
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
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

@app.get("/api/health")
def health():
    return {"status": "ok", "service": "Sama CRM", "ai_model": settings.GEMINI_MODEL}

@app.get("/api/products")
def get_products():
    from .database import get_db
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM products ORDER BY id ASC").fetchall()
        return [dict(r) for r in rows]

@app.post("/api/products")
def create_product(payload: models.ProgramCreate):
    import uuid
    from .database import get_db
    with get_db() as conn:
        pid = f"prd_{uuid.uuid4().hex[:6]}"
        desc = payload.description.strip() if payload.description else ""
        if payload.track and payload.track not in desc:
            desc = f"[{payload.track}] {desc}".strip()
        conn.execute("""
            INSERT INTO products (id, name, price, description)
            VALUES (?, ?, ?, ?)
        """, (pid, payload.name.strip(), 0, desc))
        return {"id": pid, "name": payload.name, "status": "created"}

@app.delete("/api/products/{product_id}")
def delete_product(product_id: str):
    from .database import get_db
    with get_db() as conn:
        conn.execute("DELETE FROM products WHERE id = ?", (product_id,))
        return {"id": product_id, "status": "deleted"}

# Mount Frontend static directory at the very end
frontend_path = Path(settings.FRONTEND_DIR)
if frontend_path.exists():
    app.mount("/", StaticFiles(directory=str(frontend_path), html=True), name="frontend")

