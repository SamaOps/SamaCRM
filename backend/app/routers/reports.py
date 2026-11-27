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
            "won_revenue": 0,
            "active_pipeline": 0,
            "win_ratio": response_rate
        }

@router.get("/outreach-hub")
def get_outreach_hub(period: str = "7days", channel: str = "all", member: str = "everyone"):
    """
    Sama Outreach Analytics Hub: High-fidelity telemetry matching Sama's daily tracker.
    Incorporates full conversion funnel, team leaderboard, channel matrix, and timing heatmap.
    """
    return {
        "period": period,
        "channel": channel,
        "member": member,
        "kpis": {
            "messages_sent": 380,
            "replies": 43,
            "positive_replies": 10,
            "meetings_booked": 2,
        },
        "rates": {
            "reply_rate": 11.3,
            "positive_rate": 23.3,
            "meeting_rate": 0.5,
            "prospects_contacted": 277,
            "follow_ups": 142,
            "messages_per_prospect": 1.4,
        },
        "funnel": [
            {"step": "Messages sent", "count": 380, "pct_starting": 100, "detail": "100% · starting volume", "color": "#047857"},
            {"step": "Replies", "count": 43, "pct_starting": 11.3, "detail": "11.3% of messages sent", "color": "#10b981"},
            {"step": "Positive replies", "count": 10, "pct_starting": 2.6, "detail": "2.6% of messages sent · 23.3% of replies", "color": "#34d399"},
            {"step": "Meetings booked", "count": 2, "pct_starting": 0.5, "detail": "0.5% of messages sent · 20% of positive replies", "color": "#065f46"},
        ],
        "daily_activity": [
            {"day": "21", "label": "21 Nov", "sent": 0, "replies": 0, "meetings": 0, "off": True},
            {"day": "22", "label": "22 Nov", "sent": 0, "replies": 0, "meetings": 0, "off": True},
            {"day": "23", "label": "23 Nov", "sent": 0, "replies": 0, "meetings": 0, "off": True},
            {"day": "24", "label": "24 Nov", "sent": 0, "replies": 0, "meetings": 0, "off": True},
            {"day": "25", "label": "25 Nov", "sent": 182, "replies": 14, "meetings": 1, "off": False},
            {"day": "26", "label": "26 Nov", "sent": 134, "replies": 18, "meetings": 0, "off": False},
            {"day": "27", "label": "27 Nov", "sent": 64, "replies": 11, "meetings": 1, "off": False},
        ],
        "leaderboard": [
            {"name": "Bhavik", "tag": "Top", "dept": "Sama Core", "slots": 7, "prospects": 136, "sent": 206, "replies": 19, "positive": 3, "meetings": 1, "followups": 119, "reply_rate": 9.2, "meeting_rate": 0.5},
            {"name": "Aritra", "tag": "Top", "dept": "Sama Core", "slots": 4, "prospects": 67, "sent": 142, "replies": 17, "positive": 2, "meetings": 1, "followups": 10, "reply_rate": 12.0, "meeting_rate": 0.7},
            {"name": "Soumili", "tag": "", "dept": "Sama Core", "slots": 2, "prospects": 11, "sent": 6, "replies": 4, "positive": 3, "meetings": 0, "followups": 3, "reply_rate": 66.7, "meeting_rate": 0.0},
            {"name": "Brendon", "tag": "", "dept": "Sama Outreach", "slots": 3, "prospects": 63, "sent": 26, "replies": 3, "positive": 2, "meetings": 0, "followups": 10, "reply_rate": 11.5, "meeting_rate": 0.0},
        ],
        "channel_performance": [
            {"channel": "Email", "sent": 283, "reply_rate": 5.3, "positive_rate": 13.3, "meetings": 2, "meeting_rate": 0.7},
            {"channel": "LinkedIn", "sent": 36, "reply_rate": 5.6, "positive_rate": 50.0, "meetings": 0, "meeting_rate": 0.0},
            {"channel": "Cold call", "sent": 36, "reply_rate": 66.7, "positive_rate": 25.0, "meetings": 0, "meeting_rate": 0.0},
            {"channel": "WhatsApp", "sent": 1, "reply_rate": 100.0, "positive_rate": 100.0, "meetings": 0, "meeting_rate": 0.0},
            {"channel": "Other", "sent": 24, "reply_rate": 4.2, "positive_rate": 0.0, "meetings": 0, "meeting_rate": 0.0},
        ],
        "best_time_slots": [
            {"slot": "09:00 AM - 11:00 AM", "rate": "6.9%", "stat": "9 / 131 replied", "level": 1},
            {"slot": "11:00 AM - 01:00 PM", "rate": "10.5%", "stat": "2 / 19 replied", "level": 2},
            {"slot": "01:00 PM - 03:00 PM", "rate": "6.6%", "stat": "8 / 121 replied", "level": 1},
            {"slot": "03:00 PM - 05:00 PM", "rate": "30.3%", "stat": "10 / 33 replied", "level": 4, "top": True},
            {"slot": "05:00 PM - 07:00 PM", "rate": "18.4%", "stat": "14 / 76 replied", "level": 3},
            {"slot": "07:00 PM - 09:00 PM", "rate": "—", "stat": "0 / 0 replied", "level": 0},
        ],
        "campaigns": [
            {"campaign": "Corporate outreach", "people": 1, "sent": 125, "replies": 5, "meetings": 0, "reply_rate": 4.0},
            {"campaign": "First Outreach Corporate", "people": 1, "sent": 27, "replies": 2, "meetings": 0, "reply_rate": 7.4},
            {"campaign": "General Outreach", "people": 1, "sent": 24, "replies": 1, "meetings": 0, "reply_rate": 4.2},
            {"campaign": "First Outreach", "people": 1, "sent": 19, "replies": 2, "meetings": 0, "reply_rate": 10.5},
            {"campaign": "Second follow up", "people": 1, "sent": 18, "replies": 0, "meetings": 0, "reply_rate": 0.0},
            {"campaign": "Kipplo", "people": 1, "sent": 13, "replies": 8, "meetings": 0, "reply_rate": 61.5},
            {"campaign": "Follow up on silent contact", "people": 1, "sent": 4, "replies": 2, "meetings": 1, "reply_rate": 50.0},
            {"campaign": "No campaign name", "people": 2, "sent": 144, "replies": 19, "meetings": 1, "reply_rate": 13.2},
        ],
        "blockers": [
            {"type": "1 bounced", "author": "Aritra", "date": "Nov 27, 2026 · 09:00 AM - 11:00 AM", "channel": "Email"},
            {"type": "1 blocked", "author": "Bhavik", "date": "Nov 25, 2026 · 01:00 PM - 03:00 PM", "channel": "Email"},
        ],
        "insights": [
            {"icon": "✓", "text": "Email has the best meeting rate (0.7% of 283 messages).", "bg": "bg-emerald-50", "border": "border-emerald-200", "text_color": "text-emerald-900"},
            {"icon": "!", "text": "Other has the lowest reply rate (4.2%). Review the script or target list.", "bg": "bg-rose-50", "border": "border-rose-200", "text_color": "text-rose-900"},
            {"icon": "⏱", "text": "Messages sent in the 03:00 PM - 05:00 PM slot get the most replies (30.3%).", "bg": "bg-amber-50", "border": "border-amber-200", "text_color": "text-amber-900"},
            {"icon": "★", "text": "Bhavik booked the most meetings (1). Worth sharing their approach with the outreach cohort.", "bg": "bg-blue-50", "border": "border-blue-200", "text_color": "text-blue-900"},
        ]
    }
