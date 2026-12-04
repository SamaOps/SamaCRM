from fastapi import APIRouter, HTTPException, Header
from typing import List, Optional
import json
import uuid
from ..database import get_db, resolve_scoped_actor
from ..models import CompanyCreate, CompanyPatch
from .audits import record_audit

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
    from ..services.record_rules import find_company
    name = " ".join((payload.name or "").split())
    if not name:
        raise HTTPException(status_code=400, detail="Organisation name is required")
    with get_db() as conn:
        dup = find_company(conn, name)
        if dup:
            raise HTTPException(status_code=409, detail=f"An organisation called '{dup['name']}' already exists")
        cid = f"c_{uuid.uuid4().hex[:8]}"
        conn.execute("""
            INSERT INTO companies (id, name, website, industry, size, location, owner_id, tags)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, (cid, name, payload.website, payload.industry, payload.size, payload.location, effective_owner, json.dumps(payload.tags)))
        return {"id": cid, "status": "created"}

@router.patch("/{company_id}")
def update_company(company_id: str, payload: CompanyPatch, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    updates = payload.dict(exclude_unset=True)
    with get_db() as conn:
        co = conn.execute("SELECT * FROM companies WHERE id = ?", (company_id,)).fetchone()
        if not co:
            raise HTTPException(status_code=404, detail="Organisation not found")
        if actor and actor["is_member"]:
            mine = co.get("owner_id") == actor["id"] or conn.execute("SELECT id FROM deals WHERE company_id = ? AND owner_id = ?", (company_id, actor["id"])).fetchone()
            if not mine:
                raise HTTPException(status_code=403, detail="You can only edit organisations you work with")
            updates.pop("owner_id", None)
        if "name" in updates and not (updates["name"] or "").strip():
            raise HTTPException(status_code=400, detail="Name is required")
        if "name" in updates:
            from ..services.record_rules import find_company
            updates["name"] = " ".join(updates["name"].split())
            dup = find_company(conn, updates["name"])
            if dup and dup["id"] != company_id:
                raise HTTPException(status_code=409, detail=f"An organisation called '{dup['name']}' already exists")
        if not updates:
            return {"status": "no_change"}
        conn.execute(f"UPDATE companies SET {', '.join(k + ' = ?' for k in updates)} WHERE id = ?", list(updates.values()) + [company_id])
        record_audit(conn, entity="company", entity_id=company_id, action="Organisation updated", diff=updates, user_id=actor["id"] if actor else None)
        return {"id": company_id, "status": "updated"}


@router.delete("/{company_id}")
def delete_company(company_id: str, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    if not actor or actor["role"] != "Admin":
        raise HTTPException(status_code=403, detail="Only admins can delete organisations")
    with get_db() as conn:
        n = conn.execute("SELECT COUNT(*) AS n FROM deals WHERE company_id = ?", (company_id,)).fetchone()["n"]
        if n:
            raise HTTPException(status_code=400, detail=f"This organisation has {n} partnership record(s). Delete those first.")
        conn.execute("DELETE FROM companies WHERE id = ?", (company_id,))
        record_audit(conn, entity="company", entity_id=company_id, action="Organisation deleted", diff={}, user_id=actor["id"])
        return {"id": company_id, "status": "deleted"}
