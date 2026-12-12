from sqlalchemy import select

from app.core.database import SessionLocal
from app.models import ConversationMember, User, now
from app.services.receipts import advance, notify
from app.services.ws_manager import manager


async def presence(user_id: str, online: bool) -> None:
    with SessionLocal() as db:
        user = db.get(User, user_id)
        if not user:
            return
        user.is_online = online
        if not online:
            user.last_seen = now()
        chats = list(
            db.scalars(
                select(ConversationMember.conversation_id).where(
                    ConversationMember.user_id == user_id
                )
            )
        )
        peers = set(
            db.scalars(
                select(ConversationMember.user_id).where(
                    ConversationMember.conversation_id.in_(chats)
                )
            )
        )
        if online:
            updated = advance(db, user_id)
        else:
            db.commit()
            updated = []
    await manager.broadcast(
        list(peers),
        {"type": "presence:update", "user_id": user_id, "is_online": online},
    )
    await notify(updated)
