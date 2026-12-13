from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.models import Message, MessageReceipt, now
from app.services.message_state import visible_message
from app.services.ws_manager import manager


def advance(
    db: Session, user_id: str, chat_id: str | None = None, *, commit: bool = True
) -> list[tuple[str, str, str]]:
    """Advance pending deliveries on connect or mark a conversation read."""
    messages = select(Message.id).where(visible_message())
    if chat_id is not None:
        messages = messages.where(Message.conversation_id == chat_id)
    query = update(MessageReceipt).where(
        MessageReceipt.user_id == user_id, MessageReceipt.message_id.in_(messages)
    )
    if chat_id is None:
        query = query.where(MessageReceipt.status == "sent").values(status="delivered")
    else:
        query = query.where(MessageReceipt.status != "read").values(status="read")
    ids = list(
        db.scalars(query.values(updated_at=now()).returning(MessageReceipt.message_id))
    )
    updates = []
    rank = {"sent": 0, "delivered": 1, "read": 2}
    for offset in range(0, len(ids), 500):
        rows = db.execute(
            select(Message.sender_id, Message.id, MessageReceipt.status)
            .join(MessageReceipt)
            .where(Message.id.in_(ids[offset : offset + 500]))
        )
        lowest = {}
        for sender, mid, status in rows:
            key = (sender, mid)
            if key not in lowest or rank[status] < rank[lowest[key]]:
                lowest[key] = status
        updates.extend(
            (sender, mid, status) for (sender, mid), status in lowest.items()
        )
    if commit:
        db.commit()
    return updates


async def notify(updates: list[tuple[str, str, str]]):
    for sender, mid, status in updates:
        await manager.send(
            sender, {"type": "receipt:update", "message_id": mid, "status": status}
        )
