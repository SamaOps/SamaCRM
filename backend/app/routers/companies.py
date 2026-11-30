from fastapi import APIRouter, HTTPException
from typing import List, Optional
import json
from ..database import get_db
from ..models import CompanyCreate

router = APIRouter(prefix="/api/companies", tags=["Companies"])

@router.get("")
def list_companies():
    with get_db() as conn:
        companies = conn.execute("SELECT * FROM companies ORDER BY name ASC").fetchall()
        for co in companies:
            co["contacts_count"] = conn.execute("SELECT COUNT(*) as c FROM contacts WHERE company_id = ?", (co["id"],)).fetchone()["c"]
            deals = conn.execute("SELECT amount FROM deals WHERE company_id = ?", (co["id"],)).fetchall()
            co["deals_count"] = len(deals)
            co["pipeline_sum"] = sum(d["amount"] for d in deals)
        return companies

@router.post("")
def create_company(payload: CompanyCreate):
    with get_db() as conn:
        count = conn.execute("SELECT COUNT(*) as c FROM companies").fetchone()["c"]
        cid = f"c_{count + 1}"
        conn.execute("""
            INSERT INTO companies (id, name, website, industry, size, location, owner_id, tags)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, (cid, payload.name, payload.website, payload.industry, payload.size, payload.location, payload.owner_id, json.dumps(payload.tags)))
        return {"id": cid, "status": "created"}

@router.delete("/{company_id}")
def delete_company(company_id: str):
    with get_db() as conn:
        conn.execute("DELETE FROM companies WHERE id = ?", (company_id,))
        return {"id": company_id, "status": "deleted"}
