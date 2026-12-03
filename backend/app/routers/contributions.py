"""
Contributions ledger: every donation received (laptops, CSR funds, volunteering hours, grant tranche).
Recording the first contribution moves the record to "First contribution received";
recording a second moves it to "Repeat partner".
"""
from fastapi import APIRouter, HTTPException, Header
from typing import Optional
import uuid
from ..database import get_db, resolve_scoped_actor
from ..models import ContributionCreate, ContributionUpdate
from ..services import lookup_service as lk
from ..services.partnership_service import apply_contribution_milestone, normalize_types, as_list, donation_label
from .audits import record_audit
import json
from datetime import datetime, timezone

router = APIRouter(prefix="/api/contributions", tags=["Contributions"])


@router.get("/meta")
def contribution_meta():
    """Vocabulary for dropdowns, chips and colours. Read from the database (Settings → Lists)."""
    with get_db() as conn:
        return lk.meta_payload(conn)


@router.get("")
def list_contributions(deal_id: Optional[str] = None, company_id: Optional[str] = None, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        q = """
            SELECT cb.*, d.title AS deal_title, d.pipeline_id, d.owner_id, c.name AS company_name, u.name AS recorded_by_name
            FROM contributions cb
            JOIN deals d ON d.id = cb.deal_id
            LEFT JOIN companies c ON c.id = cb.company_id
            LEFT JOIN users u ON u.id = cb.recorded_by
            WHERE 1=1
        """
        params = []
        if deal_id:
            q += " AND cb.deal_id = ?"
            params.append(deal_id)
        if company_id:
            q += " AND cb.company_id = ?"
            params.append(company_id)
        if actor and actor["is_member"]:
            q += " AND d.owner_id = ?"
            params.append(actor["id"])
        q += " ORDER BY cb.received_on DESC, cb.created_at DESC"
        return conn.execute(q, params).fetchall()


def _validate(conn, payload_type: str, quantity, amount, hours):
    allowed = lk.values(conn, "contribution_type")
    if payload_type not in allowed:
        raise HTTPException(status_code=400, detail=f"Contribution type must be one of: {', '.join(allowed)}")
    for label, v in (("Quantity", quantity), ("Amount", amount), ("Volunteer hours", hours)):
        if v is not None and v < 0:
            raise HTTPException(status_code=400, detail=f"{label} cannot be negative")


@router.post("")
def create_contribution(payload: ContributionCreate, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        _validate(conn, payload.contribution_type, payload.quantity, payload.amount, payload.volunteer_hours)
        deal = conn.execute("SELECT id, title, company_id, owner_id, contribution_types FROM deals WHERE id = ?", (payload.deal_id,)).fetchone()
        if not deal:
            raise HTTPException(status_code=404, detail="Record not found")
        if actor and actor["is_member"] and deal.get("owner_id") not in (None, actor["id"]):
            raise HTTPException(status_code=403, detail="You can only record contributions on records you own")

        cid = f"cb_{uuid.uuid4().hex[:10]}"
        conn.execute("""
            INSERT INTO contributions (id, deal_id, company_id, contribution_type, description, quantity, amount,
                                       volunteer_hours, received_on, location, programme, acknowledgement_sent,
                                       receipt_ref, source, recorded_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Manual', ?)
        """, (cid, deal["id"], deal.get("company_id"), payload.contribution_type, payload.description, payload.quantity,
              payload.amount, payload.volunteer_hours, payload.received_on, payload.location, payload.programme,
              bool(payload.acknowledgement_sent), payload.receipt_ref, actor["id"] if actor else None))

        # Keep the record's contribution types in sync with what was actually received
        types = normalize_types(conn, as_list(deal.get("contribution_types")) + [payload.contribution_type])
        conn.execute("UPDATE deals SET contribution_types = ?, donation_type = ?, last_activity_at = ?, updated_at = ? WHERE id = ?",
                     (json.dumps(types), donation_label(types), payload.received_on,
                      datetime.now(timezone.utc).isoformat(timespec="seconds"), deal["id"]))

        # Timeline entry
        what = payload.contribution_type
        if payload.quantity:
            what += f": {payload.quantity} {lk.unit_for(conn, payload.contribution_type) or 'units'}"
        if payload.amount:
            what += f": ₹{payload.amount:,.0f}"
        if payload.volunteer_hours:
            what += f": {payload.volunteer_hours:g} volunteer hours"
        conn.execute("""
            INSERT INTO touchpoints (id, deal_id, channel, direction, outcome, note, user_id, occurred_at, source)
            VALUES (?, ?, 'Contribution', 'Received', 'Contribution received', ?, ?, ?, 'Manual')
        """, (f"tp_{uuid.uuid4().hex[:8]}", deal["id"], f"{what}\n{payload.description or ''}".strip(),
              actor["id"] if actor else None, f"{payload.received_on}T12:00:00+05:30"))

        # Reminder to send acknowledgement / 80G receipt
        if not payload.acknowledgement_sent:
            conn.execute("""
                INSERT INTO tasks (id, subject, due_at, priority, status, owner_id, related_type, related_id)
                VALUES (?, ?, ?, 'High', 'Pending', ?, 'deal', ?)
            """, (f"tsk_{uuid.uuid4().hex[:8]}", f"Send thank-you + acknowledgement / receipt to {deal['title']}"[:220],
                  payload.received_on, deal.get("owner_id") or (actor["id"] if actor else None), deal["id"]))

        moved = apply_contribution_milestone(conn, deal["id"])
        record_audit(conn, entity="deal", entity_id=deal["id"], action="Contribution recorded",
                     diff={"type": payload.contribution_type, "quantity": payload.quantity, "amount": payload.amount,
                           "hours": payload.volunteer_hours, "received_on": payload.received_on, **({"stage": moved} if moved else {})},
                     user_id=actor["id"] if actor else None)
        return {"id": cid, "status": "created", "stage_change": moved}


@router.patch("/{contribution_id}")
def update_contribution(contribution_id: str, payload: ContributionUpdate, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    updates = payload.dict(exclude_unset=True)
    with get_db() as conn:
        row = conn.execute("SELECT cb.*, d.owner_id FROM contributions cb JOIN deals d ON d.id = cb.deal_id WHERE cb.id = ?", (contribution_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Contribution not found")
        if actor and actor["is_member"] and row.get("owner_id") not in (None, actor["id"]):
            raise HTTPException(status_code=403, detail="Not allowed")
        _validate(conn, updates.get("contribution_type", row["contribution_type"]), updates.get("quantity"), updates.get("amount"), updates.get("volunteer_hours"))
        if "acknowledgement_sent" in updates:
            updates["acknowledgement_sent"] = bool(updates["acknowledgement_sent"])
        if not updates:
            return {"status": "no_change"}
        sets = ", ".join(f"{k} = ?" for k in updates)
        conn.execute(f"UPDATE contributions SET {sets} WHERE id = ?", list(updates.values()) + [contribution_id])
        record_audit(conn, entity="deal", entity_id=row["deal_id"], action="Contribution updated", diff=updates,
                     user_id=actor["id"] if actor else None)
        return {"id": contribution_id, "status": "updated"}


@router.delete("/{contribution_id}")
def delete_contribution(contribution_id: str, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        row = conn.execute("SELECT cb.*, d.owner_id FROM contributions cb JOIN deals d ON d.id = cb.deal_id WHERE cb.id = ?", (contribution_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Contribution not found")
        if actor and actor["is_member"] and row.get("owner_id") not in (None, actor["id"]):
            raise HTTPException(status_code=403, detail="Not allowed")
        conn.execute("DELETE FROM contributions WHERE id = ?", (contribution_id,))
        record_audit(conn, entity="deal", entity_id=row["deal_id"], action="Contribution deleted",
                     diff={"type": row["contribution_type"], "received_on": row["received_on"]},
                     user_id=actor["id"] if actor else None)
        return {"id": contribution_id, "status": "deleted"}


@router.get("/impact")
def impact_summary(pipeline_id: Optional[str] = None, x_user_id: Optional[str] = Header(default=None)):
    """Totals for the impact view: devices received, funds received, volunteer hours, by type / partner / month."""
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        q = """
            SELECT cb.contribution_type, cb.quantity, cb.amount, cb.volunteer_hours, cb.received_on,
                   cb.acknowledgement_sent, c.name AS company_name, d.pipeline_id, d.owner_id
            FROM contributions cb JOIN deals d ON d.id = cb.deal_id
            LEFT JOIN companies c ON c.id = cb.company_id WHERE 1=1
        """
        params = []
        if pipeline_id and pipeline_id != "master":
            q += " AND d.pipeline_id = ?"
            params.append(pipeline_id)
        if actor and actor["is_member"]:
            q += " AND d.owner_id = ?"
            params.append(actor["id"])
        rows = conn.execute(q, params).fetchall()
        device_types = {r["value"] for r in lk.contribution_types(conn) if (r["meta"] or {}).get("unit") == "devices"}

    def num(v):
        return float(v) if v is not None else 0.0

    by_type, by_partner, by_month = {}, {}, {}
    totals = {"contributions": 0, "devices": 0, "funds_inr": 0.0, "volunteer_hours": 0.0, "pending_acknowledgements": 0}
    for r in rows:
        totals["contributions"] += 1
        totals["devices"] += int(num(r["quantity"])) if r["contribution_type"] in device_types else 0
        totals["funds_inr"] += num(r["amount"])
        totals["volunteer_hours"] += num(r["volunteer_hours"])
        if not r.get("acknowledgement_sent"):
            totals["pending_acknowledgements"] += 1
        t = by_type.setdefault(r["contribution_type"], {"count": 0, "quantity": 0, "amount": 0.0, "hours": 0.0})
        t["count"] += 1
        t["quantity"] += int(num(r["quantity"]))
        t["amount"] += num(r["amount"])
        t["hours"] += num(r["volunteer_hours"])
        p = by_partner.setdefault(r.get("company_name") or "Unknown", {"count": 0, "devices": 0, "amount": 0.0})
        p["count"] += 1
        p["devices"] += int(num(r["quantity"])) if r["contribution_type"] in device_types else 0
        p["amount"] += num(r["amount"])
        month = (r.get("received_on") or "")[:7]
        if month:
            by_month[month] = by_month.get(month, 0) + 1
    return {
        "totals": totals,
        "by_type": by_type,
        "by_partner": sorted(({"name": k, **v} for k, v in by_partner.items()), key=lambda x: (-x["devices"], -x["amount"])),
        "by_month": dict(sorted(by_month.items())),
    }
