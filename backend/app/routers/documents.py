from fastapi import APIRouter, HTTPException, Header
from fastapi.responses import Response
from pydantic import BaseModel
from typing import Optional
import uuid
import base64
from ..database import get_db, resolve_scoped_actor
from .audits import record_audit

router = APIRouter(prefix="/api/documents", tags=["Documents"])

MAX_UPLOAD_BYTES = 5 * 1024 * 1024  # 5 MB


class DocumentCreate(BaseModel):
    title: str
    doc_type: Optional[str] = "Proposal / Deck"
    source_type: Optional[str] = "link"  # 'link' or 'upload'
    file_url: Optional[str] = None
    file_name: Optional[str] = None
    mime_type: Optional[str] = None
    file_size: Optional[int] = 0
    content_b64: Optional[str] = None
    description: Optional[str] = None
    related_type: Optional[str] = None
    related_id: Optional[str] = None
    deal_id: Optional[str] = None
    company_id: Optional[str] = None
    contact_id: Optional[str] = None
    owner_id: Optional[str] = None


def _can_access_doc(conn, actor, doc_row) -> bool:
    if not actor or not actor.get("is_member"):
        return True
    uid = actor["id"]
    if doc_row.get("owner_id") == uid:
        return True
    if doc_row.get("deal_id"):
        r = conn.execute("SELECT owner_id FROM deals WHERE id = ?", (doc_row["deal_id"],)).fetchone()
        if r and r["owner_id"] == uid:
            return True
    if doc_row.get("company_id"):
        r = conn.execute("SELECT owner_id FROM companies WHERE id = ?", (doc_row["company_id"],)).fetchone()
        if r and r["owner_id"] == uid:
            return True
    if doc_row.get("contact_id"):
        r = conn.execute("SELECT owner_id FROM contacts WHERE id = ?", (doc_row["contact_id"],)).fetchone()
        if r and r["owner_id"] == uid:
            return True
    return False


@router.get("")
def list_documents(
    deal_id: Optional[str] = None,
    company_id: Optional[str] = None,
    contact_id: Optional[str] = None,
    related_type: Optional[str] = None,
    related_id: Optional[str] = None,
    doc_type: Optional[str] = None,
    q: Optional[str] = None,
    x_user_id: Optional[str] = Header(default=None, alias="X-User-Id"),
):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        query = """
            SELECT d.id, d.title, d.doc_type, d.source_type, d.file_url, d.file_name,
                   d.mime_type, d.file_size, d.description, d.related_type, d.related_id,
                   d.deal_id, d.company_id, d.contact_id, d.owner_id, d.created_at,
                   u.name AS owner_name,
                   co.name AS company_name,
                   dl.title AS deal_title,
                   ct.first_name || ' ' || COALESCE(ct.last_name, '') AS contact_name
            FROM documents d
            LEFT JOIN users u ON d.owner_id = u.id
            LEFT JOIN companies co ON d.company_id = co.id
            LEFT JOIN deals dl ON d.deal_id = dl.id
            LEFT JOIN contacts ct ON d.contact_id = ct.id
            WHERE 1=1
        """
        params = []
        if actor and actor["is_member"]:
            uid = actor["id"]
            query += """
                AND (
                    d.owner_id = ?
                    OR dl.owner_id = ?
                    OR co.owner_id = ?
                    OR ct.owner_id = ?
                )
            """
            params.extend([uid, uid, uid, uid])

        if deal_id:
            query += " AND (d.deal_id = ? OR (d.related_type = 'deal' AND d.related_id = ?))"
            params.extend([deal_id, deal_id])
        if company_id:
            query += " AND (d.company_id = ? OR (d.related_type = 'company' AND d.related_id = ?))"
            params.extend([company_id, company_id])
        if contact_id:
            query += " AND (d.contact_id = ? OR (d.related_type = 'contact' AND d.related_id = ?))"
            params.extend([contact_id, contact_id])
        if related_type and related_id:
            query += " AND (d.related_type = ? AND d.related_id = ?)"
            params.extend([related_type, related_id])
        if doc_type:
            query += " AND d.doc_type = ?"
            params.append(doc_type)
        if q:
            like = f"%{q}%"
            query += " AND (d.title LIKE ? OR d.file_name LIKE ? OR d.description LIKE ?)"
            params.extend([like, like, like])

        query += " ORDER BY d.created_at DESC"
        rows = conn.execute(query, params).fetchall()
        return [dict(r) for r in rows]


@router.post("")
def create_document(
    payload: DocumentCreate,
    x_user_id: Optional[str] = Header(default=None, alias="X-User-Id"),
):
    actor = resolve_scoped_actor(x_user_id)
    doc_id = f"doc_{uuid.uuid4().hex[:10]}"
    owner_id = payload.owner_id or (actor["id"] if actor else None)
    source_type = (payload.source_type or "link").lower()

    file_size = payload.file_size or 0
    content_b64 = payload.content_b64

    if source_type == "upload":
        if not content_b64:
            raise HTTPException(status_code=400, detail="Uploaded file content is missing")
        # Strip optional data URI prefix if sent from browser FileReader
        if "," in content_b64 and content_b64.startswith("data:"):
            content_b64 = content_b64.split(",", 1)[1]
        try:
            raw_bytes = base64.b64decode(content_b64, validate=True)
        except Exception:
            raise HTTPException(status_code=400, detail="Invalid base64 file encoding")
        if len(raw_bytes) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=400, detail="File exceeds 5 MB upload limit")
        file_size = len(raw_bytes)
    else:
        if not payload.file_url or not payload.file_url.strip():
            raise HTTPException(status_code=400, detail="Document URL is required for shared links")

    deal_id = payload.deal_id or (payload.related_id if payload.related_type == "deal" else None)
    company_id = payload.company_id or (payload.related_id if payload.related_type == "company" else None)
    contact_id = payload.contact_id or (payload.related_id if payload.related_type == "contact" else None)

    with get_db() as conn:
        # Infer company_id from deal or contact if omitted so Organization drawer sees it
        if not company_id and deal_id:
            r = conn.execute("SELECT company_id FROM deals WHERE id = ?", (deal_id,)).fetchone()
            if r and r["company_id"]:
                company_id = r["company_id"]
        if not company_id and contact_id:
            r = conn.execute("SELECT company_id FROM contacts WHERE id = ?", (contact_id,)).fetchone()
            if r and r["company_id"]:
                company_id = r["company_id"]

        rel_type = payload.related_type or ("deal" if deal_id else ("contact" if contact_id else ("company" if company_id else None)))
        rel_id = payload.related_id or deal_id or contact_id or company_id

        conn.execute(
            """
            INSERT INTO documents (
                id, title, doc_type, source_type, file_url, file_name, mime_type,
                file_size, content_b64, description, related_type, related_id,
                deal_id, company_id, contact_id, owner_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                doc_id,
                payload.title.strip(),
                payload.doc_type or "Proposal / Deck",
                source_type,
                payload.file_url.strip() if payload.file_url else None,
                payload.file_name,
                payload.mime_type,
                file_size,
                content_b64,
                payload.description,
                rel_type,
                rel_id,
                deal_id,
                company_id,
                contact_id,
                owner_id,
            ),
        )

        # Log touchpoint if attached to a deal or contact
        if deal_id or contact_id:
            tp_id = f"tp_{uuid.uuid4().hex[:8]}"
            note_txt = f"Shared document ({payload.doc_type}): {payload.title.strip()}"
            if payload.file_url:
                note_txt += f" — {payload.file_url.strip()}"
            elif payload.file_name:
                note_txt += f" ({payload.file_name})"
            conn.execute(
                """
                INSERT INTO touchpoints (id, channel, direction, outcome, note, contact_id, deal_id, user_id)
                VALUES (?, 'Document', 'outbound', 'Shared', ?, ?, ?, ?)
                """,
                (tp_id, note_txt, contact_id, deal_id, owner_id),
            )

        created = conn.execute(
            """
            SELECT d.id, d.title, d.doc_type, d.source_type, d.file_url, d.file_name,
                   d.mime_type, d.file_size, d.description, d.related_type, d.related_id,
                   d.deal_id, d.company_id, d.contact_id, d.owner_id, d.created_at,
                   u.name AS owner_name
            FROM documents d
            LEFT JOIN users u ON d.owner_id = u.id
            WHERE d.id = ?
            """,
            (doc_id,),
        ).fetchone()
        record_audit(conn, entity=rel_type or "document", entity_id=rel_id or doc_id, action="Shared Document", diff={"title": payload.title.strip(), "doc_type": payload.doc_type}, user_id=owner_id)
        return dict(created)


@router.get("/{doc_id}/download")
def download_document(
    doc_id: str,
    inline: int = 0,
    x_user_id: Optional[str] = Header(default=None, alias="X-User-Id"),
):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Document not found")
        doc = dict(row)
        if not _can_access_doc(conn, actor, doc):
            raise HTTPException(status_code=403, detail="Access denied")
        if doc.get("source_type") != "upload" or not doc.get("content_b64"):
            raise HTTPException(status_code=400, detail="Document is an external URL link, not an uploaded file")

        raw = base64.b64decode(doc["content_b64"])
        filename = doc.get("file_name") or f"{doc.get('title', 'document')}.bin"
        mime = doc.get("mime_type") or "application/octet-stream"
        disp = "inline" if inline else "attachment"
        return Response(
            content=raw,
            media_type=mime,
            headers={"Content-Disposition": f'{disp}; filename="{filename}"'},
        )


@router.delete("/{doc_id}")
def delete_document(
    doc_id: str,
    x_user_id: Optional[str] = Header(default=None, alias="X-User-Id"),
):
    actor = resolve_scoped_actor(x_user_id)
    with get_db() as conn:
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Document not found")
        if not _can_access_doc(conn, actor, dict(row)):
            raise HTTPException(status_code=403, detail="Access denied")
        conn.execute("DELETE FROM documents WHERE id = ?", (doc_id,))
        return {"status": "deleted", "id": doc_id}
