from fastapi import APIRouter, HTTPException
from typing import List, Optional
import json
from ..database import get_db
from ..models import DealCreate, DealUpdate

router = APIRouter(prefix="/api/deals", tags=["Deals"])

@router.get("")
def list_deals(pipeline_id: Optional[str] = None, owner_id: Optional[str] = None):
    with get_db() as conn:
        query = """
            SELECT d.*, c.name as company_name, ct.first_name, ct.last_name, s.name as stage_name, s.color as stage_color
            FROM deals d
            LEFT JOIN companies c ON d.company_id = c.id
            LEFT JOIN contacts ct ON d.contact_id = ct.id
            LEFT JOIN stages s ON d.stage_id = s.id
            WHERE 1=1
        """
        params = []
        if pipeline_id and pipeline_id != "master":
            query += " AND d.pipeline_id = ?"
            params.append(pipeline_id)
        if owner_id and owner_id != "all":
            query += " AND d.owner_id = ?"
            params.append(owner_id)
        query += " ORDER BY d.closing_date ASC"
        return conn.execute(query, params).fetchall()

@router.get("/{deal_id}")
def get_deal(deal_id: str):
    with get_db() as conn:
        deal = conn.execute("""
            SELECT d.*, c.name as company_name, ct.first_name, ct.last_name, ct.email as contact_email, ct.phone as contact_phone
            FROM deals d
            LEFT JOIN companies c ON d.company_id = c.id
            LEFT JOIN contacts ct ON d.contact_id = ct.id
            WHERE d.id = ?
        """, (deal_id,)).fetchone()
        if not deal:
            raise HTTPException(status_code=404, detail="Deal not found")
        return deal

@router.post("")
def create_deal(payload: DealCreate):
    with get_db() as conn:
        count = conn.execute("SELECT COUNT(*) as c FROM deals").fetchone()["c"]
        deal_id = f"d_{count + 1}"
        conn.execute("""
            INSERT INTO deals (id, title, contact_id, company_id, pipeline_id, stage_id, amount, currency, probability, closing_date, owner_id, source, tags)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            deal_id, payload.title, payload.contact_id, payload.company_id,
            payload.pipeline_id, payload.stage_id, payload.amount, payload.currency,
            payload.probability, payload.closing_date, payload.owner_id, payload.source,
            json.dumps(payload.tags)
        ))
        return {"id": deal_id, "status": "created"}

@router.patch("/{deal_id}")
def update_deal(deal_id: str, payload: DealUpdate):
    with get_db() as conn:
        fields = []
        params = []
        for k, v in payload.dict(exclude_unset=True).items():
            if k == "tags":
                v = json.dumps(v)
            fields.append(f"{k} = ?")
            params.append(v)
        if not fields:
            return {"status": "no_change"}
        params.append(deal_id)
        conn.execute(f"UPDATE deals SET {', '.join(fields)} WHERE id = ?", params)
        return {"id": deal_id, "status": "updated"}

@router.delete("/{deal_id}")
def delete_deal(deal_id: str):
    with get_db() as conn:
        conn.execute("DELETE FROM deals WHERE id = ?", (deal_id,))
        return {"id": deal_id, "status": "deleted"}
