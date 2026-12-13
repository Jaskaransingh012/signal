import logging
from email.utils import format_datetime
from urllib.parse import quote

from anyio import CancelScope
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.rate_limit import SlidingWindow, get_limiter
from app.core.security import get_current_user
from app.models import (
    Conversation,
    Message,
    MessageAttachment,
    MessageAttachmentContent,
    MessageReceipt,
    User,
    now,
)
from app.schemas import ReactionUpdate
from app.schemas.encryption import EncryptionEnvelope, validate_ciphertext
from app.services.chat import member_or_403, message_dict
from app.services.media_service import (
    DatabaseAttachmentResponse,
    download_mime,
    s3_key,
    save,
)
from app.services.media_service import target as media_target
from app.services.media_service import waveform as media_waveform
from app.services.message_encryption import validated_envelope
from app.services.message_state import (
    conversation_users,
    expired,
    message_details,
    stamp_message,
    toggle_message_reaction,
    validate_reply,
    visible_message,
)
from app.services.receipts import advance, notify
from app.services.storage_service import S3AttachmentResponse, get_s3_storage
from app.services.ws_manager import manager

router = APIRouter(prefix="/api/conversations", tags=["messages"])
attachments_router = APIRouter(prefix="/api/attachments", tags=["attachments"])
logger = logging.getLogger(__name__)


@router.get("/{chat_id}/messages")
def messages(
    chat_id: str,
    before: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    member_or_403(db, chat_id, user.id)
    query = select(Message).where(Message.conversation_id == chat_id, visible_message())
    if before:
        cursor = db.get(Message, before)
        if not cursor or cursor.conversation_id != chat_id:
            raise HTTPException(400, "Invalid history cursor")
        query = query.where(
            (Message.created_at < cursor.created_at)
            | ((Message.created_at == cursor.created_at) & (Message.id < cursor.id))
        )
    rows = db.scalars(
        query.order_by(Message.created_at.desc(), Message.id.desc()).limit(200)
    ).all()
    rows.reverse()
    message_ids = [m.id for m in rows]
    receipt_rows = (
        db.scalars(
            select(MessageReceipt).where(MessageReceipt.message_id.in_(message_ids))
        ).all()
        if message_ids
        else []
    )
    statuses: dict[str, list[str]] = {}
    for receipt in receipt_rows:
        statuses.setdefault(receipt.message_id, []).append(receipt.status)
    attachment_rows = (
        db.scalars(
            select(MessageAttachment).where(
                MessageAttachment.message_id.in_(message_ids)
            )
        ).all()
        if message_ids
        else []
    )
    attachments: dict[str, list[MessageAttachment]] = {}
    for item in attachment_rows:
        attachments.setdefault(item.message_id, []).append(item)
    details = message_details(db, rows)
    return [
        message_dict(
            db,
            msg,
            statuses.get(msg.id, []),
            attachments.get(msg.id, []),
            details[msg.id],
        )
        for msg in rows
    ]


@router.post("/{chat_id}/messages/{message_id}/reactions")
async def react(
    chat_id: str,
    message_id: str,
    body: ReactionUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    event = toggle_message_reaction(db, user, chat_id, message_id, body.emoji)
    await manager.broadcast(conversation_users(db, chat_id), event)
    return event


@router.post("/{chat_id}/read")
async def read(
    chat_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    member_or_403(db, chat_id, user.id)
    updates = advance(db, user.id, chat_id)
    await notify(updates)
    return {"updated": len(updates)}


@router.post("/{chat_id}/messages/media", status_code=201)
async def upload_media(
    chat_id: str,
    request: Request,
    file: UploadFile = File(...),
    attachment_type: str = Form(...),
    content: str = Form(""),
    encryption_metadata: str | None = Form(None),
    duration_ms: int | None = Form(None),
    waveform: str | None = Form(None),
    client_temp_id: str | None = Form(None),
    reply_to_message_id: str | None = Form(None),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    limits: SlidingWindow = Depends(get_limiter),
):
    member_or_403(db, chat_id, user.id)
    limits.check(request, "media", 20, user.id)
    client_temp_id = (client_temp_id or "").strip() or None
    envelope = None
    if encryption_metadata is not None:
        try:
            envelope = EncryptionEnvelope.model_validate_json(encryption_metadata)
            validate_ciphertext(content)
        except ValueError:
            raise HTTPException(400, "Invalid encrypted attachment envelope") from None
        if waveform:
            raise HTTPException(400, "Encrypted waveform must be in the envelope")
    if (
        (envelope is None and len(content) > 2000)
        or "\x00" in content
        or (client_temp_id and (len(client_temp_id) > 100 or "\x00" in client_temp_id))
    ):
        raise HTTPException(400, "Invalid caption or message ID")
    if attachment_type == "voice":
        if duration_ms is None or not 0 < duration_ms <= 300000:
            raise HTTPException(400, "Invalid voice duration")
    elif duration_ms is not None:
        raise HTTPException(400, "Duration only applies to voice notes")
    normalized_waveform = media_waveform(waveform, attachment_type)
    validate_reply(db, chat_id, reply_to_message_id)
    if client_temp_id:
        existing = db.scalar(
            select(Message).where(
                Message.conversation_id == chat_id,
                Message.sender_id == user.id,
                Message.client_temp_id == client_temp_id,
            )
        )
        if existing:
            if expired(existing):
                raise HTTPException(404, "Message unavailable")
            return message_dict(db, existing)
    db.rollback()
    staged_key, name, mime, size, attachment_type = await save(
        file, attachment_type, encrypted=envelope is not None
    )
    path = media_target(staged_key)
    storage = get_s3_storage() if settings.media_storage == "s3" else None
    key = staged_key
    uploaded = False
    try:
        member_or_403(db, chat_id, user.id)
        validate_reply(db, chat_id, reply_to_message_id)
        chat = db.get(Conversation, chat_id)
        if storage is not None:
            key = s3_key(chat.id, name)
            db.rollback()
            with CancelScope(shield=True), path.open("rb") as data:
                uploaded = True
                await storage.upload_file(key, data, mime)
            member_or_403(db, chat_id, user.id)
            validate_reply(db, chat_id, reply_to_message_id)
            chat = db.get(Conversation, chat_id)
        peers = conversation_users(db, chat_id)
        metadata = validated_envelope(db, user.id, peers, envelope)
        message = Message(
            is_encrypted=metadata is not None,
            encryption_metadata=metadata,
            conversation_id=chat_id,
            sender_id=user.id,
            content=content.strip(),
            message_type=attachment_type,
            client_temp_id=client_temp_id,
            reply_to_message_id=reply_to_message_id,
            is_reply=reply_to_message_id is not None,
        )
        stamp_message(message, chat.disappearing_timer_seconds)
        db.add(message)
        db.flush()
        attachment = MessageAttachment(
            message_id=message.id,
            storage_key=key,
            original_filename=name,
            mime_type=mime,
            attachment_type=attachment_type,
            size_bytes=size,
            duration_ms=duration_ms,
            waveform_json=normalized_waveform,
        )
        db.add(attachment)
        if settings.media_storage == "database":
            data = path.read_bytes()
            db.flush()
            db.add(MessageAttachmentContent(attachment_id=attachment.id, data=data))
        for peer in peers:
            if peer != user.id:
                db.add(
                    MessageReceipt(
                        message_id=message.id,
                        user_id=peer,
                        status="delivered" if manager.sockets(peer, db) else "sent",
                    )
                )
        chat.updated_at = now()
        result = message_dict(db, message)
        await manager.broadcast(
            peers, {"type": "message:new", "message": result}, db=db
        )
        db.commit()
    except BaseException as exc:
        db.rollback()
        path.unlink(missing_ok=True)
        if uploaded:
            try:
                with CancelScope(shield=True):
                    await storage.delete_file(key)
            except (BotoCoreError, ClientError):
                logger.warning("Could not clean up failed attachment upload")
        if isinstance(exc, (BotoCoreError, ClientError)):
            raise HTTPException(503, "Attachment storage unavailable") from None
        raise
    finally:
        if storage is not None or settings.media_storage == "database":
            path.unlink(missing_ok=True)
    return result


@attachments_router.get("/{attachment_id}")
async def get_attachment(
    attachment_id: str,
    request: Request,
    download: int = 0,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    attachment = db.get(MessageAttachment, attachment_id)
    if not attachment:
        raise HTTPException(404, "Attachment not found")
    message = db.get(Message, attachment.message_id)
    if not message or expired(message):
        raise HTTPException(404, "Attachment not found")
    member_or_403(db, message.conversation_id, user.id)
    filename = attachment.original_filename.replace('"', "").replace("\\", "")
    disposition = (
        "attachment" if download or attachment.attachment_type == "file" else "inline"
    )
    headers = {
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'",
        "Cache-Control": "private, no-store"
        if message.expires_at
        else "private, max-age=3600",
    }
    response_options = {
        "media_type": download_mime(filename, attachment.mime_type)
        if disposition == "attachment"
        else attachment.mime_type,
        "filename": filename,
        "content_disposition_type": disposition,
        "headers": headers,
    }
    if attachment.storage_key.startswith("attachments/"):
        headers["Content-Disposition"] = (
            f"{disposition}; filename*=UTF-8''{quote(filename, safe='')}"
        )
        try:
            item = await get_s3_storage().get_object_stream(
                attachment.storage_key, request.headers.get("range")
            )
        except (BotoCoreError, ClientError):
            raise HTTPException(503, "Attachment storage unavailable") from None
        return S3AttachmentResponse(item, response_options["media_type"], headers)
    if settings.media_storage in {"database", "s3"}:
        stored = db.get(MessageAttachmentContent, attachment.id)
        if stored is not None:
            headers["ETag"] = f'"{attachment.id}"'
            headers["Last-Modified"] = format_datetime(
                attachment.created_at, usegmt=True
            )
            return DatabaseAttachmentResponse(stored.data, **response_options)
    path = media_target(attachment.storage_key)
    if not path.is_file():
        raise HTTPException(404, "Attachment unavailable")
    return FileResponse(path, **response_options)
