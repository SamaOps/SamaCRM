"""
Reports → Analytics: one date-aware, filterable view of outreach and partnership performance.

GET /api/reports/analytics?date_from=YYYY-MM-DD&date_to=YYYY-MM-DD&pipeline_id=<id|all>&owner_id=<id|all>

Every number is computed from the records the viewer may see (Members: their own), filtered by
pipeline and owner. Period figures are compared with the previous period of the same length.
Lists (stages, channels, contribution types, units) come from the database, nothing is hard-coded.

Definitions (also shown in the UI):
- Started: a record's first contact date (from the sheet or CRM), else the date it was created.
- Conversation: a logged email, call, LinkedIn/WhatsApp message or first outreach (not internal
  notes, tracker/team updates or contribution entries). Meetings are counted separately.
- Meeting held: a meeting dated on/before today and not marked Planned / Cancelled / Upcoming / Deadline.
- Partner onboarded: the date of the first recorded contribution; for onboarded records without one,
  the onboarding date entered when the record was moved (if it is not in the future).
"""
import statistics
from collections import defaultdict
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Header, HTTPException

from ..database import get_db, parallel_reads, resolve_scoped_actor
from ..services import lookup_service as lk
from ..services import channel_service as chs
from ..services.partnership_service import as_list

router = APIRouter(prefix="/api/reports", tags=["Reports"])

NOT_CONVERSATION = {"tracker update", "team update", "note", "contribution", "meeting"}
NOT_HELD = {"planned", "upcoming", "cancelled", "canceled", "deadline"}


def _d(v) -> Optional[date]:
    if not v:
        return None
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, date):
        return v
    try:
        return date.fromisoformat(str(v)[:10])
    except ValueError:
        return None


def _bucketer(start: date, end: date):
    """Daily up to a month, weekly up to ~7 months, otherwise monthly."""
    span = (end - start).days + 1
    if span <= 31:
        return "day", (lambda x: x), (lambda x: x + timedelta(days=1))
    if span <= 210:
        return "week", (lambda x: x - timedelta(days=x.weekday())), (lambda x: x + timedelta(days=7))

    def next_month(x):
        return date(x.year + (x.month == 12), x.month % 12 + 1, 1)
    return "month", (lambda x: date(x.year, x.month, 1)), next_month


def _pct_change(cur: float, prev: Optional[float]):
    if prev is None:
        return None
    if prev == 0:
        return None  # nothing to compare against; the UI shows "new" or "no change"
    return round((cur - prev) * 100.0 / prev, 1)


@router.get("/analytics")
def analytics(date_from: Optional[str] = None, date_to: Optional[str] = None,
              pipeline_id: Optional[str] = None, owner_id: Optional[str] = None,
              x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    if not actor:
        raise HTTPException(status_code=401, detail="Sign in required")
    today = date.today()
    owner = actor["id"] if actor["is_member"] else (owner_id if owner_id and owner_id != "all" else None)
    pipe = pipeline_id if pipeline_id and pipeline_id not in ("all", "master") else None

    with get_db() as conn:
        pipelines = conn.execute("SELECT id, name, color FROM pipelines ORDER BY sort_order, created_at").fetchall()
        if pipe and pipe not in {p["id"] for p in pipelines}:
            raise HTTPException(status_code=404, detail="Pipeline not found")
        stages = {s["id"]: s for s in conn.execute("SELECT * FROM stages").fetchall()}
        users = {u["id"]: u for u in conn.execute("SELECT id, name, role FROM users").fetchall()}
        groups = {g["group"]: g for g in lk.meta_payload(conn)["master_groups"]}
        type_meta = {r["value"]: (r.get("meta") or {}) for r in lk.contribution_types(conn)}
        vocab = chs.channel_vocabulary(conn)

    where, params = ["1=1"], []
    if pipe:
        where.append("d.pipeline_id = ?")
        params.append(pipe)
    if owner:
        where.append("d.owner_id = ?")
        params.append(owner)
    scope = " AND ".join(where)
    deals, tps, contribs, tasks = parallel_reads([
        (f"""SELECT d.id, d.title, d.pipeline_id, d.stage_id, d.owner_id, d.created_at, d.first_contact_at,
                    d.last_activity_at, d.next_step, d.next_step_due, d.closing_date, d.temperature, d.contribution_types,
                    d.outreach_channel, d.lost_reason, d.needs_leadership, d.updated_at, d.imported_at, c.name AS company_name,
                    ct.source AS contact_source
             FROM deals d LEFT JOIN companies c ON c.id = d.company_id LEFT JOIN contacts ct ON ct.id = d.contact_id
             WHERE {scope}""", params),
        (f"""SELECT t.deal_id, t.channel, t.outcome, t.direction, t.occurred_at, t.user_id, t.date_unknown
             FROM touchpoints t JOIN deals d ON d.id = t.deal_id WHERE {scope}""", params),
        (f"""SELECT cb.deal_id, cb.contribution_type, cb.quantity, cb.amount, cb.volunteer_hours, cb.received_on
             FROM contributions cb JOIN deals d ON d.id = cb.deal_id WHERE {scope}""", params),
        (f"""SELECT t.related_id, t.due_at, t.status, t.owner_id FROM tasks t
             JOIN deals d ON d.id = t.related_id AND t.related_type = 'deal' WHERE {scope} AND t.status = 'Pending'""", params),
    ])

    # Entries whose source gave no date (e.g. sheet meetings without one) stay on their records but are
    # left out of everything date-based here, rather than counted on a made-up day.
    undated_meetings = 0
    for t in tps:
        if t.get("date_unknown"):
            t["occurred_at"] = None
            undated_meetings += t.get("channel") == "Meeting"

    # ---- Period -----------------------------------------------------------------------------
    first_tp = {}
    for t in tps:
        when = _d(t["occurred_at"])
        if when and (t["deal_id"] not in first_tp or when < first_tp[t["deal_id"]]):
            first_tp[t["deal_id"]] = when

    def started(d):
        """First contact date; else the first logged activity; else the day it was created in the CRM.
        Imported records keep no 'created' date of their own (that would be the import day), so a record
        imported without any date is left undated rather than counted as new on the import day."""
        return (_d(d.get("first_contact_at")) or first_tp.get(d["id"])
                or (None if d.get("imported_at") else _d(d.get("created_at"))))

    all_dates = [x for x in ([started(d) for d in deals] + [_d(t["occurred_at"]) for t in tps]
                             + [_d(c["received_on"]) for c in contribs]) if x]
    end = _d(date_to) or today
    start = _d(date_from) or (min(all_dates) if all_dates else end)
    if start > end:
        start, end = end, start
    all_time = not date_from
    span = (end - start).days + 1
    prev_start, prev_end = (None, None) if all_time else (start - timedelta(days=span), start - timedelta(days=1))

    def in_range(x, a, b):
        return x is not None and a <= x <= b

    # ---- Per-record facts -------------------------------------------------------------------
    by_deal_tps = defaultdict(list)
    for t in tps:
        by_deal_tps[t["deal_id"]].append(t)
    by_deal_contrib = defaultdict(list)
    for c in contribs:
        by_deal_contrib[c["deal_id"]].append(c)

    def is_conversation(t):
        return (t.get("channel") or "").strip().lower() not in NOT_CONVERSATION

    def is_meeting_held(t):
        when = _d(t["occurred_at"])
        return (t.get("channel") == "Meeting" and when is not None and when <= today
                and (t.get("outcome") or "").strip().lower() not in NOT_HELD)

    def stage_of(d):
        return stages.get(d["stage_id"]) or {}

    def group_of(d):
        return stage_of(d).get("master_group") or 0

    def onboarded_on(d):
        st = stage_of(d)
        if st.get("stage_type") != "won":
            return None
        dates = sorted(x for x in (_d(c["received_on"]) for c in by_deal_contrib[d["id"]]) if x)
        if dates:
            return dates[0]
        # Onboarded in the CRM: the date entered when it was moved. An imported record that the team has not
        # changed since the import has no onboarding date (the sheet's date there is a next-step date).
        if d.get("imported_at") and str(d.get("updated_at") or "") <= str(d.get("imported_at") or ""):
            return None
        cd = _d(d.get("closing_date"))
        return cd if cd and cd <= today else None

    def period_figures(a, b):
        f = {"new_prospects": 0, "conversations": 0, "meetings": 0, "partners_onboarded": 0,
             "contributions": 0, "devices": 0, "funds": 0.0, "hours": 0.0}
        if a is None:
            return None
        for d in deals:
            if in_range(started(d), a, b):
                f["new_prospects"] += 1
            if in_range(onboarded_on(d), a, b):
                f["partners_onboarded"] += 1
        for t in tps:
            when = _d(t["occurred_at"])
            if not in_range(when, a, b):
                continue
            if is_meeting_held(t):
                f["meetings"] += 1
            elif is_conversation(t):
                f["conversations"] += 1
        for c in contribs:
            if in_range(_d(c["received_on"]), a, b):
                f["contributions"] += 1
                unit = (type_meta.get(c["contribution_type"]) or {}).get("unit")
                if unit == "devices":
                    f["devices"] += int(c["quantity"] or 0)
                f["funds"] += float(c["amount"] or 0)
                f["hours"] += float(c["volunteer_hours"] or 0)
        return f

    cur = period_figures(start, end)
    prev = period_figures(prev_start, prev_end) if not all_time else None
    kpis = {k: {"value": v, "previous": (prev or {}).get(k) if prev else None,
                "change_pct": _pct_change(v, prev.get(k)) if prev else None} for k, v in cur.items()}
    active = [d for d in deals if stage_of(d).get("stage_type") == "open"]
    kpis["active_pipeline"] = {"value": len(active), "previous": None, "change_pct": None}
    kpis["partners_total"] = {"value": sum(1 for d in deals if group_of(d) in (5, 6)), "previous": None, "change_pct": None}

    # ---- Trend ------------------------------------------------------------------------------
    unit, floor, step = _bucketer(start, end)
    buckets, x = [], floor(start)
    while x <= end and len(buckets) < 400:
        buckets.append(x)
        x = step(x)
    idx = {b: i for i, b in enumerate(buckets)}
    series = {k: [0] * len(buckets) for k in ("conversations", "meetings", "new_prospects", "contributions")}

    def add(key, when):
        if in_range(when, start, end):
            i = idx.get(floor(when))
            if i is not None:
                series[key][i] += 1
    for t in tps:
        when = _d(t["occurred_at"])
        if is_meeting_held(t):
            add("meetings", when)
        elif is_conversation(t):
            add("conversations", when)
    for d in deals:
        add("new_prospects", started(d))
    for c in contribs:
        add("contributions", _d(c["received_on"]))
    trend = {"unit": unit, "labels": [b.isoformat() for b in buckets], "series": series}

    # ---- Conversion funnel (records started in the period, by furthest board column reached) --
    cohort = [d for d in deals if in_range(started(d), start, end)]
    steps = [g for g in sorted(groups) if g <= 6]
    closed = [d for d in cohort if group_of(d) >= 7 or stage_of(d).get("stage_type") in ("lost", "parked")]
    progressing = [d for d in cohort if d not in closed]
    funnel = []
    for g in steps:
        n = sum(1 for d in progressing if group_of(d) >= g) + (len(closed) if g == steps[0] else 0)
        funnel.append({"group": g, "name": groups[g]["name"], "count": n})
    for i, s in enumerate(funnel):
        s["from_previous_pct"] = None if i == 0 else (round(s["count"] * 100.0 / funnel[i - 1]["count"], 1) if funnel[i - 1]["count"] else None)
        s["of_started_pct"] = round(s["count"] * 100.0 / funnel[0]["count"], 1) if funnel and funnel[0]["count"] else None
    funnel_meta = {"started": len(cohort), "closed_or_not_now": len(closed)}

    # ---- Pipeline health (today, active records) ---------------------------------------------
    quiet_days = 14
    with get_db() as conn:
        quiet_days = int(lk.get_setting(conn, "quiet_after_days", 14) or 14)
    ages = {"0-7 days": 0, "8-14 days": 0, "15-30 days": 0, "31+ days": 0, "No activity yet": 0}
    for d in active:
        la = _d(d.get("last_activity_at"))
        if not la:
            ages["No activity yet"] += 1
            continue
        days = (today - la).days
        ages["0-7 days" if days <= 7 else "8-14 days" if days <= 14 else "15-30 days" if days <= 30 else "31+ days"] += 1
    overdue_next = [d for d in active if _d(d.get("next_step_due")) and _d(d["next_step_due"]) < today]
    overdue_tasks = [t for t in tasks if _d(t["due_at"]) and _d(t["due_at"]) < today]
    gone_quiet = [d for d in active if (d.get("temperature") == "Gone quiet")
                  or (_d(d.get("last_activity_at")) and (today - _d(d["last_activity_at"])).days > quiet_days)]
    health = {
        "active": len(active),
        "last_activity_age": [{"label": k, "count": v} for k, v in ages.items()],
        "overdue_next_steps": len(overdue_next),
        "overdue_tasks": len(overdue_tasks),
        "gone_quiet": len(gone_quiet),
        "quiet_after_days": quiet_days,
        "leadership_asks": sum(1 for d in active if d.get("needs_leadership")),
        "hot": sum(1 for d in active if d.get("temperature") == "Hot"),
        "warm": sum(1 for d in active if d.get("temperature") == "Warm"),
    }

    # ---- Team (period) -------------------------------------------------------------------------
    team = defaultdict(lambda: {"active": 0, "new_prospects": 0, "conversations": 0, "meetings": 0,
                                "partners_onboarded": 0, "overdue_tasks": 0, "gone_quiet": 0})
    deal_owner = {d["id"]: d.get("owner_id") for d in deals}
    for d in deals:
        o = d.get("owner_id") or "_none"
        if stage_of(d).get("stage_type") == "open":
            team[o]["active"] += 1
        if in_range(started(d), start, end):
            team[o]["new_prospects"] += 1
        if in_range(onboarded_on(d), start, end):
            team[o]["partners_onboarded"] += 1
    for d in gone_quiet:
        team[d.get("owner_id") or "_none"]["gone_quiet"] += 1
    for t in tps:
        if not in_range(_d(t["occurred_at"]), start, end):
            continue
        o = deal_owner.get(t["deal_id"]) or "_none"
        if is_meeting_held(t):
            team[o]["meetings"] += 1
        elif is_conversation(t):
            team[o]["conversations"] += 1
    for t in overdue_tasks:
        team[t.get("owner_id") or deal_owner.get(t["related_id"]) or "_none"]["overdue_tasks"] += 1
    team_rows = [{"user_id": uid, "name": (users.get(uid) or {}).get("name") or "To confirm", **v} for uid, v in team.items()]
    team_rows.sort(key=lambda r: (-(r["conversations"] + r["meetings"]), r["name"]))

    # ---- Channels (period) and how partners were reached (records started in period) ---------
    ch = defaultdict(int)
    for t in tps:
        if in_range(_d(t["occurred_at"]), start, end) and (is_conversation(t) or is_meeting_held(t)):
            names = chs.split_channels(t.get("channel"), vocab + ["Meeting"]) or [t.get("channel") or "Other"]
            for n in names:
                ch["First outreach (sheet)" if n == "Outreach" else n] += 1
    channels = [{"channel": k, "count": v} for k, v in sorted(ch.items(), key=lambda kv: -kv[1])]
    reach, reach_known = defaultdict(int), 0
    for d in cohort:
        names = chs.split_channels(d.get("outreach_channel"), vocab) or chs.split_channels(d.get("contact_source"), vocab)
        if names:
            reach_known += 1
        for n in names:
            reach[n] += 1
    reach_rows = [{"channel": k, "count": v} for k, v in sorted(reach.items(), key=lambda kv: -kv[1])]

    # ---- Contribution mix (records now, received in the period) ------------------------------
    mix: Dict[str, Dict[str, Any]] = {}

    def mrow(t):
        return mix.setdefault(t, {"type": t, "unit": (type_meta.get(t) or {}).get("unit") or "", "active": 0,
                                  "onboarded": 0, "closed": 0, "received_qty": 0, "received_amount": 0.0,
                                  "received_hours": 0.0, "received_count": 0})
    not_specified = 0
    for d in deals:
        types = as_list(d.get("contribution_types"))
        if not types:
            not_specified += 1
        st = stage_of(d).get("stage_type")
        for t in types:
            r = mrow(t)
            r["onboarded" if st == "won" else "active" if st == "open" else "closed"] += 1
    for c in contribs:
        if in_range(_d(c["received_on"]), start, end):
            r = mrow(c["contribution_type"] or "Other")
            r["received_qty"] += int(c["quantity"] or 0)
            r["received_amount"] += float(c["amount"] or 0)
            r["received_hours"] += float(c["volunteer_hours"] or 0)
            r["received_count"] += 1
    mix_rows = sorted(mix.values(), key=lambda r: -(r["active"] + r["onboarded"] + r["closed"]))

    # ---- Why records close (closed / not now, by reason) --------------------------------------
    reasons = defaultdict(lambda: {"count": 0, "closed": 0, "not_now": 0})
    for d in deals:
        st = stage_of(d).get("stage_type")
        if st not in ("lost", "parked"):
            continue
        key = (d.get("lost_reason") or "No reason recorded").strip()
        reasons[key]["count"] += 1
        reasons[key]["closed" if st == "lost" else "not_now"] += 1
    reason_rows = [{"reason": k, **v} for k, v in sorted(reasons.items(), key=lambda kv: -kv[1]["count"])]

    # ---- Speed: days from first contact to first contribution ---------------------------------
    durations = []
    for d in deals:
        ob, st = onboarded_on(d), started(d)
        if ob and st and ob >= st and by_deal_contrib[d["id"]]:
            durations.append((ob - st).days)
    speed = {"partners_measured": len(durations),
             "avg_days": round(sum(durations) / len(durations), 1) if durations else None,
             "median_days": statistics.median(durations) if durations else None}

    # ---- Most active records in the period -----------------------------------------------------
    activity = []
    for d in deals:
        conv = sum(1 for t in by_deal_tps[d["id"]] if in_range(_d(t["occurred_at"]), start, end) and is_conversation(t))
        meet = sum(1 for t in by_deal_tps[d["id"]] if in_range(_d(t["occurred_at"]), start, end) and is_meeting_held(t))
        d["_conv"], d["_meet"] = conv, meet
        if conv or meet:
            activity.append(d)
    activity.sort(key=lambda d: (-(d["_meet"] * 2 + d["_conv"]), d.get("company_name") or ""))
    top_active = [{"id": d["id"], "name": d.get("company_name") or d["title"], "conversations": d["_conv"],
                   "meetings": d["_meet"], "stage": stage_of(d).get("name"), "owner": (users.get(d.get("owner_id")) or {}).get("name")}
                  for d in activity[:8]]

    # ---- Record list (for the table) -----------------------------------------------------------
    records = []
    for d in deals:
        st = stage_of(d)
        records.append({
            "id": d["id"], "title": d["title"], "company_name": d.get("company_name"),
            "pipeline_id": d["pipeline_id"], "stage_name": st.get("name"), "stage_color": st.get("color"),
            "stage_type": st.get("stage_type"), "owner_name": (users.get(d.get("owner_id")) or {}).get("name"),
            "contribution_types": as_list(d.get("contribution_types")), "temperature": d.get("temperature"),
            "started": started(d).isoformat() if started(d) else None,
            "last_activity": _d(d.get("last_activity_at")).isoformat() if _d(d.get("last_activity_at")) else None,
            "next_step_due": d.get("next_step_due"),
            "conversations_in_period": d.get("_conv", 0), "meetings_in_period": d.get("_meet", 0),
        })

    return {
        "period": {"from": start.isoformat(), "to": end.isoformat(), "days": span, "all_time": all_time,
                   "previous_from": prev_start.isoformat() if prev_start else None,
                   "previous_to": prev_end.isoformat() if prev_end else None},
        "filters": {"pipeline_id": pipe or "all", "owner_id": owner or "all", "member_scope": actor["is_member"]},
        "kpis": kpis, "trend": trend, "funnel": funnel, "funnel_meta": funnel_meta, "health": health,
        "team": team_rows, "channels": channels, "reach": reach_rows,
        "reach_meta": {"started": len(cohort), "known": reach_known},
        "contribution_mix": mix_rows, "contribution_not_specified": not_specified, "undated_meetings": undated_meetings,
        "reasons": reason_rows, "speed": speed, "top_active": top_active, "records": records,
        "pipelines": [dict(p) for p in pipelines],
    }
