from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import get_current_user
from app.models import (
    Contact,
    Conversation,
    ConversationMember,
    Message,
    MessageReceipt,
    User,
    now,
)
from app.schemas import (
    DirectCreate,
    GroupCreate,
    MemberCreate,
    MemberRoleUpdate,
    TimerUpdate,
)
from app.services.chat import conversation_dict, member_or_403, message_dict, user_dict
from app.services.group_call_manager import group_calls
from app.services.listing import list_for_user
from app.services.message_state import TIMER_LABELS, conversation_users
from app.services.user_lookup import USER_NOT_FOUND, find_user_by_identifier
from app.services.ws_manager import manager

router = APIRouter(prefix="/api/conversations", tags=["conversations"])


@router.get("")
async def list_conversations(
    user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    chats = list_for_user(db, user.id)
    for chat in chats:
        if chat["type"] == "group":
            room = group_calls.by_conversation.get(chat["id"])
            chat["active_call"] = room.snapshot() if room else None
    return chats


@router.get("/{chat_id}/active-call")
async def active_call(
    chat_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    member_or_403(db, chat_id, user.id)
    room = group_calls.by_conversation.get(chat_id)
    return {"active_call": room.snapshot() if room else None}


@router.post("/direct")
def direct(
    body: DirectCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if body.user_id == user.id or not db.get(User, body.user_id):
        raise HTTPException(400, "Invalid recipient")
    key = ":".join(sorted((user.id, body.user_id)))
    existing = db.scalar(select(Conversation).where(Conversation.direct_key == key))
    if existing:
        return conversation_dict(db, existing, user.id)
    chat = Conversation(type="direct", created_by=user.id, direct_key=key)
    db.add(chat)
    db.flush()
    db.add_all(
        [
            ConversationMember(conversation_id=chat.id, user_id=user.id, role="admin"),
            ConversationMember(conversation_id=chat.id, user_id=body.user_id),
        ]
    )
    db.commit()
    return conversation_dict(db, chat, user.id)


@router.post("/group")
async def group(
    body: GroupCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ids = set(body.member_ids) - {user.id}
    if (
        not ids
        or len(ids) > 50
        or len(db.scalars(select(User).where(User.id.in_(ids))).all()) != len(ids)
    ):
        raise HTTPException(400, "Invalid group members")
    chat = Conversation(
        type="group", name=body.name.strip(), created_by=user.id, avatar_color="#6472C2"
    )
    if not chat.name:
        raise HTTPException(400, "Group name required")
    db.add(chat)
    db.flush()
    db.add_all(
        ConversationMember(
            conversation_id=chat.id,
            user_id=uid,
            role="admin" if uid == user.id else "member",
        )
        for uid in ids | {user.id}
    )
    db.commit()
    result = conversation_dict(db, chat, user.id)
    await publish_group(result, added_ids=ids)
    return result


def admin_chat(
    db: Session, chat_id: str, user_id: str
) -> tuple[Conversation, dict[str, ConversationMember]]:
    # Acquire the write lock before reading privileges and counting admins.
    # SQLite ignores SELECT FOR UPDATE, so take its write lock with a no-op update.
    if db.get_bind().dialect.name == "sqlite":
        db.execute(
            update(Conversation)
            .where(Conversation.id == chat_id)
            .values(id=Conversation.id)
        )
        chat = db.get(Conversation, chat_id)
    else:
        chat = db.get(Conversation, chat_id, with_for_update=True)
    if chat is None:
        raise HTTPException(404, "Group not found")
    members = {
        member.user_id: member
        for member in db.scalars(
            select(ConversationMember).where(
                ConversationMember.conversation_id == chat_id
            )
        )
    }
    if user_id not in members:
        raise HTTPException(403, "Not a conversation member")
    if chat.type != "group":
        raise HTTPException(400, "This conversation is not a group.")
    if members[user_id].role != "admin":
        raise HTTPException(403, "Admin required")
    return chat, members


def group_message(
    db: Session, chat: Conversation, actor_id: str, content: str, member_ids
) -> dict:
    when = now()
    message = Message(
        conversation_id=chat.id,
        sender_id=actor_id,
        message_type="system",
        content=content,
        created_at=when,
    )
    db.add(message)
    db.flush()
    db.add_all(
        MessageReceipt(
            message_id=message.id,
            user_id=member_id,
            status="delivered" if manager.sockets(member_id) else "sent",
        )
        for member_id in member_ids
        if member_id != actor_id
    )
    chat.updated_at = when
    return message_dict(db, message)


@router.patch("/{chat_id}/disappearing-timer")
async def change_timer(
    chat_id: str,
    body: TimerUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    member_or_403(db, chat_id, user.id)
    seconds = body.timer_seconds
    if seconds is not None and seconds not in TIMER_LABELS:
        raise HTTPException(400, "Unsupported disappearing message timer")
    chat = db.scalar(
        update(Conversation)
        .where(Conversation.id == chat_id)
        .values(id=Conversation.id)
        .returning(Conversation)
    )
    member = member_or_403(db, chat_id, user.id)
    if chat.type == "group" and member.role != "admin":
        raise HTTPException(403, "Only admins can change this")
    event = {
        "type": "conversation:timer_updated",
        "conversation_id": chat_id,
        "disappearing_timer_seconds": seconds,
    }
    if chat.disappearing_timer_seconds == seconds:
        return event
    chat.disappearing_timer_seconds = seconds
    peers = conversation_users(db, chat_id)
    change = (
        "turned off disappearing messages"
        if seconds is None
        else (f"set disappearing messages to {TIMER_LABELS[seconds]}")
    )
    message = group_message(db, chat, user.id, f"{user.display_name} {change}", peers)
    db.commit()
    await manager.broadcast(peers, event)
    await manager.broadcast(peers, {"type": "message:new", "message": message})
    return event


async def publish_group(
    result: dict, *, added_ids=(), message: dict | None = None
) -> None:
    members = result["members"]
    recipients = [member["id"] for member in members]
    room = group_calls.by_conversation.get(result["id"])
    await manager.broadcast(
        recipients,
        {
            "type": "group:updated",
            "conversation_id": result["id"],
            "conversation": {
                **{
                    key: value for key, value in result.items() if key != "unread_count"
                },
                "active_call": room.snapshot() if room else None,
            },
            "members": members,
            "added_user_ids": sorted(added_ids),
        },
    )
    if message:
        await manager.broadcast(recipients, {"type": "message:new", "message": message})


@router.post("/{chat_id}/members")
async def add_member(
    chat_id: str,
    body: MemberCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    chat, members = admin_chat(db, chat_id, user.id)
    ids = list(
        dict.fromkeys([*([body.user_id] if body.user_id else []), *body.user_ids])
    )
    identifiers = list(
        dict.fromkeys(
            [*([body.identifier] if body.identifier else []), *body.identifiers]
        )
    )
    requested_count = len(ids) + len(identifiers)
    if not 1 <= requested_count <= 50:
        raise HTTPException(422, "Choose between 1 and 50 users.")
    users = {
        other.id: other for other in db.scalars(select(User).where(User.id.in_(ids)))
    }
    not_found = [user_id for user_id in ids if user_id not in users]
    for identifier in identifiers:
        other = find_user_by_identifier(db, identifier)
        if other is None:
            not_found.append(identifier)
        else:
            users[other.id] = other
    if requested_count == 1 and not_found:
        raise HTTPException(404, USER_NOT_FOUND)

    added = [other for other in users.values() if other.id not in members]
    skipped = [other for other in users.values() if other.id in members]
    if len(members) + len(added) > 51:
        raise HTTPException(400, "Group is full")
    for other in added:
        db.add(
            ConversationMember(conversation_id=chat_id, user_id=other.id, role="member")
        )
    if body.save_to_contacts:
        rows = [
            {"owner_id": user.id, "contact_user_id": other.id}
            for other in users.values()
            if other.id != user.id
        ]
        if rows:
            insert = (
                sqlite_insert if db.get_bind().dialect.name == "sqlite" else pg_insert
            )
            db.execute(
                insert(Contact)
                .values(rows)
                .on_conflict_do_nothing(
                    index_elements=[Contact.owner_id, Contact.contact_user_id]
                )
            )
    added_ids = {other.id for other in added}
    message = None
    if added:
        names = [other.display_name for other in added]
        label = (
            names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]
        )
        message = group_message(
            db,
            chat,
            user.id,
            f"{user.display_name} added {label}",
            set(members) | added_ids,
        )
    result = conversation_dict(db, chat, user.id)
    db.commit()
    if message:
        await publish_group(result, added_ids=added_ids, message=message)
    return {
        **result,
        "added_members": [{**user_dict(other), "role": "member"} for other in added],
        "skipped_already_in_group": [user_dict(other) for other in skipped],
        "not_found_identifiers": not_found,
    }


@router.patch("/{chat_id}/members/{member_id}/role")
async def update_member_role(
    chat_id: str,
    member_id: str,
    body: MemberRoleUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    chat, members = admin_chat(db, chat_id, user.id)
    target = members.get(member_id)
    if target is None:
        raise HTTPException(404, "Member not found")
    if target.role == body.role:
        return conversation_dict(db, chat, user.id)
    if target.role == "admin" and sum(m.role == "admin" for m in members.values()) == 1:
        raise HTTPException(
            400, "Cannot demote the last admin. Promote another member to admin first."
        )
    other = db.get(User, member_id)
    target.role = body.role
    action = (
        f"made {other.display_name} an admin"
        if body.role == "admin"
        else f"dismissed {other.display_name} as admin"
    )
    message = group_message(db, chat, user.id, f"{user.display_name} {action}", members)
    result = conversation_dict(db, chat, user.id)
    db.commit()
    await publish_group(result, message=message)
    return result


@router.delete("/{chat_id}/members/{member_id}")
async def remove_member(
    chat_id: str,
    member_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    chat, members = admin_chat(db, chat_id, user.id)
    target = members.get(member_id)
    if not target:
        raise HTTPException(404, "Member not found")
    if target.role == "admin" and sum(m.role == "admin" for m in members.values()) == 1:
        raise HTTPException(
            400, "Promote another member to admin before removing the last admin."
        )
    other = db.get(User, member_id)
    db.delete(target)
    message = group_message(
        db,
        chat,
        user.id,
        f"{user.display_name} removed {other.display_name}",
        set(members) - {member_id},
    )
    result = conversation_dict(db, chat, user.id)
    db.commit()
    await group_calls.evict(chat_id, member_id)
    await manager.send(
        member_id,
        {
            "type": "group:removed",
            "conversation_id": chat_id,
            "name": result["name"],
            "updated_at": result["updated_at"],
        },
    )
    await publish_group(result, message=message)
    return result
