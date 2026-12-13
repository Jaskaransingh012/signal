import json
import logging
from collections import defaultdict
from datetime import timedelta
from typing import Literal

from anyio import CancelScope
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session
from starlette.datastructures import UploadFile

from app.core.config import STORY_S3_PREFIX, settings
from app.core.database import get_db
from app.core.rate_limit import get_limiter
from app.core.security import get_current_user
from app.models import (
    Contact,
    Message,
    MessageReceipt,
    Story,
    StoryView,
    User,
    now,
    uid,
)
from app.schemas import MessageSend
from app.services.chat import get_or_create_direct, message_dict, user_dict
from app.services.media_service import save, target
from app.services.message_encryption import validated_envelope
from app.services.message_state import stamp_message
from app.services.storage_service import S3AttachmentResponse, get_s3_storage
from app.services.stories import (
    audience,
    can_view_story,
    contacts_for,
    live_story,
    story_by_id,
)
from app.services.ws_manager import manager

router = APIRouter(prefix="/api/stories", tags=["stories"])
logger = logging.getLogger(__name__)
MEDIA_EXTENSIONS = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "video/webm": ".webm",
    "video/mp4": ".mp4",
    "video/quicktime": ".mov",
}


class StoryInput(BaseModel):
    story_type: Literal["text", "image", "video"]
    text_content: str | None = Field(default=None, max_length=1000)
    background_style: Literal[
        "signal-blue", "sunset", "emerald", "midnight", "amber", "berry"
    ] = "signal-blue"
    font_style: Literal["sans", "serif", "mono"] = "sans"
    privacy_mode: Literal["contacts", "except", "only"] = "contacts"
    target_user_ids: list[str] = Field(default_factory=list, max_length=500)


class StoryReply(MessageSend):
    conversation_id: str = ""


def accessible(db, story_id, viewer_id, *, own=False):
    story = story_by_id(db, story_id)
    if story is None:
        raise HTTPException(404, "Story unavailable")
    if own and story.author_id != viewer_id:
        raise HTTPException(403, "Only the author can access this")
    if not own and not can_view_story(db, viewer_id, story):
        raise HTTPException(403, "Story unavailable to this account")
    return story


def view_count(db, story_id):
    return db.scalar(
        select(func.count())
        .select_from(StoryView)
        .where(StoryView.story_id == story_id)
    )


def story_dict(story, *, viewed=False, count=None):
    return {
        "id": story.id,
        "author_id": story.author_id,
        "story_type": story.story_type,
        "text_content": story.text_content,
        "background_style": story.background_style,
        "font_style": story.font_style,
        "created_at": story.created_at,
        "expires_at": story.expires_at,
        "media_url": f"/api/stories/{story.id}/media" if story.storage_key else None,
        "mime_type": story.mime_type,
        "is_viewed": viewed,
        **({"view_count": count} if count is not None else {}),
    }


async def create_story(db, user, body, file):
    targets = set(body.target_user_ids)
    caption = (body.text_content or "").strip()
    if "\x00" in caption or (body.story_type == "text" and (file or not caption)):
        raise HTTPException(400, "Invalid text story")
    if body.privacy_mode != "contacts" and (
        not targets or not targets <= contacts_for(db, user.id)
    ):
        raise HTTPException(400, "Select story recipients from your connections")
    if body.privacy_mode == "contacts" and targets:
        raise HTTPException(400, "The default audience does not take a recipient list")
    story = Story(
        id=uid(),
        author_id=user.id,
        story_type=body.story_type,
        text_content=caption or None,
        background_style=body.background_style if body.story_type == "text" else None,
        font_style=body.font_style,
        privacy_mode=body.privacy_mode,
        target_user_ids_json=json.dumps(sorted(targets)),
        created_at=now(),
    )
    story.expires_at = story.created_at + timedelta(hours=24)
    stage = None
    storage = None
    try:
        if body.story_type != "text":
            if not isinstance(file, UploadFile):
                raise HTTPException(400, "A story photo or video is required")
            if settings.media_storage != "s3":
                raise HTTPException(503, "Story media storage is unavailable")
            staged, _, mime, _, _ = await save(file, body.story_type, story=True)
            stage = target(staged)
            story.mime_type = mime
            story.storage_key = (
                f"{STORY_S3_PREFIX}/{user.id}/{story.id}{MEDIA_EXTENSIONS[mime]}"
            )
            storage = get_s3_storage()
            with CancelScope(shield=True), stage.open("rb") as data:
                await storage.upload_file(story.storage_key, data, mime)
        db.add(story)
        db.flush()
        recipients = list(audience(db, story))
        result = story_dict(story, count=0)
        await manager.broadcast(
            recipients,
            {"type": "story:new", "story_id": story.id, "author_id": user.id},
            db=db,
        )
        db.commit()
    except BaseException as exc:
        db.rollback()
        if storage is not None:
            try:
                with CancelScope(shield=True):
                    await storage.delete_file(story.storage_key)
            except (BotoCoreError, ClientError):
                logger.warning("Could not clean up a failed story upload")
        if isinstance(exc, (BotoCoreError, ClientError)):
            raise HTTPException(503, "Story media storage is unavailable") from None
        raise
    finally:
        if stage is not None:
            stage.unlink(missing_ok=True)
    return result


@router.post("", status_code=201)
async def post_story(
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_limiter().check(request, "story_create", 20, user.id)
    try:
        if request.headers.get("content-type", "").startswith("multipart/form-data"):
            async with request.form(
                max_files=1, max_fields=7, max_part_size=32768
            ) as form:
                data = dict(form)
                file = data.pop("file", None)
                data["target_user_ids"] = json.loads(data.get("target_user_ids", "[]"))
                return await create_story(
                    db, user, StoryInput.model_validate(data), file
                )
        data = await request.body()
        if len(data) > 32768:
            raise HTTPException(413, "Text story is too large")
        body = StoryInput.model_validate_json(data)
    except (ValueError, TypeError):
        raise HTTPException(400, "Invalid story fields") from None
    return await create_story(db, user, body, None)


@router.get("/feed")
def feed(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    stories = db.scalars(
        select(Story)
        .where(
            live_story(),
            (
                (Story.author_id == user.id)
                | Story.author_id.in_(
                    select(Contact.owner_id).where(Contact.contact_user_id == user.id)
                )
            ),
        )
        .order_by(Story.created_at.desc(), Story.id)
    ).all()
    viewed = set(
        db.scalars(
            select(StoryView.story_id).where(
                StoryView.viewer_id == user.id,
                StoryView.story_id.in_([s.id for s in stories]),
            )
        )
    )
    own = []
    groups = defaultdict(list)
    for story in stories:
        if story.author_id == user.id:
            own.append(story_dict(story, count=view_count(db, story.id)))
        elif can_view_story(db, user.id, story):
            groups[story.author_id].append(story_dict(story, viewed=story.id in viewed))
    contacts = [
        {"author": user_dict(db.get(User, author_id)), "stories": list(reversed(items))}
        for author_id, items in groups.items()
    ]
    contacts.sort(key=lambda group: all(item["is_viewed"] for item in group["stories"]))
    return {"my_stories": list(reversed(own)), "contact_stories": contacts}


@router.get("/{story_id}/media")
async def media(
    story_id: str,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    story = accessible(db, story_id, user.id)
    if not story.storage_key:
        raise HTTPException(404, "Story has no media")
    try:
        item = await get_s3_storage().get_object_stream(
            story.storage_key, request.headers.get("range")
        )
    except (BotoCoreError, ClientError):
        raise HTTPException(503, "Story media storage is unavailable") from None
    return S3AttachmentResponse(
        item,
        story.mime_type,
        {
            "Content-Disposition": "inline",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'",
            "Cache-Control": "private, no-store",
        },
    )


@router.post("/{story_id}/view")
async def view(
    story_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    story = accessible(db, story_id, user.id)
    if user.id == story.author_id:
        return {"viewed": False}
    view_id = db.scalar(
        sqlite_insert(StoryView)
        .values(story_id=story.id, viewer_id=user.id)
        .on_conflict_do_nothing(
            index_elements=[StoryView.story_id, StoryView.viewer_id]
        )
        .returning(StoryView.id)
    )
    count = view_count(db, story_id)
    if view_id is not None:
        await manager.send(
            story.author_id,
            {
                "type": "story:viewed",
                "story_id": story_id,
                "viewer": user_dict(user),
                "view_count": count,
            },
            db=db,
        )
    db.commit()
    return {"viewed": True}


@router.get("/{story_id}/viewers")
def viewers(
    story_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    accessible(db, story_id, user.id, own=True)
    return [
        {"viewer": user_dict(viewer), "viewed_at": item.viewed_at}
        for item, viewer in db.execute(
            select(StoryView, User)
            .join(User, User.id == StoryView.viewer_id)
            .where(StoryView.story_id == story_id)
            .order_by(StoryView.viewed_at, StoryView.id)
        )
    ]


@router.delete("/{story_id}")
async def delete_story(
    story_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    story = accessible(db, story_id, user.id, own=True)
    recipients = list(audience(db, story) | {user.id})
    if story.storage_key:
        try:
            await get_s3_storage().delete_file(story.storage_key)
        except (BotoCoreError, ClientError):
            raise HTTPException(503, "Story media storage is unavailable") from None
    db.delete(story)
    await manager.broadcast(
        recipients,
        {"type": "story:deleted", "story_id": story_id, "author_id": user.id},
        db=db,
    )
    db.commit()
    return {"deleted": True}


@router.post("/{story_id}/reply", status_code=201)
async def reply(
    story_id: str,
    body: StoryReply,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    story = accessible(db, story_id, user.id)
    if story.author_id == user.id:
        raise HTTPException(400, "You cannot reply to your own story")
    peer_ids = [user.id, story.author_id]
    chat = get_or_create_direct(db, *peer_ids)
    if body.is_encrypted and body.conversation_id != chat.id:
        raise HTTPException(409, "The encrypted reply is for a different chat")
    if body.client_temp_id:
        previous = db.scalar(
            select(Message).where(
                Message.sender_id == user.id,
                Message.conversation_id == chat.id,
                Message.client_temp_id == body.client_temp_id,
            )
        )
        if previous:
            return message_dict(db, previous)
    if body.reply_to_message_id is not None or "\x00" in body.content:
        raise HTTPException(400, "Invalid story reply")
    preview = {
        "story_id": story.id,
        "story_type": story.story_type,
        "author_name": db.get(User, story.author_id).display_name,
    }
    if not body.is_encrypted:
        preview["snippet"] = (story.text_content or "")[:120]
    msg = Message(
        conversation_id=chat.id,
        sender_id=user.id,
        content=body.content,
        client_temp_id=body.client_temp_id,
        is_encrypted=body.is_encrypted,
        encryption_metadata=validated_envelope(
            db, user.id, peer_ids, body.encryption_metadata
        ),
        story_reply_preview=json.dumps(preview),
    )
    stamp_message(msg, chat.disappearing_timer_seconds)
    db.add(msg)
    db.flush()
    db.add(
        MessageReceipt(
            message_id=msg.id,
            user_id=story.author_id,
            status="delivered" if manager.sockets(story.author_id, db) else "sent",
        )
    )
    chat.updated_at = now()
    result = message_dict(db, msg)
    await manager.broadcast(peer_ids, {"type": "message:new", "message": result}, db=db)
    db.commit()
    return result
