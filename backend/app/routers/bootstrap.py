"""
One call that returns everything the app needs to draw its first screen.

Before: the browser made ~12 separate calls after sign-in, each paying its own
network round trip (and, without pooling, its own database connection).
Now: one HTTP request; the pieces are read in parallel on pooled connections.
The individual endpoints still exist and are what this calls, so permissions
and filtering (e.g. Members only see their own records) are exactly the same.
"""
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

from fastapi import APIRouter, Header, HTTPException

from ..database import resolve_scoped_actor
from . import users, pipelines, deals, contacts, companies, activities, emails, contributions, reports

logger = logging.getLogger("sama.bootstrap")
router = APIRouter(prefix="/api", tags=["Bootstrap"])

_EXECUTOR = ThreadPoolExecutor(max_workers=8, thread_name_prefix="bootstrap")


def _products():
    from ..main import get_products  # defined in main.py
    return get_products()


@router.get("/bootstrap")
def bootstrap(include_meta: bool = True, x_user_id: Optional[str] = Header(default=None)):
    actor = resolve_scoped_actor(x_user_id)
    if not actor:
        raise HTTPException(status_code=401, detail="Sign in required")
    uid = actor["id"]

    # name -> (loader, required). Optional parts fall back to an empty value, as the UI did before.
    parts = {
        "users": (users.list_users, True),
        "pipelines": (pipelines.list_pipelines, True),
        "deals": (lambda: deals.list_deals(pipeline_id="master", owner_id="all", x_user_id=uid), True),
        "contacts": (lambda: contacts.list_contacts(search=None, owner_id="all", unreached=False, x_user_id=uid), True),
        "companies": (lambda: companies.list_companies(owner_id=None, x_user_id=uid), True),
        "tasks": (lambda: activities.list_tasks(status=None, owner_id=None, x_user_id=uid), True),
        "products": (_products, False),
        "emails": (lambda: emails.list_emails(deal_id=None, company_id=None, contact_id=None, thread_id=None,
                                              direction=None, unmatched=False, q=None, limit=150, x_user_id=uid), False),
        "email_account": (lambda: emails.get_connected_account(x_user_id=uid), False),
        "home": (lambda: reports.home_overview(x_user_id=uid), False),
    }
    if include_meta:
        parts["meta"] = (contributions.contribution_meta, False)

    fallback = {"products": [], "emails": [], "email_account": {"connected": False}, "home": None, "meta": None}
    started = time.time()
    futures = {name: _EXECUTOR.submit(fn) for name, (fn, _) in parts.items()}
    out = {}
    for name, fut in futures.items():
        try:
            out[name] = fut.result()
        except HTTPException:
            if parts[name][1]:
                raise
            out[name] = fallback.get(name)
        except Exception as e:
            if parts[name][1]:
                raise
            logger.warning(f"bootstrap: {name} unavailable: {e}")
            out[name] = fallback.get(name)
    out["server_ms"] = round(1000 * (time.time() - started))
    return out
