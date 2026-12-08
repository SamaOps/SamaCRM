from fastapi import APIRouter, Header
from typing import Optional
from ..database import get_db, parallel_reads, resolve_scoped_actor

router = APIRouter(prefix="/api/reports", tags=["Reports"])

@router.get("/metrics")
def get_metrics(pipeline_id: Optional[str] = None, owner_id: Optional[str] = None, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    effective_owner = actor["id"] if (actor and actor["is_member"]) else (owner_id if owner_id and owner_id != "all" else None)
    with get_db() as conn:
        from ..services.record_rules import resolve_pipeline
        pipe = resolve_pipeline(conn, None if pipeline_id in (None, "", "all", "master") else pipeline_id)

        deals_query = """
            SELECT d.id, d.title, d.stage_id, s.stage_type, s.name as stage_name, s.color, d.pipeline_id, s.master_group
            FROM deals d
            LEFT JOIN stages s ON d.stage_id = s.id
        """
        deals_params = []
        if effective_owner:
            deals_query += " WHERE d.owner_id = ?"
            deals_params.append(effective_owner)
        deals = conn.execute(deals_query, deals_params).fetchall()

        won = [d for d in deals if d["stage_type"] == "won"]
        lost = [d for d in deals if d["stage_type"] == "lost"]
        open_deals = [d for d in deals if d["stage_type"] == "open"]
        meetings = [d for d in deals if "meeting" in (d["stage_name"] or "").lower() or "synergy" in (d["stage_name"] or "").lower() or "alignment" in (d["stage_name"] or "").lower()]

        if effective_owner:
            total_companies = conn.execute("SELECT COUNT(*) as c FROM companies WHERE owner_id = ? OR id IN (SELECT company_id FROM deals WHERE owner_id = ? AND company_id IS NOT NULL)", (effective_owner, effective_owner)).fetchone()["c"]
            total_contacts = conn.execute("SELECT COUNT(*) as c FROM contacts WHERE owner_id = ? OR id IN (SELECT contact_id FROM deals WHERE owner_id = ? AND contact_id IS NOT NULL)", (effective_owner, effective_owner)).fetchone()["c"]
            total_touches = conn.execute("SELECT COUNT(*) as c FROM touchpoints WHERE user_id = ?", (effective_owner,)).fetchone()["c"]
            channel_counts = conn.execute("""
                SELECT channel, COUNT(*) as count
                FROM touchpoints
                WHERE user_id = ?
                GROUP BY channel
                ORDER BY count DESC
            """, (effective_owner,)).fetchall()
            stages_breakdown = conn.execute("""
                SELECT s.name, s.color, s.stage_type, COUNT(d.id) as deal_count
                FROM stages s
                LEFT JOIN deals d ON s.id = d.stage_id AND d.owner_id = ?
                WHERE s.pipeline_id = ?
                GROUP BY s.id
                ORDER BY s.stage_order ASC
            """, (effective_owner, pipe)).fetchall()
        else:
            total_companies = conn.execute("SELECT COUNT(*) as c FROM companies").fetchone()["c"]
            total_contacts = conn.execute("SELECT COUNT(*) as c FROM contacts").fetchone()["c"]
            total_touches = conn.execute("SELECT COUNT(*) as c FROM touchpoints").fetchone()["c"]
            channel_counts = conn.execute("""
                SELECT channel, COUNT(*) as count
                FROM touchpoints
                GROUP BY channel
                ORDER BY count DESC
            """).fetchall()
            stages_breakdown = conn.execute("""
                SELECT s.name, s.color, s.stage_type, COUNT(d.id) as deal_count
                FROM stages s
                LEFT JOIN deals d ON s.id = d.stage_id
                WHERE s.pipeline_id = ?
                GROUP BY s.id
                ORDER BY s.stage_order ASC
            """, (pipe,)).fetchall()

        # "Responded" = reached the conversation stage or beyond (master groups 3-6), excluding closed records
        replied_or_met = [d for d in deals if (d.get("master_group") or 0) in (3, 4, 5, 6)]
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

@router.get("/pipeline-summary")
def get_pipeline_summary(pipeline_id: Optional[str] = None, owner_id: Optional[str] = None, x_user_id: Optional[str] = Header(default=None)):
    """
    Per-pipeline summary: stage counts, channels, reach and contribution mix.
    Automatically scopes to the Member's own records when accessed by a Member,
    or full team (optionally filtered by owner_id) for Admins.
    """
    actor = resolve_scoped_actor(x_user_id)
    effective_owner = actor["id"] if (actor and actor["is_member"]) else (owner_id if owner_id and owner_id != "all" else None)

    with get_db() as conn:
        from ..services.record_rules import resolve_pipeline
        pipe = resolve_pipeline(conn, None if pipeline_id in (None, "", "all", "master") else pipeline_id)

        # 1. Total KPI counters
        if effective_owner:
            total_deals = conn.execute("SELECT COUNT(*) as c FROM deals WHERE owner_id = ?", (effective_owner,)).fetchone()["c"]
            active_deals = conn.execute("SELECT COUNT(*) as c FROM deals d JOIN stages s ON d.stage_id = s.id WHERE s.stage_type = 'open' AND d.owner_id = ?", (effective_owner,)).fetchone()["c"]
            won_deals = conn.execute("SELECT COUNT(*) as c FROM deals d JOIN stages s ON d.stage_id = s.id WHERE s.stage_type = 'won' AND d.owner_id = ?", (effective_owner,)).fetchone()["c"]
            first_won_deals = conn.execute("SELECT COUNT(*) as c FROM deals d JOIN stages s ON d.stage_id = s.id WHERE s.master_group = 5 AND d.owner_id = ?", (effective_owner,)).fetchone()["c"]
            recurring_won_deals = conn.execute("SELECT COUNT(*) as c FROM deals d JOIN stages s ON d.stage_id = s.id WHERE s.master_group = 6 AND d.owner_id = ?", (effective_owner,)).fetchone()["c"]
            lost_deals = conn.execute("SELECT COUNT(*) as c FROM deals d JOIN stages s ON d.stage_id = s.id WHERE s.stage_type = 'lost' AND d.owner_id = ?", (effective_owner,)).fetchone()["c"]

            total_contacts = conn.execute("SELECT COUNT(*) as c FROM contacts WHERE owner_id = ? OR id IN (SELECT contact_id FROM deals WHERE owner_id = ? AND contact_id IS NOT NULL)", (effective_owner, effective_owner)).fetchone()["c"]
            total_companies = conn.execute("SELECT COUNT(*) as c FROM companies WHERE owner_id = ? OR id IN (SELECT company_id FROM deals WHERE owner_id = ? AND company_id IS NOT NULL)", (effective_owner, effective_owner)).fetchone()["c"]
            total_tasks = conn.execute("SELECT COUNT(*) as c FROM tasks WHERE owner_id = ?", (effective_owner,)).fetchone()["c"]
            pending_tasks = conn.execute("SELECT COUNT(*) as c FROM tasks WHERE status = 'Pending' AND owner_id = ?", (effective_owner,)).fetchone()["c"]
            total_touches = conn.execute("SELECT COUNT(*) as c FROM touchpoints WHERE user_id = ?", (effective_owner,)).fetchone()["c"]
        else:
            total_deals = conn.execute("SELECT COUNT(*) as c FROM deals").fetchone()["c"]
            active_deals = conn.execute("SELECT COUNT(*) as c FROM deals d JOIN stages s ON d.stage_id = s.id WHERE s.stage_type = 'open'").fetchone()["c"]
            won_deals = conn.execute("SELECT COUNT(*) as c FROM deals d JOIN stages s ON d.stage_id = s.id WHERE s.stage_type = 'won'").fetchone()["c"]
            first_won_deals = conn.execute("SELECT COUNT(*) as c FROM deals d JOIN stages s ON d.stage_id = s.id WHERE s.master_group = 5").fetchone()["c"]
            recurring_won_deals = conn.execute("SELECT COUNT(*) as c FROM deals d JOIN stages s ON d.stage_id = s.id WHERE s.master_group = 6").fetchone()["c"]
            lost_deals = conn.execute("SELECT COUNT(*) as c FROM deals d JOIN stages s ON d.stage_id = s.id WHERE s.stage_type = 'lost'").fetchone()["c"]

            total_contacts = conn.execute("SELECT COUNT(*) as c FROM contacts").fetchone()["c"]
            total_companies = conn.execute("SELECT COUNT(*) as c FROM companies").fetchone()["c"]
            total_tasks = conn.execute("SELECT COUNT(*) as c FROM tasks").fetchone()["c"]
            pending_tasks = conn.execute("SELECT COUNT(*) as c FROM tasks WHERE status = 'Pending'").fetchone()["c"]
            total_touches = conn.execute("SELECT COUNT(*) as c FROM touchpoints").fetchone()["c"]

        conversion_rate = round((won_deals / (total_deals or 1)) * 100, 1)

        # 2. Stage-by-Stage Breakdown for Selected Pipeline
        if effective_owner:
            stages = conn.execute("""
                SELECT s.id, s.name, s.color, s.stage_type, s.probability, s.stage_order,
                       COUNT(d.id) as deal_count
                FROM stages s
                LEFT JOIN deals d ON s.id = d.stage_id AND d.owner_id = ?
                WHERE s.pipeline_id = ?
                GROUP BY s.id
                ORDER BY s.stage_order ASC
            """, (effective_owner, pipe)).fetchall()
        else:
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

        # 3. Team Member Performance & Ownership (Bulk aggregated, zero N+1)
        if effective_owner:
            users = conn.execute("SELECT id, name, role FROM users WHERE id = ?", (effective_owner,)).fetchall()
        else:
            users = conn.execute("SELECT id, name, role FROM users").fetchall()

        d_agg_rows = conn.execute("""
            SELECT d.owner_id,
                   COUNT(d.id) as total,
                   SUM(CASE WHEN s.stage_type = 'won' THEN 1 ELSE 0 END) as won,
                   SUM(CASE WHEN s.stage_type = 'open' THEN 1 ELSE 0 END) as open_count
            FROM deals d
            JOIN stages s ON d.stage_id = s.id
            WHERE d.owner_id IS NOT NULL
            GROUP BY d.owner_id
        """).fetchall()
        d_agg = {r["owner_id"]: r for r in d_agg_rows}
        t_agg = {r["owner_id"]: r["c"] for r in conn.execute("SELECT owner_id, COUNT(*) as c FROM tasks WHERE owner_id IS NOT NULL GROUP BY owner_id").fetchall()}
        tp_agg = {r["user_id"]: r["c"] for r in conn.execute("SELECT user_id, COUNT(*) as c FROM touchpoints WHERE user_id IS NOT NULL GROUP BY user_id").fetchall()}

        team_breakdown = []
        for u in users:
            uid = u["id"]
            u_deals = d_agg.get(uid, {"total": 0, "won": 0, "open_count": 0})
            tot = u_deals["total"] or 0
            w = u_deals["won"] or 0
            rate = round((w / (tot or 1)) * 100, 1) if tot > 0 else 0.0

            team_breakdown.append({
                "user_id": uid,
                "name": u["name"],
                "role": u["role"],
                "initiatives": tot,
                "active": u_deals["open_count"] or 0,
                "secured": w,
                "tasks": t_agg.get(uid, 0),
                "touchpoints": tp_agg.get(uid, 0),
                "win_rate": rate
            })

        # 4-7. Channels, how partners were reached, contribution mix and the partnership list.
        # One pass over the partnerships the viewer may see (no per-type / per-source queries).
        from ..services import channel_service as chs
        from ..services import lookup_service as lk
        from ..services.partnership_service import as_list
        owner_sql = " WHERE d.owner_id = ?" if effective_owner else ""
        owner_params = (effective_owner,) if effective_owner else ()

        vocab = chs.channel_vocabulary(conn)
        tp_rows = conn.execute(
            "SELECT channel, COUNT(*) as count FROM touchpoints" + (" WHERE user_id = ?" if effective_owner else "") + " GROUP BY channel",
            owner_params).fetchall()
        # Only real conversations (Settings → Lists → Channel, plus meetings); internal entries such as
        # "Tracker update" / "Team update" / notes are timeline bookkeeping, not outreach.
        real = {v.lower(): v for v in vocab + ["Meeting"]}
        ch_counts = {}
        for r in tp_rows:
            for name in chs.split_channels(r["channel"], vocab + ["Meeting"]):
                if name.lower() in real:
                    key = real[name.lower()]
                    ch_counts[key] = ch_counts.get(key, 0) + (r["count"] or 0)
        channels = [{"channel": k, "count": v} for k, v in sorted(ch_counts.items(), key=lambda kv: -kv[1])]

        deal_rows = conn.execute("""
            SELECT d.id, d.title, d.pipeline_id, p.name as pipeline_name,
                   s.name as stage_name, s.color as stage_color, s.stage_type, s.master_group,
                   d.contribution_types, d.outreach_channel, d.lead_source,
                   c.name as company_name,
                   ct.first_name, ct.last_name, ct.source as contact_source,
                   u.name as owner_name,
                   d.closing_date, d.created_at
            FROM deals d
            LEFT JOIN pipelines p ON d.pipeline_id = p.id
            LEFT JOIN stages s ON d.stage_id = s.id
            LEFT JOIN companies c ON d.company_id = c.id
            LEFT JOIN contacts ct ON d.contact_id = ct.id
            LEFT JOIN users u ON d.owner_id = u.id
        """ + owner_sql + " ORDER BY d.created_at DESC", owner_params).fetchall()

        # How each partner was reached: the partnership's channel, else the channel noted on its contact
        reach, reach_known = {}, 0
        for d in deal_rows:
            names = chs.split_channels(d.get("outreach_channel"), vocab) or chs.split_channels(d.get("contact_source"), vocab)
            d["channels"] = names
            if names:
                reach_known += 1
            for n in names:
                reach[n] = reach.get(n, 0) + 1
        sources = [{"source": k, "count": v} for k, v in sorted(reach.items(), key=lambda kv: -kv[1])]

        # Contribution mix: per type, how many are being discussed vs onboarded, and what has arrived
        type_meta = {r["value"]: (r.get("meta") or {}) for r in lk.contribution_types(conn)}
        mix = {t: {"type": t, "unit": (m.get("unit") or ""), "discussing": 0, "onboarded": 0, "closed": 0,
                   "received_qty": 0, "received_amount": 0.0, "received_hours": 0.0, "records": 0}
               for t, m in type_meta.items()}
        not_specified = 0
        for d in deal_rows:
            types = as_list(d.get("contribution_types"))
            d["contribution_types"] = types
            if not types:
                not_specified += 1
            for t in types:
                row = mix.setdefault(t, {"type": t, "unit": "", "discussing": 0, "onboarded": 0, "closed": 0,
                                         "received_qty": 0, "received_amount": 0.0, "received_hours": 0.0, "records": 0})
                st = d.get("stage_type")
                if st == "won":
                    row["onboarded"] += 1
                elif st == "open":
                    row["discussing"] += 1
                else:
                    row["closed"] += 1
        contrib_rows = conn.execute(
            "SELECT cb.contribution_type, COALESCE(SUM(cb.quantity), 0) AS q, COALESCE(SUM(cb.amount), 0) AS a, "
            "COALESCE(SUM(cb.volunteer_hours), 0) AS h, COUNT(*) AS n FROM contributions cb JOIN deals d ON d.id = cb.deal_id"
            + owner_sql + " GROUP BY cb.contribution_type", owner_params).fetchall()
        for r in contrib_rows:
            t = r["contribution_type"] or "Other"
            row = mix.setdefault(t, {"type": t, "unit": "", "discussing": 0, "onboarded": 0, "closed": 0,
                                     "received_qty": 0, "received_amount": 0.0, "received_hours": 0.0, "records": 0})
            row["received_qty"] += int(r["q"] or 0)
            row["received_amount"] += float(r["a"] or 0)
            row["received_hours"] += float(r["h"] or 0)
            row["records"] += int(r["n"] or 0)
        contribution_mix = [r for r in mix.values() if r["discussing"] or r["onboarded"] or r["closed"] or r["records"]]
        contribution_mix.sort(key=lambda r: -(r["discussing"] + r["onboarded"] + r["closed"]))
        donation_types = [{"donation_type": r["type"], "count": r["discussing"] + r["onboarded"] + r["closed"]} for r in contribution_mix]
        if not_specified:
            donation_types.append({"donation_type": "Not specified yet", "count": not_specified})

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
            "sources": sources,
            "reach_known": reach_known,
            "reach_total": len(deal_rows),
            "donation_types": donation_types,
            "contribution_mix": contribution_mix,
            "contribution_not_specified": not_specified,
            "deals": [dict(d) for d in deal_rows]
        }


@router.get("/home")
def home_overview(x_user_id: Optional[str] = Header(default=None)):
    """
    'My day' / leadership overview (mirrors the Summary tab of the outreach sheet):
    upcoming meetings & deadlines, records needing leadership input, partners gone quiet,
    pipeline at a glance by master group, and contribution totals.
    """
    from datetime import date, timedelta
    from ..services import lookup_service as lk
    actor = resolve_scoped_actor(x_user_id)
    member_id = actor["id"] if (actor and actor["is_member"]) else None
    today = date.today().isoformat()
    owner_clause = " AND d.owner_id = ?" if member_id else ""
    owner_params = [member_id] if member_id else []
    with get_db() as conn:  # lists and settings come from the in-memory cache (usually no query)
        quiet_days = int(lk.get_setting(conn, "quiet_after_days", 14) or 14)
        groups_meta = lk.meta_payload(conn)["master_groups"]
        device_types = {r["value"] for r in lk.contribution_types(conn) if (r["meta"] or {}).get("unit") == "devices"}
    quiet_cutoff = (date.today() - timedelta(days=quiet_days)).isoformat()

    # The overview's queries are independent, so they run in parallel
    meetings, leadership, gone_quiet, groups, temps, contrib, by_owner = parallel_reads([
        (f"""
            SELECT t.id, t.deal_id, t.occurred_at, t.outcome, t.note, t.sama_side, t.their_side, c.name AS company_name, d.owner_id
            FROM touchpoints t JOIN deals d ON d.id = t.deal_id LEFT JOIN companies c ON c.id = d.company_id
            WHERE t.channel = 'Meeting' AND t.occurred_at >= ? AND (t.date_unknown IS NULL OR t.date_unknown = ?) {owner_clause}
            ORDER BY t.occurred_at ASC LIMIT 25
        """, [today, False] + owner_params),
        (f"""
            SELECT d.id, d.title, d.leadership_ask, d.owner_id, c.name AS company_name, s.name AS stage_name
            FROM deals d LEFT JOIN companies c ON c.id = d.company_id LEFT JOIN stages s ON s.id = d.stage_id
            WHERE d.needs_leadership = ? {owner_clause}
            ORDER BY c.name ASC
        """, [True] + owner_params),
        (f"""
            SELECT d.id, d.title, d.last_activity_at, d.next_step, d.owner_id, d.priority, c.name AS company_name, s.name AS stage_name
            FROM deals d LEFT JOIN companies c ON c.id = d.company_id JOIN stages s ON s.id = d.stage_id
            WHERE s.stage_type = 'open' AND (d.temperature = 'Gone quiet' OR (d.last_activity_at IS NOT NULL AND d.last_activity_at < ?)) {owner_clause}
            ORDER BY d.last_activity_at ASC LIMIT 30
        """, [quiet_cutoff] + owner_params),
        (f"""
            SELECT s.master_group, COUNT(d.id) AS n FROM deals d JOIN stages s ON s.id = d.stage_id WHERE 1=1 {owner_clause}
            GROUP BY s.master_group
        """, owner_params),
        (f"""
            SELECT d.temperature, COUNT(*) AS n FROM deals d JOIN stages s ON s.id = d.stage_id
            WHERE s.stage_type = 'open' {owner_clause} GROUP BY d.temperature
        """, owner_params),
        (f"""
            SELECT cb.contribution_type, cb.quantity, cb.amount, cb.volunteer_hours, cb.acknowledgement_sent
            FROM contributions cb JOIN deals d ON d.id = cb.deal_id WHERE 1=1 {owner_clause}
        """, owner_params),
        (f"""
            SELECT d.owner_id, s.master_group, d.temperature, COUNT(*) AS n
            FROM deals d JOIN stages s ON s.id = d.stage_id WHERE 1=1 {owner_clause}
            GROUP BY d.owner_id, s.master_group, d.temperature
        """, owner_params),
    ])

    gmap = {r["master_group"]: r["n"] for r in groups}
    devices = sum(int(r["quantity"] or 0) for r in contrib if r["contribution_type"] in device_types)
    funds = sum(float(r["amount"] or 0) for r in contrib)
    hours = sum(float(r["volunteer_hours"] or 0) for r in contrib)
    owners = {}
    for r in by_owner:
        o = owners.setdefault(r["owner_id"] or "unassigned", {"partners": 0, "hot": 0, "warm": 0, "waiting": 0, "live": 0})
        if r["master_group"] in (5, 6):
            o["partners"] += r["n"]
        if r["master_group"] in (2, 3, 4):
            o["live"] += r["n"]
            t = (r["temperature"] or "").lower()
            if t == "hot":
                o["hot"] += r["n"]
            elif t == "warm":
                o["warm"] += r["n"]
            elif t == "waiting on them":
                o["waiting"] += r["n"]
    return {
        "upcoming_meetings": meetings,
        "leadership_asks": leadership,
        "gone_quiet": gone_quiet,
        "pipeline_at_a_glance": [{**g, "count": gmap.get(g["group"], 0)} for g in groups_meta],
        "quiet_after_days": quiet_days,
        "temperature": {(r["temperature"] or "Not set"): r["n"] for r in temps},
        "impact": {"contributions": len(contrib), "devices": devices, "funds_inr": funds, "volunteer_hours": hours,
                   "pending_acknowledgements": sum(1 for r in contrib if not r["acknowledgement_sent"])},
        "by_owner": owners,
    }
