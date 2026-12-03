import base64
import email
from email.header import decode_header
from email.message import EmailMessage
from email.utils import getaddresses, parsedate_to_datetime, make_msgid
import imaplib
import json
import re
import smtplib
import threading
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from ..security import decrypt_secret

_EMAIL_SYNC_LOCK = threading.Lock()
_LAST_EMAIL_SYNC_TS: Dict[str, float] = {}
_EMAIL_SYNC_TTL_SECONDS = 300  # 5 minutes background auto-sync

NOISE_SENDER_SUBSTRINGS = (
    "noreply",
    "no-reply",
    "accounts.google.com",
    "calendar-notification@google.com",
    "drive-shares-dm-noreply",
    "otter.ai",
    "read.ai",
    "notifications@",
    "mailer-daemon",
)

NOISE_SUBJECT_PATTERNS = (
    r"^invitation:\s*",
    r"\bsecurity alert\b",
    r"\bsalary credit\b",
    r"\btemporary password\b",
    r"\bpassword reset\b",
    r"\bunable to record\b",
    r"\bspreadsheet shared with you\b",
    r"\bdashboard walk through\b",
    r"\bweekly kickoff\b",
    r"\bstudent-requests\b",
    r"\brequest for (?:refurbished |donated |educational )?laptop\b",
    r"\blaptop assistance for\b",
    r"\bstudent\s+(?:developer|enquiry|request|laptop|class|grade)\b",
)


def is_noise_email(
    from_email: str,
    subject: str,
    body_text: str = "",
    ignore_patterns: Optional[List[str]] = None,
) -> bool:
    from_l = (from_email or "").strip().lower()
    subj_l = (subject or "").strip().lower()
    body_l = (body_text or "")[:400].lower()

    if any(tok in from_l for tok in NOISE_SENDER_SUBSTRINGS):
        return True
    if any(re.search(pat, subj_l, flags=re.IGNORECASE) for pat in NOISE_SUBJECT_PATTERNS):
        return True
    if "reacted via gmail" in body_l or "invitation from google calendar" in body_l:
        return True
    if ignore_patterns:
        for pat in ignore_patterns:
            p = (pat or "").strip().lower()
            if p and (p in from_l or p in subj_l):
                return True
    return False

FREE_EMAIL_DOMAINS = {
    "gmail.com",
    "yahoo.com",
    "yahoo.co.in",
    "outlook.com",
    "hotmail.com",
    "live.com",
    "icloud.com",
    "me.com",
    "proton.me",
    "protonmail.com",
    "rediffmail.com",
}


def decode_mime_header(val: Optional[str]) -> str:
    if not val:
        return ""
    parts = decode_header(val)
    out = []
    for raw_part, charset in parts:
        if isinstance(raw_part, bytes):
            try:
                out.append(raw_part.decode(charset or "utf-8", errors="replace"))
            except Exception:
                out.append(raw_part.decode("utf-8", errors="replace"))
        else:
            out.append(str(raw_part))
    return "".join(out).strip()


def extract_email_addr(raw: Optional[str]) -> Tuple[str, str]:
    if not raw:
        return ("", "")
    parsed = getaddresses([raw])
    if parsed:
        name, addr = parsed[0]
        return (decode_mime_header(name), (addr or "").strip().lower())
    m = re.search(r"[\w.+-]+@[\w-]+\.[\w.-]+", raw)
    return ("", m.group(0).lower() if m else raw.strip().lower())


def extract_all_addrs(raw: Optional[str]) -> List[str]:
    if not raw:
        return []
    parsed = getaddresses([raw])
    return [(addr or "").strip().lower() for _, addr in parsed if addr]


def normalize_subject(subj: Optional[str]) -> str:
    if not subj:
        return "(no subject)"
    cleaned = re.sub(r"^(re|fwd|fw)\s*:\s*", "", subj.strip(), flags=re.IGNORECASE)
    while re.match(r"^(re|fwd|fw)\s*:\s*", cleaned, flags=re.IGNORECASE):
        cleaned = re.sub(r"^(re|fwd|fw)\s*:\s*", "", cleaned, flags=re.IGNORECASE)
    return cleaned.strip() or "(no subject)"


def make_snippet(text: Optional[str], limit: int = 180) -> str:
    if not text:
        return ""
    collapsed = re.sub(r"\s+", " ", text).strip()
    return collapsed[:limit] + ("..." if len(collapsed) > limit else "")


def strip_html(html: Optional[str]) -> str:
    if not html:
        return ""
    text = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", html, flags=re.IGNORECASE | re.DOTALL)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"</p>|</div>|</li>|</tr>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", "", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def match_crm_entities(
    conn,
    counterparty_emails: List[str],
    explicit_contact_id: Optional[str] = None,
    explicit_company_id: Optional[str] = None,
    explicit_deal_id: Optional[str] = None,
) -> Dict[str, Optional[str]]:
    contact_id = explicit_contact_id
    company_id = explicit_company_id
    deal_id = explicit_deal_id
    owner_id = None

    clean_addrs = [e.strip().lower() for e in counterparty_emails if e and "@" in e]

    # 1. Exact Contact email match
    if not contact_id and clean_addrs:
        for addr in clean_addrs:
            row = conn.execute(
                "SELECT id, company_id, owner_id FROM contacts WHERE LOWER(email) = ? LIMIT 1",
                (addr,),
            ).fetchone()
            if row:
                contact_id = row["id"]
                if not company_id:
                    company_id = row["company_id"]
                owner_id = row["owner_id"]
                break

    # 2. Infer company from deal or contact if still missing
    if deal_id and not company_id:
        drow = conn.execute(
            "SELECT company_id, owner_id FROM deals WHERE id = ?", (deal_id,)
        ).fetchone()
        if drow:
            company_id = drow["company_id"]
            owner_id = owner_id or drow["owner_id"]

    if contact_id and not company_id:
        crow = conn.execute(
            "SELECT company_id, owner_id FROM contacts WHERE id = ?", (contact_id,)
        ).fetchone()
        if crow:
            company_id = crow["company_id"]
            owner_id = owner_id or crow["owner_id"]

    # 3. Company website domain / name matching for B2B corporate emails
    if not company_id and clean_addrs:
        for addr in clean_addrs:
            domain = addr.split("@", 1)[1].lower()
            if domain in FREE_EMAIL_DOMAINS:
                continue
            comp = conn.execute(
                "SELECT id, owner_id FROM companies WHERE LOWER(COALESCE(website, '')) LIKE ? LIMIT 1",
                (f"%{domain}%",),
            ).fetchone()
            if not comp:
                domain_stem = domain.split(".")[0]
                if len(domain_stem) >= 4:
                    comp = conn.execute(
                        "SELECT id, owner_id FROM companies WHERE LOWER(REPLACE(name, ' ', '')) LIKE ? LIMIT 1",
                        (f"%{domain_stem}%",),
                    ).fetchone()
            if comp:
                company_id = comp["id"]
                owner_id = owner_id or comp["owner_id"]
                break

    # 4. Find active deal linked to contact or company
    if not deal_id and contact_id:
        drow = conn.execute(
            "SELECT id, owner_id FROM deals WHERE contact_id = ? ORDER BY created_at DESC LIMIT 1",
            (contact_id,),
        ).fetchone()
        if drow:
            deal_id = drow["id"]
            owner_id = drow["owner_id"] or owner_id

    if not deal_id and company_id:
        drow = conn.execute(
            "SELECT id, owner_id FROM deals WHERE company_id = ? ORDER BY created_at DESC LIMIT 1",
            (company_id,),
        ).fetchone()
        if drow:
            deal_id = drow["id"]
            owner_id = drow["owner_id"] or owner_id

    if not owner_id and company_id:
        crow = conn.execute(
            "SELECT owner_id FROM companies WHERE id = ?", (company_id,)
        ).fetchone()
        if crow:
            owner_id = crow["owner_id"]

    return {
        "contact_id": contact_id,
        "company_id": company_id,
        "deal_id": deal_id,
        "owner_id": owner_id,
    }


def resolve_thread_id(
    conn,
    in_reply_to: Optional[str],
    subject: Optional[str],
    contact_id: Optional[str],
    company_id: Optional[str],
    explicit_thread_id: Optional[str] = None,
) -> str:
    if explicit_thread_id:
        return explicit_thread_id
    if in_reply_to:
        row = conn.execute(
            "SELECT thread_id FROM emails WHERE message_id = ? LIMIT 1",
            (in_reply_to.strip(),),
        ).fetchone()
        if row:
            return row["thread_id"]

    norm = normalize_subject(subject)
    if contact_id:
        rows = conn.execute(
            "SELECT thread_id, subject FROM emails WHERE contact_id = ? ORDER BY sent_at DESC LIMIT 20",
            (contact_id,),
        ).fetchall()
        for r in rows:
            if normalize_subject(r["subject"]).lower() == norm.lower():
                return r["thread_id"]
    if company_id:
        rows = conn.execute(
            "SELECT thread_id, subject FROM emails WHERE company_id = ? ORDER BY sent_at DESC LIMIT 20",
            (company_id,),
        ).fetchall()
        for r in rows:
            if normalize_subject(r["subject"]).lower() == norm.lower():
                return r["thread_id"]

    return f"thr_{uuid.uuid4().hex[:12]}"


def upsert_email_record(
    conn,
    *,
    direction: str,
    status: str,
    from_email: str,
    from_name: str,
    to_emails: List[str],
    cc_emails: Optional[List[str]] = None,
    subject: str,
    body_text: str,
    body_html: Optional[str] = None,
    message_id: Optional[str] = None,
    in_reply_to: Optional[str] = None,
    explicit_thread_id: Optional[str] = None,
    contact_id: Optional[str] = None,
    company_id: Optional[str] = None,
    deal_id: Optional[str] = None,
    owner_id: Optional[str] = None,
    sent_at: Optional[str] = None,
    has_attachments: bool = False,
    log_touchpoint: bool = True,
) -> Dict[str, Any]:
    msg_id = (message_id or f"<sama-{uuid.uuid4().hex}@crm.thesama.in>").strip()

    existing = conn.execute(
        "SELECT * FROM emails WHERE message_id = ? LIMIT 1", (msg_id,)
    ).fetchone()
    if existing:
        return {"email": dict(existing), "inserted": False}

    counterparties = (to_emails + (cc_emails or [])) if direction == "outbound" else [from_email]
    matched = match_crm_entities(
        conn,
        counterparties,
        explicit_contact_id=contact_id,
        explicit_company_id=company_id,
        explicit_deal_id=deal_id,
    )
    resolved_contact = matched["contact_id"]
    resolved_company = matched["company_id"]
    resolved_deal = matched["deal_id"]
    resolved_owner = owner_id or matched["owner_id"]

    thread_id = resolve_thread_id(
        conn,
        in_reply_to=in_reply_to,
        subject=subject,
        contact_id=resolved_contact,
        company_id=resolved_company,
        explicit_thread_id=explicit_thread_id,
    )

    email_id = f"em_{uuid.uuid4().hex[:10]}"
    clean_text = body_text or strip_html(body_html)
    snippet = make_snippet(clean_text)
    sent_ts = sent_at or datetime.now(timezone.utc).isoformat()
    is_read_val = True if direction == "outbound" else False

    conn.execute(
        """
        INSERT INTO emails (
            id, thread_id, message_id, in_reply_to, direction, status,
            from_email, from_name, to_emails, cc_emails, subject,
            body_text, body_html, snippet, deal_id, company_id, contact_id,
            owner_id, is_read, has_attachments, sent_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            email_id,
            thread_id,
            msg_id,
            in_reply_to,
            direction,
            status,
            from_email.lower(),
            from_name,
            json.dumps(to_emails),
            json.dumps(cc_emails or []),
            subject or "(no subject)",
            clean_text,
            body_html,
            snippet,
            resolved_deal,
            resolved_company,
            resolved_contact,
            resolved_owner,
            is_read_val,
            bool(has_attachments),
            sent_ts,
        ),
    )

    if log_touchpoint and (resolved_contact or resolved_deal):
        tp_id = f"tp_{uuid.uuid4().hex[:8]}"
        prefix = "Inbound Email" if direction == "inbound" else "Sent Email"
        outcome_val = "Replied" if direction == "inbound" else "Sent"
        note_txt = f"{prefix}: {subject or '(no subject)'} — {snippet}"
        conn.execute(
            """
            INSERT INTO touchpoints (id, channel, direction, outcome, note, contact_id, deal_id, user_id, occurred_at)
            VALUES (?, 'Email', ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                tp_id,
                direction,
                outcome_val,
                note_txt[:400],
                resolved_contact,
                resolved_deal,
                resolved_owner,
                sent_ts,
            ),
        )
        if resolved_deal:
            conn.execute(
                "UPDATE deals SET last_activity_at = ? WHERE id = ? AND (last_activity_at IS NULL OR last_activity_at < ?)",
                (str(sent_ts)[:10], resolved_deal, str(sent_ts)[:10]),
            )

    created = conn.execute("SELECT * FROM emails WHERE id = ?", (email_id,)).fetchone()
    return {"email": dict(created), "inserted": True}


def send_email_via_smtp(
    account: Dict[str, Any],
    to_emails: List[str],
    cc_emails: List[str],
    subject: str,
    body_text: str,
    in_reply_to: Optional[str] = None,
    attachments: Optional[List[Dict[str, Any]]] = None,
) -> Tuple[bool, Optional[str], str]:
    domain = account["email_address"].split("@", 1)[-1]
    msg_id = make_msgid(domain=domain)

    msg = EmailMessage()
    sender_display = account.get("display_name") or account["email_address"]
    msg["From"] = f"{sender_display} <{account['email_address']}>"
    msg["To"] = ", ".join(to_emails)
    if cc_emails:
        msg["Cc"] = ", ".join(cc_emails)
    msg["Subject"] = subject
    msg["Message-ID"] = msg_id
    if in_reply_to:
        msg["In-Reply-To"] = in_reply_to
        msg["References"] = in_reply_to

    final_body = body_text or ""
    link_docs = [a for a in (attachments or []) if a.get("source_type") != "upload" and a.get("file_url")]
    if link_docs:
        final_body += "\n\n---\nShared Documents:\n" + "\n".join(
            f"- {d.get('title', 'Document')}: {d['file_url']}" for d in link_docs
        )

    msg.set_content(final_body)

    for att in attachments or []:
        if att.get("source_type") == "upload" and att.get("content_b64"):
            raw = base64.b64decode(att["content_b64"])
            mime = att.get("mime_type") or "application/octet-stream"
            maintype, _, subtype = mime.partition("/")
            msg.add_attachment(
                raw,
                maintype=maintype or "application",
                subtype=subtype or "octet-stream",
                filename=att.get("file_name") or f"{att.get('title', 'attachment')}.bin",
            )

    smtp_host = account.get("smtp_host") or "smtp.gmail.com"
    smtp_port = int(account.get("smtp_port") or 465)
    password = decrypt_secret(account.get("app_password")) or ""

    try:
        if smtp_port == 465:
            with smtplib.SMTP_SSL(smtp_host, smtp_port, timeout=15) as server:
                server.login(account["email_address"], password)
                server.send_message(msg)
        else:
            with smtplib.SMTP(smtp_host, smtp_port, timeout=15) as server:
                server.ehlo()
                server.starttls()
                server.login(account["email_address"], password)
                server.send_message(msg)
        return (True, None, msg_id)
    except Exception as e:
        return (False, str(e), msg_id)


def _extract_body_and_attachments(msg) -> Tuple[str, Optional[str], List[Dict[str, Any]]]:
    body_text = ""
    body_html = None
    attachments = []

    if msg.is_multipart():
        for part in msg.walk():
            ctype = (part.get_content_type() or "").lower()
            cdisp = (part.get("Content-Disposition") or "").lower()
            filename = decode_mime_header(part.get_filename())

            if filename or "attachment" in cdisp:
                # Skip inline email signature logos/icons (e.g. image001.png, Content-ID images)
                is_inline_sig = (
                    cdisp.startswith("inline")
                    or (bool(part.get("Content-ID")) and ctype.startswith("image/"))
                    or bool(re.match(r"^image\d{2,3}\.(png|jpe?g|gif)$", (filename or "").strip(), flags=re.IGNORECASE))
                )
                if is_inline_sig:
                    continue
                payload = part.get_payload(decode=True)
                if payload and len(payload) <= 5 * 1024 * 1024:
                    attachments.append({
                        "file_name": filename or "attachment.bin",
                        "mime_type": ctype,
                        "file_size": len(payload),
                        "content_b64": base64.b64encode(payload).decode("ascii"),
                    })
                continue

            if ctype == "text/plain" and not body_text:
                payload = part.get_payload(decode=True)
                if payload:
                    charset = part.get_content_charset() or "utf-8"
                    body_text = payload.decode(charset, errors="replace")
            elif ctype == "text/html" and not body_html:
                payload = part.get_payload(decode=True)
                if payload:
                    charset = part.get_content_charset() or "utf-8"
                    body_html = payload.decode(charset, errors="replace")
    else:
        ctype = (msg.get_content_type() or "").lower()
        payload = msg.get_payload(decode=True)
        if payload:
            charset = msg.get_content_charset() or "utf-8"
            decoded = payload.decode(charset, errors="replace")
            if ctype == "text/html":
                body_html = decoded
            else:
                body_text = decoded

    if not body_text and body_html:
        body_text = strip_html(body_html)

    return (body_text.strip(), body_html, attachments)


def sync_imap_for_account(conn, account: Dict[str, Any], limit: int = 20) -> Dict[str, Any]:
    imap_host = account.get("imap_host") or "imap.gmail.com"
    imap_port = int(account.get("imap_port") or 993)
    user_email = account["email_address"].lower()
    password = decrypt_secret(account.get("app_password")) or ""

    if not password:
        raise ValueError("No App Password configured for this mailbox")

    imported = 0
    scanned = 0
    skipped_noise = 0
    # Load internal Sama team emails so team replies synced from shared/CC inboxes are classified as outbound
    team_rows = conn.execute("SELECT id, email FROM users WHERE email IS NOT NULL").fetchall()
    team_email_to_id = {r["email"].strip().lower(): r["id"] for r in team_rows if r["email"]}
    ignore_rows = conn.execute("SELECT pattern FROM email_ignore_rules").fetchall()
    ignore_patterns = [r["pattern"] for r in ignore_rows if r["pattern"]]

    mail = imaplib.IMAP4_SSL(imap_host, imap_port)
    try:
        mail.login(account["email_address"], password)

        folders = [("INBOX", "inbound")]
        # Also attempt Gmail Sent folder if available
        status_sent, _ = mail.select('"[Gmail]/Sent Mail"', readonly=True)
        if status_sent == "OK":
            folders.append(('"[Gmail]/Sent Mail"', "outbound"))

        for folder_name, default_dir in folders:
            st, _ = mail.select(folder_name, readonly=True)
            if st != "OK":
                continue
            typ, data = mail.search(None, "ALL")
            if typ != "OK" or not data or not data[0]:
                continue
            ids = data[0].split()[-limit:]
            for num in reversed(ids):
                scanned += 1
                typ_f, msg_data = mail.fetch(num, "(RFC822)")
                if typ_f != "OK" or not msg_data or not isinstance(msg_data[0], tuple):
                    continue
                raw_bytes = msg_data[0][1]
                msg = email.message_from_bytes(raw_bytes)

                msg_id = (msg.get("Message-ID") or "").strip() or None
                in_reply_to = (msg.get("In-Reply-To") or "").strip() or None
                subject = decode_mime_header(msg.get("Subject")) or "(no subject)"
                from_name, from_addr = extract_email_addr(msg.get("From"))
                to_addrs = extract_all_addrs(msg.get("To"))
                cc_addrs = extract_all_addrs(msg.get("Cc"))
                if not from_addr:
                    continue

                is_team_sender = (
                    from_addr == user_email
                    or from_addr in team_email_to_id
                    or from_addr.endswith("@thesama.in")
                )
                direction = "outbound" if is_team_sender else default_dir
                msg_owner_id = team_email_to_id.get(from_addr) or account["user_id"]
                sent_dt_str = None
                if msg.get("Date"):
                    try:
                        sent_dt_str = parsedate_to_datetime(msg.get("Date")).astimezone(timezone.utc).isoformat()
                    except Exception:
                        sent_dt_str = None

                body_text, body_html, attachments = _extract_body_and_attachments(msg)

                if is_noise_email(from_addr, subject, body_text, ignore_patterns=ignore_patterns):
                    skipped_noise += 1
                    continue

                res = upsert_email_record(
                    conn,
                    direction=direction,
                    status="sent" if direction == "outbound" else "received",
                    from_email=from_addr,
                    from_name=from_name,
                    to_emails=to_addrs or [user_email],
                    cc_emails=cc_addrs,
                    subject=subject,
                    body_text=body_text,
                    body_html=body_html,
                    message_id=msg_id,
                    in_reply_to=in_reply_to,
                    owner_id=msg_owner_id,
                    sent_at=sent_dt_str,
                    has_attachments=len(attachments) > 0,
                    log_touchpoint=True,
                )
                if res["inserted"]:
                    imported += 1
                    em_row = res["email"]
                    # Save attachments directly into CRM documents when matched to a CRM contact/company/deal
                    if attachments and (em_row.get("deal_id") or em_row.get("company_id") or em_row.get("contact_id")):
                        for att in attachments:
                            doc_id = f"doc_{uuid.uuid4().hex[:10]}"
                            conn.execute(
                                """
                                INSERT INTO documents (
                                    id, title, doc_type, source_type, file_name, mime_type,
                                    file_size, content_b64, description, related_type, related_id,
                                    deal_id, company_id, contact_id, owner_id
                                ) VALUES (?, ?, 'Email Attachment', 'upload', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                """,
                                (
                                    doc_id,
                                    att["file_name"],
                                    att["file_name"],
                                    att["mime_type"],
                                    att["file_size"],
                                    att["content_b64"],
                                    f"Extracted from email: {subject}",
                                    "deal" if em_row.get("deal_id") else ("contact" if em_row.get("contact_id") else "company"),
                                    em_row.get("deal_id") or em_row.get("contact_id") or em_row.get("company_id"),
                                    em_row.get("deal_id"),
                                    em_row.get("company_id"),
                                    em_row.get("contact_id"),
                                    em_row.get("owner_id") or account["user_id"],
                                ),
                            )

        conn.execute(
            "UPDATE email_accounts SET last_synced_at = ? WHERE id = ?",
            (datetime.now(timezone.utc).isoformat(), account["id"]),
        )
        return {
            "scanned": scanned,
            "imported": imported,
            "skipped_noise": skipped_noise,
            "email": account["email_address"],
        }
    finally:
        try:
            mail.logout()
        except Exception:
            pass


def maybe_auto_sync_emails_in_background(user_id: Optional[str] = None) -> None:
    """
    Runs IMAP sync in a background daemon thread at most once per 5 minutes
    per connected mailbox so the CRM Inbox stays automatically up-to-date.
    """
    from ..database import get_db

    key = user_id or "__all__"
    now = time.time()
    with _EMAIL_SYNC_LOCK:
        if now - _LAST_EMAIL_SYNC_TS.get(key, 0.0) < _EMAIL_SYNC_TTL_SECONDS:
            return
        _LAST_EMAIL_SYNC_TS[key] = now

    def _worker():
        try:
            with get_db() as conn:
                if user_id:
                    rows = conn.execute(
                        "SELECT * FROM email_accounts WHERE user_id = ? AND is_active = ?",
                        (user_id, True),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        "SELECT * FROM email_accounts WHERE is_active = ?",
                        (True,),
                    ).fetchall()
                for acc in rows:
                    acc_dict = dict(acc)
                    if acc_dict.get("app_password"):
                        try:
                            sync_imap_for_account(conn, acc_dict, limit=20)
                        except Exception:
                            pass
        except Exception:
            pass

    threading.Thread(target=_worker, daemon=True).start()
