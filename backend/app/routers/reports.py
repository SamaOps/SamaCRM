from fastapi import APIRouter
from ..database import get_db

router = APIRouter(prefix="/api/reports", tags=["Reports"])

@router.get("/metrics")
def get_metrics():
    with get_db() as conn:
        deals = conn.execute("""
            SELECT d.amount, d.stage_id, s.stage_type, s.name as stage_name, s.color
            FROM deals d
            LEFT JOIN stages s ON d.stage_id = s.id
        """).fetchall()

        won = [d for d in deals if d["stage_type"] == "won"]
        lost = [d for d in deals if d["stage_type"] == "lost"]
        open_deals = [d for d in deals if d["stage_type"] == "open"]

        won_sum = sum(d["amount"] for d in won)
        open_sum = sum(d["amount"] for d in open_deals)
        lost_sum = sum(d["amount"] for d in lost)

        # Touches by channel
        channel_counts = conn.execute("""
            SELECT channel, COUNT(*) as count
            FROM touchpoints
            GROUP BY channel
        """).fetchall()

        # Deals by stage
        stages_breakdown = conn.execute("""
            SELECT s.name, s.color, COUNT(d.id) as deal_count, COALESCE(SUM(d.amount), 0) as total_amount
            FROM stages s
            LEFT JOIN deals d ON s.id = d.stage_id
            WHERE s.pipeline_id = 'outreach'
            GROUP BY s.id
            ORDER BY s.stage_order ASC
        """).fetchall()

        return {
            "won_revenue": won_sum,
            "active_pipeline": open_sum,
            "lost_value": lost_sum,
            "won_count": len(won),
            "lost_count": len(lost),
            "open_count": len(open_deals),
            "win_ratio": round((len(won) / (len(won) + len(lost) or 1)) * 100),
            "channel_counts": channel_counts,
            "stages_breakdown": stages_breakdown
        }
