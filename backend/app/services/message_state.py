import json
import unicodedata
from datetime import timedelta

from fastapi import HTTPException
from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

from app.models import (
    ConversationMember,
    Message,
    MessageAttachment,
    MessageReaction,
    User,
    now,
)

TIMER_LABELS = {
    30: "30 seconds",
    300: "5 minutes",
    3600: "1 hour",
    86400: "1 day",
    604800: "1 week",
}


def visible_message():
    return or_(Message.expires_at.is_(None), Message.expires_at > now())


def expired(message: Message) -> bool:
    return message.expires_at is not None and message.expires_at <= now()


def validate_reply(db: Session, chat_id: str, target_id: str | None) -> None:
    if target_id is None:
        return
    if not 1 <= len(target_id) <= 36 or not db.scalar(
        select(Message.id).where(
            Message.id == target_id,
            Message.conversation_id == chat_id,
            visible_message(),
        )
    ):
        raise HTTPException(404, "Original message unavailable")


def stamp_message(message: Message, seconds: int | None) -> None:
    if seconds is not None and message.message_type != "system":
        message.created_at = message.created_at or now()
        message.expires_at = message.created_at + timedelta(seconds=seconds)


def message_details(db: Session, messages) -> dict:
    if not messages:
        return {}
    details = {message.id: ([], None) for message in messages}
    for reaction, user in db.execute(
        select(MessageReaction, User)
        .join(User, User.id == MessageReaction.user_id)
        .where(MessageReaction.message_id.in_(details))
        .order_by(MessageReaction.created_at, MessageReaction.id)
    ):
        details[reaction.message_id][0].append(
            {
                "emoji": reaction.emoji,
                "user_id": user.id,
                "display_name": user.display_name,
                "avatar_color": user.avatar_color,
                "avatar_initials": user.avatar_initials,
            }
        )
    targets = {
        message.reply_to_message_id
        for message in messages
        if message.reply_to_message_id
    }
    quotes = {}
    if targets:
        attachment_name = (
            select(MessageAttachment.original_filename)
            .where(MessageAttachment.message_id == Message.id)
            .order_by(MessageAttachment.id)
            .limit(1)
            .scalar_subquery()
        )
        for message, name, filename in db.execute(
            select(Message, User.display_name, attachment_name)
            .join(User, User.id == Message.sender_id)
            .where(Message.id.in_(targets), visible_message())
        ):
            quotes[message.id] = (
                message.conversation_id,
                {
                    "id": message.id,
                    "sender_id": message.sender_id,
                    "sender_name": name,
                    "content": message.content
                    if message.is_encrypted
                    else (
                        message.content[:240] if message.message_type != "call" else ""
                    ),
                    "is_encrypted": message.is_encrypted,
                    "encryption_metadata": json.loads(message.encryption_metadata)
                    if message.encryption_metadata
                    else None,
                    "message_type": message.message_type,
                    "attachment_name": filename,
                    "expires_at": message.expires_at,
                    "is_unavailable": False,
                },
            )
    for message in messages:
        if message.reply_to_message_id or message.is_reply:
            chat_id, quote = quotes.get(message.reply_to_message_id, (None, None))
            if chat_id != message.conversation_id:
                quote = {
                    "id": None,
                    "sender_id": None,
                    "sender_name": None,
                    "content": "",
                    "message_type": None,
                    "attachment_name": None,
                    "expires_at": None,
                    "is_unavailable": True,
                }
            details[message.id] = (details[message.id][0], quote)
    return details


def toggle_message_reaction(
    db: Session,
    current_user: User | str,
    conversation_id: str,
    message_id: str,
    emoji: str,
    *,
    commit: bool = True,
) -> dict:
    from app.services.chat import member_or_403

    user_id = current_user if isinstance(current_user, str) else current_user.id
    member_or_403(db, conversation_id, user_id)
    if not isinstance(emoji, str):
        raise HTTPException(400, "Invalid reaction")
    trimmed = emoji.strip()
    if not 1 <= len(trimmed) <= 16 or any(
        char in "<>&"
        or (unicodedata.category(char).startswith("C") and char != "\u200d")
        for char in emoji
    ):
        raise HTTPException(400, "Invalid reaction")
    emoji = trimmed
    # Lock the message before reading the user’s reaction, including on SQLite.
    message = db.scalar(
        update(Message)
        .where(
            Message.conversation_id == conversation_id,
            Message.id == message_id,
            Message.message_type != "system",
            visible_message(),
        )
        .values(id=Message.id)
        .returning(Message)
    )
    if not message or expired(message):
        raise HTTPException(404, "Message unavailable")
    member_or_403(db, conversation_id, user_id)
    reaction = db.scalar(
        select(MessageReaction).where(
            MessageReaction.message_id == message_id, MessageReaction.user_id == user_id
        )
    )
    if reaction is None:
        db.add(MessageReaction(message_id=message_id, user_id=user_id, emoji=emoji))
    elif reaction.emoji == emoji:
        db.delete(reaction)
    else:
        reaction.emoji = emoji
    db.flush()
    reactions = message_details(db, [message])[message.id][0]
    if commit:
        db.commit()
    return {
        "type": "message:reaction_updated",
        "conversation_id": conversation_id,
        "message_id": message_id,
        "reactions": reactions,
    }


def conversation_users(db: Session, chat_id: str) -> list[str]:
    return list(
        db.scalars(
            select(ConversationMember.user_id).where(
                ConversationMember.conversation_id == chat_id
            )
        )
    )
