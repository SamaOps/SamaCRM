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
            "won_revenue": 0,
            "active_pipeline": 0,
            "win_ratio": response_rate
        }

@router.get("/bigin-summary")
def get_bigin_reports(pipeline_id: str = "corporate"):
    """
    Standard Zoho Bigin CRM Reports and Analytics Engine.
    Provides standard CRM management telemetry:
    1. Pipeline Stage Distribution & Stage Funnel
    2. Initiative Health & Win / Partnership Loss Ratio
    3. Activity Cadence (Calls, Meetings, Emails, Tasks)
    4. Owner / Team Workload & Conversion Metrics
    5. Partner Source & Program Area Distribution
    """
    with get_db() as conn:
        pipe = pipeline_id if pipeline_id != "all" else "corporate"

        # 1. Total KPI counters
        total_deals = conn.execute("SELECT COUNT(*) as c FROM deals").fetchone()["c"]
        active_deals = conn.execute("SELECT COUNT(*) as c FROM deals d JOIN stages s ON d.stage_id = s.id WHERE s.stage_type = 'open'").fetchone()["c"]
        won_deals = conn.execute("SELECT COUNT(*) as c FROM deals d JOIN stages s ON d.stage_id = s.id WHERE s.stage_type = 'won'").fetchone()["c"]
        first_won_deals = conn.execute("SELECT COUNT(*) as c FROM deals d JOIN stages s ON d.stage_id = s.id WHERE s.stage_type = 'won' AND s.stage_order = 5").fetchone()["c"]
        recurring_won_deals = conn.execute("SELECT COUNT(*) as c FROM deals d JOIN stages s ON d.stage_id = s.id WHERE s.stage_type = 'won' AND s.stage_order >= 6").fetchone()["c"]
        lost_deals = conn.execute("SELECT COUNT(*) as c FROM deals d JOIN stages s ON d.stage_id = s.id WHERE s.stage_type = 'lost'").fetchone()["c"]

        total_contacts = conn.execute("SELECT COUNT(*) as c FROM contacts").fetchone()["c"]
        total_companies = conn.execute("SELECT COUNT(*) as c FROM companies").fetchone()["c"]
        total_tasks = conn.execute("SELECT COUNT(*) as c FROM tasks").fetchone()["c"]
        pending_tasks = conn.execute("SELECT COUNT(*) as c FROM tasks WHERE status = 'Pending'").fetchone()["c"]
        total_touches = conn.execute("SELECT COUNT(*) as c FROM touchpoints").fetchone()["c"]

        conversion_rate = round((won_deals / (total_deals or 1)) * 100, 1)

        # 2. Stage-by-Stage Breakdown for Selected Pipeline
        stages = conn.execute("""
            SELECT s.id, s.name, s.color, s.stage_type, s.probability, s.stage_order,
                   COUNT(d.id) as deal_count
            FROM stages s
            LEFT JOIN deals d ON s.id = d.stage_id
            WHERE s.pipeline_id = ?
            GROUP BY s.id
            ORDER BY s.stage_order ASC
        """, (pipe,)).fetchall()

        stage_data = []
        for s in stages:
            stage_data.append({
                "id": s["id"],
                "name": s["name"],
                "color": s["color"],
                "stage_type": s["stage_type"],
                "probability": s["probability"],
                "count": s["deal_count"]
            })

        # 3. Team Member Performance & Ownership
        users = conn.execute("SELECT id, name, role FROM users").fetchall()
        team_breakdown = []
        for u in users:
            u_deals = conn.execute("""
                SELECT COUNT(d.id) as total,
                       SUM(CASE WHEN s.stage_type = 'won' THEN 1 ELSE 0 END) as won,
                       SUM(CASE WHEN s.stage_type = 'open' THEN 1 ELSE 0 END) as open_count
                FROM deals d
                JOIN stages s ON d.stage_id = s.id
                WHERE d.owner_id = ?
            """, (u["id"],)).fetchone()

            u_tasks = conn.execute("SELECT COUNT(*) as c FROM tasks WHERE owner_id = ?", (u["id"],)).fetchone()["c"]
            u_touches = conn.execute("SELECT COUNT(*) as c FROM touchpoints WHERE user_id = ?", (u["id"],)).fetchone()["c"]
            
            tot = u_deals["total"] or 0
            w = u_deals["won"] or 0
            rate = round((w / (tot or 1)) * 100, 1) if tot > 0 else 0.0

            team_breakdown.append({
                "user_id": u["id"],
                "name": u["name"],
                "role": u["role"],
                "initiatives": tot,
                "active": u_deals["open_count"] or 0,
                "secured": w,
                "tasks": u_tasks,
                "touchpoints": u_touches,
                "win_rate": rate
            })

        # 4. Activity & Channel Distribution
        channels = conn.execute("""
            SELECT channel, COUNT(*) as count
            FROM touchpoints
            GROUP BY channel
            ORDER BY count DESC
        """).fetchall()

        # 5. Lead Source Distribution
        sources = conn.execute("""
            SELECT source, COUNT(*) as count
            FROM contacts
            GROUP BY source
            ORDER BY count DESC
        """).fetchall()

        # 5b. Contribution / Donation Type Distribution
        donation_types = conn.execute("""
            SELECT COALESCE(donation_type, 'CSR Funds') as donation_type, COUNT(*) as count
            FROM deals
            GROUP BY COALESCE(donation_type, 'CSR Funds')
            ORDER BY count DESC
        """).fetchall()

        # 6. Detailed Deals List for tabular report
        deal_rows = conn.execute("""
            SELECT d.id, d.title, d.pipeline_id, p.name as pipeline_name,
                   s.name as stage_name, s.color as stage_color, s.stage_type,
                   COALESCE(d.donation_type, 'CSR Funds') as donation_type,
                   COALESCE(d.source, 'Outreach') as source,
                   c.name as company_name,
                   ct.first_name, ct.last_name,
                   u.name as owner_name,
                   d.closing_date, d.created_at
            FROM deals d
            LEFT JOIN pipelines p ON d.pipeline_id = p.id
            LEFT JOIN stages s ON d.stage_id = s.id
            LEFT JOIN companies c ON d.company_id = c.id
            LEFT JOIN contacts ct ON d.contact_id = ct.id
            LEFT JOIN users u ON d.owner_id = u.id
            ORDER BY d.created_at DESC
        """).fetchall()

        return {
            "pipeline_id": pipe,
            "kpis": {
                "total_initiatives": total_deals,
                "active_initiatives": active_deals,
                "secured_partnerships": won_deals,
                "first_donation_partners": first_won_deals,
                "recurring_donation_partners": recurring_won_deals,
                "lost_or_paused": lost_deals,
                "partnership_success_rate": conversion_rate,
                "total_contacts": total_contacts,
                "total_organizations": total_companies,
                "pending_tasks": pending_tasks,
                "total_touchpoints": total_touches
            },
            "stages": stage_data,
            "team_breakdown": team_breakdown,
            "channels": [dict(c) for c in channels],
            "sources": [dict(s) for s in sources],
            "donation_types": [dict(dt) for dt in donation_types],
            "deals": [dict(d) for d in deal_rows]
        }
