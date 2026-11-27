from fastapi import APIRouter
from ..database import get_db

router = APIRouter(prefix="/api/pipelines", tags=["Pipelines"])

@router.get("")
def list_pipelines():
    with get_db() as conn:
        pipelines = conn.execute("SELECT * FROM pipelines ORDER BY created_at ASC").fetchall()
        stages = conn.execute("SELECT * FROM stages ORDER BY stage_order ASC").fetchall()
        for p in pipelines:
            p["stages"] = [s for s in stages if s["pipeline_id"] == p["id"]]
        return {"pipelines": pipelines, "all_stages": stages}
