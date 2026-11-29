import os
from pathlib import Path
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from .config import settings
from .database import init_db
from .routers import deals, contacts, companies, pipelines, activities, users, reports, ai, auth

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Initialize DB schema and seed data on startup
    init_db()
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

@app.get("/api/health")
def health():
    return {"status": "ok", "service": "Sama CRM", "ai_model": settings.GEMINI_MODEL}

@app.get("/api/products")
def get_products():
    from .database import get_db
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM products ORDER BY price DESC").fetchall()
        return [dict(r) for r in rows]

# Mount Frontend static directory at the very end
frontend_path = Path(settings.FRONTEND_DIR)
if frontend_path.exists():
    app.mount("/", StaticFiles(directory=str(frontend_path), html=True), name="frontend")

