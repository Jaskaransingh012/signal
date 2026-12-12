import asyncio
import logging
from pathlib import Path

from botocore.exceptions import BotoCoreError, ClientError
from sqlalchemy import delete, select
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import UPLOAD_DIR
from app.core.database import SessionLocal
from app.models import Message, MessageAttachment, now
from app.services.message_state import conversation_users
from app.services.storage_service import get_s3_storage
from app.services.ws_manager import manager

logger = logging.getLogger(__name__)


async def expire_messages() -> int:
    notices: dict[str, list[str]] = {}
    recipients = {}
    with SessionLocal.begin() as db:
        rows = db.execute(
            select(Message.id, Message.conversation_id)
            .where(Message.expires_at <= now())
            .order_by(Message.expires_at, Message.id)
            .limit(250)
        ).all()
        attachments: dict[str, list[str]] = {}
        for message_id, key in db.execute(
            select(MessageAttachment.message_id, MessageAttachment.storage_key).where(
                MessageAttachment.message_id.in_([row.id for row in rows])
            )
        ):
            attachments.setdefault(message_id, []).append(key)
        removed = []
        for message_id, chat_id in rows:
            try:
                for key in attachments.get(message_id, ()):
                    if key.startswith("attachments/"):
                        await get_s3_storage().delete_file(key)
                        continue
                    if not key or Path(key).name != key or key in (".", ".."):
                        logger.error(
                            "Invalid storage key for expired message %s", message_id
                        )
                        continue
                    # Unlink the upload entry itself, without following symlink targets.
                    (UPLOAD_DIR / key).unlink(missing_ok=True)
            except (OSError, BotoCoreError, ClientError):
                logger.exception(
                    "Could not remove attachment for expired message %s", message_id
                )
                continue  # Keep the database reference so a later sweep can retry.
            removed.append(message_id)
            notices.setdefault(chat_id, []).append(message_id)
        if removed:
            db.execute(delete(Message).where(Message.id.in_(removed)))
            recipients = {
                chat_id: conversation_users(db, chat_id) for chat_id in notices
            }
    for chat_id, message_ids in notices.items():
        await manager.broadcast(
            recipients[chat_id],
            {
                "type": "messages:expired",
                "conversation_id": chat_id,
                "message_ids": message_ids,
            },
        )
    return sum(map(len, notices.values()))


async def expiration_worker() -> None:
    while True:
        try:
            await expire_messages()
        except SQLAlchemyError:
            logger.exception("Could not sweep expired messages")
        await asyncio.sleep(5)
