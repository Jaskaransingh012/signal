from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import (
    Conversation,
    ConversationMember,
    Message,
    MessageAttachment,
    MessageReceipt,
    User,
)
from app.services.chat import message_dict, user_dict
from app.services.message_state import message_details, visible_message
from app.services.ws_manager import manager


def list_for_user(db: Session, user_id: str) -> list[dict]:
    chats = db.scalars(
        select(Conversation)
        .join(ConversationMember)
        .where(ConversationMember.user_id == user_id)
        .order_by(Conversation.updated_at.desc())
    ).all()
    if not chats:
        return []
    ids = [chat.id for chat in chats]
    member_rows = db.scalars(
        select(ConversationMember).where(ConversationMember.conversation_id.in_(ids))
    ).all()
    users = {
        u.id: u
        for u in db.scalars(
            select(User).where(User.id.in_({m.user_id for m in member_rows}))
        ).all()
    }
    online = manager.online_users(db, list(users))
    latest_id = (
        select(Message.id)
        .where(Message.conversation_id == Conversation.id, visible_message())
        .order_by(Message.created_at.desc(), Message.id.desc())
        .limit(1)
        .scalar_subquery()
    )
    last_ids = [
        mid
        for mid in db.scalars(select(latest_id).where(Conversation.id.in_(ids))).all()
        if mid
    ]
    latest = (
        {
            msg.conversation_id: msg
            for msg in db.scalars(select(Message).where(Message.id.in_(last_ids))).all()
        }
        if last_ids
        else {}
    )
    latest_message_ids = [message.id for message in latest.values()]
    receipt_rows = (
        db.scalars(
            select(MessageReceipt).where(
                MessageReceipt.message_id.in_(latest_message_ids)
            )
        ).all()
        if latest_message_ids
        else []
    )
    receipt_by_message = {}
    for receipt in receipt_rows:
        receipt_by_message.setdefault(receipt.message_id, []).append(receipt.status)
    attachment_rows = (
        db.scalars(
            select(MessageAttachment).where(
                MessageAttachment.message_id.in_(latest_message_ids)
            )
        ).all()
        if latest_message_ids
        else []
    )
    attachments_by_message: dict[str, list[MessageAttachment]] = {}
    for item in attachment_rows:
        attachments_by_message.setdefault(item.message_id, []).append(item)
    unread_rows = db.execute(
        select(Message.conversation_id, func.count())
        .join(MessageReceipt, MessageReceipt.message_id == Message.id)
        .where(
            Message.conversation_id.in_(ids),
            MessageReceipt.user_id == user_id,
            MessageReceipt.status != "read",
            visible_message(),
        )
        .group_by(Message.conversation_id)
    ).all()
    unread = dict(unread_rows)
    by_chat = {chat.id: [] for chat in chats}
    for member in member_rows:
        by_chat[member.conversation_id].append(member)
    result = []
    details = message_details(db, list(latest.values()))
    for chat in chats:
        members = by_chat[chat.id]
        other = next((users[m.user_id] for m in members if m.user_id != user_id), None)
        last = latest.get(chat.id)
        last_payload = (
            message_dict(
                db,
                last,
                receipt_by_message.get(last.id, []),
                attachments_by_message.get(last.id, []),
                details[last.id],
            )
            if last
            else None
        )
        result.append(
            {
                "id": chat.id,
                "type": chat.type,
                "name": chat.name or (other.display_name if other else "Chat"),
                "avatar_color": chat.avatar_color
                or (other.avatar_color if other else "#2C6BED"),
                "updated_at": chat.updated_at,
                "members": [
                    {
                        **user_dict(users[m.user_id]),
                        "is_online": m.user_id in online,
                        "role": m.role,
                    }
                    for m in members
                ],
                "last_message": last_payload,
                "unread_count": unread.get(chat.id, 0),
                "disappearing_timer_seconds": chat.disappearing_timer_seconds,
            }
        )
    return result
