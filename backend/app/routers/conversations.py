from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import get_current_user
from app.models import Conversation, ConversationMember, Message, User, now
from app.schemas import DirectCreate, GroupCreate, MemberCreate
from app.services.chat import conversation_dict, member_or_403
from app.services.listing import list_for_user
from app.services.ws_manager import manager

router = APIRouter(prefix="/api/conversations", tags=["conversations"])


@router.get("")
def list_conversations(
    user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    return list_for_user(db, user.id)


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
    await manager.broadcast(
        list(ids), {"type": "group:updated", "conversation_id": chat.id}
    )
    return result


def admin_chat(db: Session, chat_id: str, user_id: str) -> Conversation:
    member = member_or_403(db, chat_id, user_id)
    chat = db.get(Conversation, chat_id, with_for_update=True)
    if not chat or chat.type != "group":
        raise HTTPException(404, "Group not found")
    if member.role != "admin":
        raise HTTPException(403, "Admin required")
    return chat


@router.post("/{chat_id}/members")
async def add_member(
    chat_id: str,
    body: MemberCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    chat = admin_chat(db, chat_id, user.id)
    other = db.get(User, body.user_id)
    if not other:
        raise HTTPException(404, "User not found")
    if db.scalar(
        select(ConversationMember).where(
            ConversationMember.conversation_id == chat_id,
            ConversationMember.user_id == other.id,
        )
    ):
        raise HTTPException(400, "Already a member")
    if (
        db.scalar(
            select(func.count())
            .select_from(ConversationMember)
            .where(ConversationMember.conversation_id == chat_id)
        )
        >= 51
    ):
        raise HTTPException(400, "Group is full")
    db.add(ConversationMember(conversation_id=chat_id, user_id=other.id))
    db.add(
        Message(
            conversation_id=chat_id,
            sender_id=user.id,
            message_type="system",
            content=f"{user.display_name} added {other.display_name}",
        )
    )
    chat.updated_at = now()
    db.commit()
    result = conversation_dict(db, chat, user.id)
    await manager.broadcast(
        [m["id"] for m in result["members"]],
        {"type": "group:updated", "conversation_id": chat_id},
    )
    return result


@router.delete("/{chat_id}/members/{member_id}")
async def remove_member(
    chat_id: str,
    member_id: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    chat = admin_chat(db, chat_id, user.id)
    target = db.scalar(
        select(ConversationMember).where(
            ConversationMember.conversation_id == chat_id,
            ConversationMember.user_id == member_id,
        )
    )
    if not target:
        raise HTTPException(404, "Member not found")
    if (
        target.role == "admin"
        and db.scalar(
            select(func.count())
            .select_from(ConversationMember)
            .where(
                ConversationMember.conversation_id == chat_id,
                ConversationMember.role == "admin",
            )
        )
        <= 1
    ):
        raise HTTPException(400, "Cannot remove last admin")
    other = db.get(User, member_id)
    db.delete(target)
    db.add(
        Message(
            conversation_id=chat_id,
            sender_id=user.id,
            message_type="system",
            content=f"{user.display_name} removed {other.display_name}",
        )
    )
    chat.updated_at = now()
    db.commit()
    result = conversation_dict(db, chat, user.id)
    await manager.broadcast(
        [m["id"] for m in result["members"]] + [member_id],
        {"type": "group:updated", "conversation_id": chat_id},
    )
    return result
