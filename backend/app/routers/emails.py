from fastapi import APIRouter, HTTPException, Header
from pydantic import BaseModel
from typing import Any, Dict, List, Optional
import json
import uuid
from ..security import encrypt_secret
from ..database import get_db, resolve_scoped_actor
from .audits import record_audit
from ..services.email_service import (
    FREE_EMAIL_DOMAINS,
    extract_all_addrs,
    extract_email_addr,
    maybe_auto_sync_emails_in_background,
    send_email_via_smtp,
    sync_imap_for_account,
    upsert_email_record,
)

router = APIRouter(prefix="/api/emails", tags=["Emails"])


class EmailAccountConnect(BaseModel):
    email_address: str
    display_name: Optional[str] = None
    provider: Optional[str] = "gmail"
    imap_host: Optional[str] = "imap.gmail.com"
    imap_port: Optional[int] = 993
    smtp_host: Optional[str] = "smtp.gmail.com"
    smtp_port: Optional[int] = 465
    app_password: Optional[str] = None


class InlineAttachmentItem(BaseModel):
    file_name: str
    mime_type: Optional[str] = "application/octet-stream"
    content_b64: str


class EmailSendRequest(BaseModel):
    to_emails: List[str]
    cc_emails: Optional[List[str]] = []
    subject: str
    body_text: str
    in_reply_to: Optional[str] = None
    thread_id: Optional[str] = None
    deal_id: Optional[str] = None
    company_id: Optional[str] = None
    contact_id: Optional[str] = None
    attachment_doc_ids: Optional[List[str]] = []
    inline_attachments: Optional[List[InlineAttachmentItem]] = []
    delivery_mode: Optional[str] = "auto"  # 'auto' (SMTP if connected else log_only), 'smtp', 'log_only'


class EmailLinkUpdate(BaseModel):
    deal_id: Optional[str] = None
    company_id: Optional[str] = None
    contact_id: Optional[str] = None
    is_read: Optional[bool] = None


class InboundWebhookPayload(BaseModel):
    from_email: Optional[str] = None
    sender: Optional[str] = None
    from_name: Optional[str] = None
    to: Optional[Any] = None
    cc: Optional[Any] = None
    subject: Optional[str] = "(no subject)"
    text: Optional[str] = None
    body_text: Optional[str] = None
    html: Optional[str] = None
    body_html: Optional[str] = None
    message_id: Optional[str] = None
    in_reply_to: Optional[str] = None
    sent_at: Optional[str] = None
    # Nested shape (e.g. Resend / custom bridge)
    data: Optional[Dict[str, Any]] = None


def _parse_json_list(val) -> List[str]:
    if not val:
        return []
    if isinstance(val, list):
        return val
    try:
        parsed = json.loads(val)
        return parsed if isinstance(parsed, list) else [str(parsed)]
    except Exception:
        return [s.strip() for s in str(val).split(",") if s.strip()]


@router.get("")
def list_emails(
    deal_id: Optional[str] = None,
    company_id: Optional[str] = None,
    contact_id: Optional[str] = None,
    thread_id: Optional[str] = None,
    direction: Optional[str] = None,
    unmatched: bool = False,
    q: Optional[str] = None,
    limit: int = 120,
    x_user_id: Optional[str] = Header(default=None, alias="X-User-Id"),
):
    actor = resolve_scoped_actor(x_user_id)
    maybe_auto_sync_emails_in_background(actor["id"] if actor else None)
    with get_db() as conn:
        query = """
            SELECT e.*,
                   u.name AS owner_name,
                   co.name AS company_name,
                   dl.title AS deal_title,
                   ct.first_name || ' ' || COALESCE(ct.last_name, '') AS contact_name
            FROM emails e
            LEFT JOIN users u ON e.owner_id = u.id
            LEFT JOIN companies co ON e.company_id = co.id
            LEFT JOIN deals dl ON e.deal_id = dl.id
            LEFT JOIN contacts ct ON e.contact_id = ct.id
            WHERE 1=1
        """
        params: List[Any] = []
        if actor and actor["is_member"]:
            uid = actor["id"]
            query += """
                AND (
                    e.owner_id = ?
                    OR dl.owner_id = ?
                    OR co.owner_id = ?
                    OR ct.owner_id = ?
                )
            """
            params.extend([uid, uid, uid, uid])

        if deal_id:
            query += " AND e.deal_id = ?"
            params.append(deal_id)
        if company_id:
            query += " AND e.company_id = ?"
            params.append(company_id)
        if contact_id:
            query += " AND e.contact_id = ?"
            params.append(contact_id)
        if thread_id:
            query += " AND e.thread_id = ?"
            params.append(thread_id)
        if direction:
            query += " AND e.direction = ?"
            params.append(direction)
        if unmatched:
            query += " AND e.contact_id IS NULL AND e.company_id IS NULL"
        if q:
            like = f"%{q}%"
            query += " AND (e.subject LIKE ? OR e.from_email LIKE ? OR e.from_name LIKE ? OR e.snippet LIKE ? OR e.body_text LIKE ?)"
            params.extend([like, like, like, like, like])

        query += " ORDER BY e.sent_at DESC LIMIT ?"
        params.append(min(max(limit, 1), 300))

        rows = conn.execute(query, params).fetchall()
        result = []
        for r in rows:
            d = dict(r)
            d["to_emails"] = _parse_json_list(d.get("to_emails"))
            d["cc_emails"] = _parse_json_list(d.get("cc_emails"))
            result.append(d)
        return result


@router.get("/account")
def get_connected_account(
    x_user_id: Optional[str] = Header(default=None, alias="X-User-Id"),
):
    actor = resolve_scoped_actor(x_user_id)
    if not actor:
        raise HTTPException(status_code=401, detail="Sign in required")
    uid = actor["id"]
    with get_db() as conn:
        row = conn.execute(
            """
            SELECT id, user_id, email_address, display_name, provider,
                   imap_host, imap_port, smtp_host, smtp_port,
                   is_active, last_synced_at, created_at,
                   CASE WHEN app_password IS NOT NULL AND app_password != '' THEN 1 ELSE 0 END AS has_password
            FROM email_accounts
            WHERE user_id = ? AND is_active = ?
            LIMIT 1
            """,
            (uid, True),
        ).fetchone()
        return dict(row) if row else {"connected": False}


@router.post("/connect")
def connect_email_account(
    payload: EmailAccountConnect,
    x_user_id: Optional[str] = Header(default=None, alias="X-User-Id"),
):
    actor = resolve_scoped_actor(x_user_id)
    if not actor:
        raise HTTPException(status_code=401, detail="Select a team user session first")
    uid = actor["id"]
    acc_id = f"ea_{uid}"

    with get_db() as conn:
        existing = conn.execute(
            "SELECT id, app_password FROM email_accounts WHERE id = ?", (acc_id,)
        ).fetchone()
        # App passwords are encrypted at rest (see security.encrypt_secret)
        pw = encrypt_secret(payload.app_password.replace(" ", "")) if payload.app_password else (existing["app_password"] if existing else None)
        if existing:
            conn.execute(
                """
                UPDATE email_accounts
                SET email_address = ?, display_name = ?, provider = ?,
                    imap_host = ?, imap_port = ?, smtp_host = ?, smtp_port = ?,
                    app_password = ?, is_active = ?
                WHERE id = ?
                """,
                (
                    payload.email_address.strip().lower(),
                    payload.display_name or actor["name"],
                    payload.provider or "gmail",
                    payload.imap_host or "imap.gmail.com",
                    payload.imap_port or 993,
                    payload.smtp_host or "smtp.gmail.com",
                    payload.smtp_port or 465,
                    pw,
                    True,
                    acc_id,
                ),
            )
        else:
            conn.execute(
                """
                INSERT INTO email_accounts (
                    id, user_id, email_address, display_name, provider,
                    imap_host, imap_port, smtp_host, smtp_port, app_password, is_active
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    acc_id,
                    uid,
                    payload.email_address.strip().lower(),
                    payload.display_name or actor["name"],
                    payload.provider or "gmail",
                    payload.imap_host or "imap.gmail.com",
                    payload.imap_port or 993,
                    payload.smtp_host or "smtp.gmail.com",
                    payload.smtp_port or 465,
                    pw,
                    True,
                ),
            )

        return {
            "status": "connected",
            "id": acc_id,
            "email_address": payload.email_address.strip().lower(),
            "display_name": payload.display_name or actor["name"],
            "has_password": bool(pw),
        }


@router.post("/sync")
def sync_mailbox(
    limit: int = 20,
    x_user_id: Optional[str] = Header(default=None, alias="X-User-Id"),
):
    actor = resolve_scoped_actor(x_user_id)
    if not actor:
        raise HTTPException(status_code=401, detail="Sign in required")
    uid = actor["id"]
    with get_db() as conn:
        acc = conn.execute(
            "SELECT * FROM email_accounts WHERE user_id = ? LIMIT 1", (uid,)
        ).fetchone()
        if not acc:
            raise HTTPException(
                status_code=400,
                detail="No mailbox connected for this user. Connect Gmail IMAP/SMTP first.",
            )
        acc_dict = dict(acc)
        if not acc_dict.get("app_password"):
            raise HTTPException(
                status_code=400,
                detail="Gmail App Password is not configured. Edit mailbox settings to add your App Password.",
            )
        try:
            summary = sync_imap_for_account(conn, acc_dict, limit=min(max(limit, 5), 50))
            return {"status": "ok", **summary}
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"IMAP sync failed: {e}")


@router.post("/send")
def send_or_log_email(
    payload: EmailSendRequest,
    x_user_id: Optional[str] = Header(default=None, alias="X-User-Id"),
):
    actor = resolve_scoped_actor(x_user_id)
    uid = actor["id"] if actor else None
    to_list = [e.strip().lower() for e in payload.to_emails if e and e.strip()]
    if not to_list:
        raise HTTPException(status_code=400, detail="At least one recipient email is required")

    with get_db() as conn:
        account = None
        if uid:
            row = conn.execute(
                "SELECT * FROM email_accounts WHERE user_id = ? LIMIT 1", (uid,)
            ).fetchone()
            if row:
                account = dict(row)

        attachments = []
        if payload.attachment_doc_ids:
            placeholders = ",".join(["?"] * len(payload.attachment_doc_ids))
            doc_rows = conn.execute(
                f"SELECT id, title, source_type, file_url, file_name, mime_type, content_b64 FROM documents WHERE id IN ({placeholders})",
                payload.attachment_doc_ids,
            ).fetchall()
            attachments = [dict(d) for d in doc_rows]

        for item in (payload.inline_attachments or []):
            b64_data = item.content_b64
            if "," in b64_data and b64_data.startswith("data:"):
                b64_data = b64_data.split(",", 1)[1]
            attachments.append({
                "title": item.file_name,
                "source_type": "upload",
                "file_name": item.file_name,
                "mime_type": item.mime_type or "application/octet-stream",
                "content_b64": b64_data,
            })

        mode = (payload.delivery_mode or "auto").lower()
        can_smtp = bool(account and account.get("app_password"))

        if mode == "smtp" and not can_smtp:
            raise HTTPException(
                status_code=400,
                detail="Connect Gmail SMTP with an App Password first, or choose 'Log CRM Email' mode.",
            )

        from_email = account["email_address"] if account else (actor["email"] if actor else "outreach@thesama.in")
        from_name = (account.get("display_name") if account else None) or (actor["name"] if actor else "Sama Outreach")
        msg_id = None
        status = "logged"

        if mode in ("auto", "smtp") and can_smtp:
            ok, err, sent_msg_id = send_email_via_smtp(
                account=account,
                to_emails=to_list,
                cc_emails=payload.cc_emails or [],
                subject=payload.subject,
                body_text=payload.body_text,
                in_reply_to=payload.in_reply_to,
                attachments=attachments,
            )
            if not ok:
                raise HTTPException(status_code=502, detail=f"SMTP send failed: {err}")
            msg_id = sent_msg_id
            status = "sent"

        res = upsert_email_record(
            conn,
            direction="outbound",
            status=status,
            from_email=from_email,
            from_name=from_name,
            to_emails=to_list,
            cc_emails=payload.cc_emails or [],
            subject=payload.subject,
            body_text=payload.body_text,
            message_id=msg_id,
            in_reply_to=payload.in_reply_to,
            explicit_thread_id=payload.thread_id,
            contact_id=payload.contact_id,
            company_id=payload.company_id,
            deal_id=payload.deal_id,
            owner_id=uid,
            has_attachments=len(attachments) > 0,
            log_touchpoint=True,
        )
        em = res["email"]
        em["to_emails"] = _parse_json_list(em.get("to_emails"))
        em["cc_emails"] = _parse_json_list(em.get("cc_emails"))
        record_audit(
            conn,
            entity="deal" if em.get("deal_id") else ("company" if em.get("company_id") else "email"),
            entity_id=em.get("deal_id") or em.get("company_id") or em["id"],
            action="Sent Email" if status == "sent" else "Logged Email",
            diff={"to": to_list, "subject": payload.subject},
            user_id=uid,
        )
        return {"status": status, "email": em}


@router.post("/inbound-webhook")
def inbound_email_webhook(payload: InboundWebhookPayload):
    """
    Universal inbound email webhook (supports Google Apps Script Gmail Bridge,
    Resend Inbound, SendGrid Inbound Parse, Mailgun, or direct JSON POST).
    Automatically matches prospect email -> Contact / Partner Org / Initiative.
    """
    src = payload.data if payload.data else payload.model_dump()
    raw_from = src.get("from_email") or src.get("from") or src.get("sender") or ""
    parsed_name, parsed_addr = extract_email_addr(str(raw_from))
    if not parsed_addr:
        raise HTTPException(status_code=400, detail="Missing sender email address")

    from_name = src.get("from_name") or parsed_name or parsed_addr.split("@")[0]

    raw_to = src.get("to") or []
    if isinstance(raw_to, str):
        to_list = extract_all_addrs(raw_to) or [raw_to.strip().lower()]
    elif isinstance(raw_to, list):
        to_list = [extract_email_addr(str(x))[1] or str(x).lower() for x in raw_to if x]
    else:
        to_list = ["outreach@thesama.in"]

    raw_cc = src.get("cc") or []
    if isinstance(raw_cc, str):
        cc_list = extract_all_addrs(raw_cc)
    elif isinstance(raw_cc, list):
        cc_list = [extract_email_addr(str(x))[1] or str(x).lower() for x in raw_cc if x]
    else:
        cc_list = []

    subject = src.get("subject") or "(no subject)"
    body_text = src.get("body_text") or src.get("text") or ""
    body_html = src.get("body_html") or src.get("html")
    msg_id = src.get("message_id")
    in_reply_to = src.get("in_reply_to")
    sent_at = src.get("sent_at")

    with get_db() as conn:
        # Try attributing owner from any Sama recipient email in `to_list`
        owner_id = None
        for addr in to_list:
            u = conn.execute("SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1", (addr,)).fetchone()
            if u:
                owner_id = u["id"]
                break

        res = upsert_email_record(
            conn,
            direction="inbound",
            status="received",
            from_email=parsed_addr,
            from_name=from_name,
            to_emails=to_list,
            cc_emails=cc_list,
            subject=subject,
            body_text=body_text,
            body_html=body_html,
            message_id=msg_id,
            in_reply_to=in_reply_to,
            owner_id=owner_id,
            sent_at=sent_at,
            log_touchpoint=True,
        )
        em = res["email"]
        em["to_emails"] = _parse_json_list(em.get("to_emails"))
        em["cc_emails"] = _parse_json_list(em.get("cc_emails"))
        return {
            "status": "ingested" if res["inserted"] else "duplicate",
            "matched": {
                "contact_id": em.get("contact_id"),
                "company_id": em.get("company_id"),
                "deal_id": em.get("deal_id"),
                "owner_id": em.get("owner_id"),
            },
            "email": em,
        }


@router.patch("/{email_id}/link")
def link_email_to_crm(
    email_id: str,
    payload: EmailLinkUpdate,
    x_user_id: Optional[str] = Header(default=None, alias="X-User-Id"),
):
    actor = resolve_scoped_actor(x_user_id)
    maybe_auto_sync_emails_in_background(actor["id"] if actor else None)
    with get_db() as conn:
        row = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Email not found")
        cur = dict(row)
        if actor and actor["is_member"] and cur.get("owner_id") not in (None, actor["id"]):
            raise HTTPException(status_code=403, detail="Access denied")

        updates = []
        params: List[Any] = []
        if payload.deal_id is not None:
            updates.append("deal_id = ?")
            params.append(payload.deal_id or None)
        if payload.company_id is not None:
            updates.append("company_id = ?")
            params.append(payload.company_id or None)
        if payload.contact_id is not None:
            updates.append("contact_id = ?")
            params.append(payload.contact_id or None)
        if payload.is_read is not None:
            updates.append("is_read = ?")
            params.append(bool(payload.is_read))

        if updates:
            params.append(email_id)
            conn.execute(f"UPDATE emails SET {', '.join(updates)} WHERE id = ?", params)

        updated = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
        d = dict(updated)
        d["to_emails"] = _parse_json_list(d.get("to_emails"))
        d["cc_emails"] = _parse_json_list(d.get("cc_emails"))
        return d


class EmailIgnoreRequest(BaseModel):
    pattern: str
    rule_type: Optional[str] = "sender"  # 'sender' or 'domain'
    delete_existing: bool = True


class EmailCreateContactRequest(BaseModel):
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    company_name: Optional[str] = None
    industry: Optional[str] = "Corporate CSR Partner"


@router.post("/ignore")
def ignore_email_sender_or_domain(
    payload: EmailIgnoreRequest,
    x_user_id: Optional[str] = Header(default=None, alias="X-User-Id"),
):
    actor = resolve_scoped_actor(x_user_id)
    pat = (payload.pattern or "").strip().lower()
    if not pat or len(pat) < 3:
        raise HTTPException(status_code=400, detail="Valid sender or domain pattern required")
    rule_id = f"eir_{uuid.uuid4().hex[:10]}"
    with get_db() as conn:
        existing = conn.execute(
            "SELECT id FROM email_ignore_rules WHERE LOWER(pattern) = ?", (pat,)
        ).fetchone()
        if not existing:
            conn.execute(
                "INSERT INTO email_ignore_rules (id, pattern, rule_type, created_by) VALUES (?, ?, ?, ?)",
                (rule_id, pat, payload.rule_type or "sender", actor["id"] if actor else None),
            )
        removed = 0
        if payload.delete_existing:
            like = f"%{pat}%"
            res = conn.execute(
                "DELETE FROM emails WHERE LOWER(from_email) LIKE ? OR LOWER(subject) LIKE ?",
                (like, like),
            )
            removed = getattr(res, "rowcount", 0) or 0
    return {"status": "ignored", "pattern": pat, "removed": removed}


@router.delete("/{email_id}")
def delete_email_record(
    email_id: str,
    thread: int = 0,
    x_user_id: Optional[str] = Header(default=None, alias="X-User-Id"),
):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        row = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Email not found")
        cur = dict(row)
        if actor and actor["is_member"] and cur.get("owner_id") not in (None, actor["id"]):
            raise HTTPException(status_code=403, detail="Access denied")
        if thread and cur.get("thread_id"):
            conn.execute("DELETE FROM emails WHERE thread_id = ?", (cur["thread_id"],))
        else:
            conn.execute("DELETE FROM emails WHERE id = ?", (email_id,))
    return {"status": "deleted", "id": email_id}


@router.post("/{email_id}/create-contact")
def create_contact_from_email(
    email_id: str,
    payload: EmailCreateContactRequest,
    x_user_id: Optional[str] = Header(default=None, alias="X-User-Id"),
):
    actor = resolve_scoped_actor(x_user_id)
    if not actor:
        raise HTTPException(status_code=401, detail="Sign in required")
    owner_id = actor["id"]
    with get_db() as conn:
        row = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Email not found")
        em = dict(row)

        # Pick external prospect email (from_email if inbound, else first non-@thesama.in to_email)
        to_list = _parse_json_list(em.get("to_emails"))
        target_email = (em.get("from_email") or "").lower()
        target_name = (em.get("from_name") or "").strip()
        if target_email.endswith("@thesama.in"):
            ext = next((a for a in to_list if a and not a.lower().endswith("@thesama.in")), "")
            if ext:
                target_email = ext.lower()
                target_name = target_email.split("@")[0].replace(".", " ").title()

        if not target_email or "@" not in target_email:
            raise HTTPException(status_code=400, detail="No external prospect email address found on this message")

        domain = target_email.split("@", 1)[1].lower()
        company_id = em.get("company_id")

        if not company_id and domain not in FREE_EMAIL_DOMAINS:
            comp_row = conn.execute(
                "SELECT id FROM companies WHERE LOWER(COALESCE(website, '')) LIKE ? LIMIT 1",
                (f"%{domain}%",),
            ).fetchone()
            if comp_row:
                company_id = comp_row["id"]
            else:
                comp_name = (payload.company_name or domain.split(".")[0].replace("-", " ").title()).strip()
                company_id = f"c_{uuid.uuid4().hex[:6]}"
                conn.execute(
                    "INSERT INTO companies (id, name, website, industry, owner_id) VALUES (?, ?, ?, ?, ?)",
                    (company_id, comp_name, f"https://{domain}", payload.industry or "Corporate CSR Partner", owner_id),
                )

        existing_ct = conn.execute(
            "SELECT id, company_id FROM contacts WHERE LOWER(email) = ? LIMIT 1",
            (target_email,),
        ).fetchone()
        if existing_ct:
            contact_id = existing_ct["id"]
            company_id = company_id or existing_ct["company_id"]
        else:
            raw_parts = (target_name or target_email.split("@")[0]).split()
            first_name = (payload.first_name or (raw_parts[0] if raw_parts else "Prospect")).strip()
            last_name = (payload.last_name or (" ".join(raw_parts[1:]) if len(raw_parts) > 1 else "")).strip()
            contact_id = f"ct_{uuid.uuid4().hex[:6]}"
            conn.execute(
                """
                INSERT INTO contacts (id, first_name, last_name, email, company_id, source, owner_id, status)
                VALUES (?, ?, ?, ?, ?, 'Email Inbox', ?, 'Engaged')
                """,
                (contact_id, first_name, last_name, target_email, company_id, owner_id),
            )

        conn.execute(
            "UPDATE emails SET contact_id = ?, company_id = COALESCE(company_id, ?) WHERE thread_id = ? OR LOWER(from_email) = ?",
            (contact_id, company_id, em["thread_id"], target_email),
        )
        ct_row = conn.execute("SELECT * FROM contacts WHERE id = ?", (contact_id,)).fetchone()
        return {"status": "linked", "contact": dict(ct_row), "company_id": company_id}
