import json

from fastapi import HTTPException
from sqlalchemy import func, insert, select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.models import (
    Conversation,
    ConversationMember,
    Message,
    MessageAttachment,
    MessageReceipt,
    User,
)
from app.services.message_state import message_details, visible_message
from app.services.ws_manager import manager


def member_or_403(
    db: Session, conversation_id: str, user_id: str
) -> ConversationMember:
    member = db.scalar(
        select(ConversationMember).where(
            ConversationMember.conversation_id == conversation_id,
            ConversationMember.user_id == user_id,
        )
    )
    if not member:
        raise HTTPException(403, "Not a conversation member")
    return member


def get_or_create_direct(db: Session, user_id: str, peer_id: str) -> Conversation:
    key = ":".join(sorted((user_id, peer_id)))
    chat = db.scalar(
        sqlite_insert(Conversation)
        .values(type="direct", created_by=user_id, direct_key=key)
        .on_conflict_do_nothing(index_elements=[Conversation.direct_key])
        .returning(Conversation)
    )
    if chat is None:
        return db.scalars(
            select(Conversation).where(Conversation.direct_key == key)
        ).one()
    db.execute(
        insert(ConversationMember).values(
            [
                {"conversation_id": chat.id, "user_id": user_id, "role": "admin"},
                {"conversation_id": chat.id, "user_id": peer_id, "role": "member"},
            ]
        )
    )
    return chat


def user_dict(user: User) -> dict:
    return {
        key: getattr(user, key)
        for key in (
            "id",
            "username",
            "display_name",
            "avatar_color",
            "avatar_initials",
            "bio",
            "is_online",
            "last_seen",
        )
    }


def attachment_dict(item: MessageAttachment) -> dict:
    import json

    return {
        "id": item.id,
        "url": f"/api/attachments/{item.id}",
        "original_filename": item.original_filename,
        "mime_type": item.mime_type,
        "attachment_type": item.attachment_type,
        "size_bytes": item.size_bytes,
        "duration_ms": item.duration_ms,
        "waveform": json.loads(item.waveform_json) if item.waveform_json else None,
    }


def message_dict(
    db: Session,
    msg: Message,
    statuses: list[str] | None = None,
    attachments: list[MessageAttachment] | None = None,
    details: tuple | None = None,
) -> dict:
    if statuses is None:
        receipts = db.scalars(
            select(MessageReceipt).where(MessageReceipt.message_id == msg.id)
        ).all()
        statuses = [receipt.status for receipt in receipts]
    if attachments is None:
        attachments = list(
            db.scalars(
                select(MessageAttachment).where(MessageAttachment.message_id == msg.id)
            ).all()
        )
    rank = {"sent": 0, "delivered": 1, "read": 2}
    status = min(statuses, key=lambda s: rank[s], default="sent")
    reactions, reply_to = (
        details if details is not None else message_details(db, [msg])[msg.id]
    )
    return {
        "id": msg.id,
        "conversation_id": msg.conversation_id,
        "sender_id": msg.sender_id,
        "content": msg.content,
        "is_encrypted": msg.is_encrypted,
        "encryption_metadata": json.loads(msg.encryption_metadata)
        if msg.encryption_metadata
        else None,
        "story_reply_preview": json.loads(msg.story_reply_preview)
        if msg.story_reply_preview
        else None,
        "message_type": msg.message_type,
        "client_temp_id": msg.client_temp_id,
        "created_at": msg.created_at,
        "status": status,
        "attachments": [attachment_dict(a) for a in attachments],
        "reactions": reactions,
        "reply_to": reply_to,
        "expires_at": msg.expires_at,
    }


def conversation_dict(db: Session, chat: Conversation, user_id: str) -> dict:
    members = db.scalars(
        select(ConversationMember).where(ConversationMember.conversation_id == chat.id)
    ).all()
    users = db.scalars(
        select(User).where(User.id.in_([member.user_id for member in members]))
    ).all()
    latest = db.scalar(
        select(Message)
        .where(Message.conversation_id == chat.id, visible_message())
        .order_by(Message.created_at.desc(), Message.id.desc())
        .limit(1)
    )
    unread = db.scalar(
        select(MessageReceipt)
        .join(Message)
        .where(
            Message.conversation_id == chat.id,
            MessageReceipt.user_id == user_id,
            MessageReceipt.status != "read",
            visible_message(),
        )
        .with_only_columns(func.count())
    )
    online = manager.online_users(db, [member.user_id for member in members])
    roles = {member.user_id: member.role for member in members}
    other = next((u for u in users if u.id != user_id), None)
    return {
        "id": chat.id,
        "type": chat.type,
        "name": chat.name or (other.display_name if other else "Chat"),
        "avatar_color": chat.avatar_color
        or (other.avatar_color if other else "#2C6BED"),
        "updated_at": chat.updated_at,
        "members": [
            {**user_dict(u), "is_online": u.id in online, "role": roles[u.id]}
            for u in users
        ],
        "last_message": message_dict(db, latest) if latest else None,
        "unread_count": unread or 0,
        "disappearing_timer_seconds": chat.disappearing_timer_seconds,
    }
