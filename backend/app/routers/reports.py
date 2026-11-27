from fastapi import APIRouter
from typing import Optional
from ..database import get_db

router = APIRouter(prefix="/api/reports", tags=["Reports"])

@router.get("/metrics")
def get_metrics(pipeline_id: Optional[str] = None):
    with get_db() as conn:
        pipe = pipeline_id if (pipeline_id and pipeline_id != "master") else "corporate"
        
        deals_query = """
            SELECT d.id, d.title, d.stage_id, s.stage_type, s.name as stage_name, s.color, d.pipeline_id
            FROM deals d
            LEFT JOIN stages s ON d.stage_id = s.id
        """
        deals = conn.execute(deals_query).fetchall()

        won = [d for d in deals if d["stage_type"] == "won"]
        lost = [d for d in deals if d["stage_type"] == "lost"]
        open_deals = [d for d in deals if d["stage_type"] == "open"]
        meetings = [d for d in deals if "meeting" in (d["stage_name"] or "").lower() or "synergy" in (d["stage_name"] or "").lower() or "alignment" in (d["stage_name"] or "").lower()]

        total_companies = conn.execute("SELECT COUNT(*) as c FROM companies").fetchone()["c"]
        total_contacts = conn.execute("SELECT COUNT(*) as c FROM contacts").fetchone()["c"]
        total_touches = conn.execute("SELECT COUNT(*) as c FROM touchpoints").fetchone()["c"]

        # Touches by channel
        channel_counts = conn.execute("""
            SELECT channel, COUNT(*) as count
            FROM touchpoints
            GROUP BY channel
            ORDER BY count DESC
        """).fetchall()

        # Initiatives by stage for selected pipeline
        stages_breakdown = conn.execute("""
            SELECT s.name, s.color, s.stage_type, COUNT(d.id) as deal_count
            FROM stages s
            LEFT JOIN deals d ON s.id = d.stage_id
            WHERE s.pipeline_id = ?
            GROUP BY s.id
            ORDER BY s.stage_order ASC
        """, (pipe,)).fetchall()

        # Calculate response / engagement rate
        replied_or_met = [d for d in deals if (d["stage_name"] or "").lower() in ["replied", "meeting scheduled", "proposal sent", "won"]]
        response_rate = round((len(replied_or_met) / (len(deals) or 1)) * 100) if deals else 0

        return {
            "total_organizations": total_companies,
            "total_contacts": total_contacts,
            "active_initiatives": len(open_deals),
            "meetings_scheduled": len(meetings),
            "total_touches": total_touches,
            "response_rate": response_rate,
            "partnered_count": len(won),
            "open_count": len(open_deals),
            "channel_counts": [dict(c) for c in channel_counts],
            "stages_breakdown": [dict(s) for s in stages_breakdown],
            # Legacy keys kept for safety
            "won_revenue": 0,
            "active_pipeline": 0,
            "win_ratio": response_rate
        }
