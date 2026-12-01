from fastapi import APIRouter, HTTPException, Header
from typing import List, Optional
import json
import uuid
from ..database import get_db, resolve_scoped_actor
from ..models import CompanyCreate

router = APIRouter(prefix="/api/companies", tags=["Companies"])

@router.get("")
def list_companies(owner_id: Optional[str] = None, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    effective_owner = actor["id"] if (actor and actor["is_member"]) else owner_id
    with get_db() as conn:
        if effective_owner and effective_owner != "all":
            companies = conn.execute("""
                SELECT * FROM companies
                WHERE owner_id = ?
                   OR id IN (SELECT company_id FROM deals WHERE owner_id = ? AND company_id IS NOT NULL)
                   OR id IN (SELECT company_id FROM contacts WHERE owner_id = ? AND company_id IS NOT NULL)
                ORDER BY name ASC
            """, (effective_owner, effective_owner, effective_owner)).fetchall()
            ct_rows = conn.execute("SELECT company_id, COUNT(*) as c FROM contacts WHERE company_id IS NOT NULL AND owner_id = ? GROUP BY company_id", (effective_owner,)).fetchall()
            dl_rows = conn.execute("SELECT company_id, COUNT(*) as c, COALESCE(SUM(amount), 0) as s FROM deals WHERE company_id IS NOT NULL AND owner_id = ? GROUP BY company_id", (effective_owner,)).fetchall()
        else:
            companies = conn.execute("SELECT * FROM companies ORDER BY name ASC").fetchall()
            ct_rows = conn.execute("SELECT company_id, COUNT(*) as c FROM contacts WHERE company_id IS NOT NULL GROUP BY company_id").fetchall()
            dl_rows = conn.execute("SELECT company_id, COUNT(*) as c, COALESCE(SUM(amount), 0) as s FROM deals WHERE company_id IS NOT NULL GROUP BY company_id").fetchall()

        ct_map = {r["company_id"]: r["c"] for r in ct_rows}
        dl_map = {r["company_id"]: (r["c"], r["s"]) for r in dl_rows}

        for co in companies:
            co["contacts_count"] = ct_map.get(co["id"], 0)
            dc, ds = dl_map.get(co["id"], (0, 0))
            co["deals_count"] = dc
            co["pipeline_sum"] = ds
        return companies

@router.post("")
def create_company(payload: CompanyCreate, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    effective_owner = actor["id"] if (actor and actor["is_member"]) else (payload.owner_id or (actor["id"] if actor else None))
    with get_db() as conn:
        cid = f"c_{uuid.uuid4().hex[:6]}"
        conn.execute("""
            INSERT INTO companies (id, name, website, industry, size, location, owner_id, tags)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, (cid, payload.name, payload.website, payload.industry, payload.size, payload.location, effective_owner, json.dumps(payload.tags)))
        return {"id": cid, "status": "created"}

@router.delete("/{company_id}")
def delete_company(company_id: str):
    with get_db() as conn:
        conn.execute("DELETE FROM companies WHERE id = ?", (company_id,))
        return {"id": company_id, "status": "deleted"}
