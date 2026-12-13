"""WebSocket compatibility and stateless HTTP access to the same event stream."""

import asyncio
import json
import logging
from uuid import UUID

from anyio import CancelScope
from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Query,
    Request,
    WebSocket,
    WebSocketDisconnect,
)
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import ALLOWED_ORIGINS, MAX_GROUP_CALL_PARTICIPANTS, PRODUCTION
from app.core.database import SessionLocal
from app.core.rate_limit import allowed, client_ip
from app.core.security import get_current_user
from app.models import (
    Conversation,
    ConversationMember,
    Message,
    MessageReceipt,
    RealtimeClient,
    User,
    now,
    uid,
)
from app.schemas import MessageSend
from app.services.chat import member_or_403, message_dict
from app.services.group_call_manager import GroupCallError
from app.services.message_encryption import validated_envelope
from app.services.message_state import (
    expired,
    stamp_message,
    toggle_message_reaction,
    validate_reply,
)
from app.services.realtime import (
    CallState,
    RealtimeDisconnected,
    maintain,
    open_connection,
    poll,
    remove_clients,
    require_client,
)
from app.services.receipts import advance, notify
from app.services.sessions import consume_ticket
from app.services.ws_manager import manager, realtime_transaction

router = APIRouter()
logger = logging.getLogger(__name__)
MAX_FRAME_SIZE = 147456
GROUP_ACTIONS = {
    "call:group_start": "start",
    "call:group_join": "join",
    "call:group_leave": "leave",
}
PEER_ACTIONS = {
    "call:offer",
    "call:answer",
    "call:ice",
    "call:media_state",
    "call:mute_state",
}
CHAT_ACTIONS = {
    "message:send",
    "message:react",
    "message:read",
    "typing:start",
    "typing:stop",
}


def event_fields(event):
    return {
        key: event[key]
        for key in ("call_id", "conversation_id", "request_id")
        if isinstance(event.get(key), str) and len(event[key]) == 36
    }


async def handle_chat(db, user_id, client_id, kind, event, size):
    limit = (
        65536 if kind == "message:send" and event.get("is_encrypted") is True else 32768
    )
    if size > limit or kind not in CHAT_ACTIONS:
        raise ValueError("Invalid event")
    chat_id = event.get("conversation_id")
    if not isinstance(chat_id, str) or len(chat_id) != 36:
        raise ValueError("Invalid conversation")
    member_or_403(db, chat_id, user_id)
    peer_ids = list(
        db.scalars(
            select(ConversationMember.user_id).where(
                ConversationMember.conversation_id == chat_id
            )
        )
    )
    if kind == "message:send":
        body = MessageSend.model_validate(event)
        if PRODUCTION and not body.is_encrypted:
            raise HTTPException(400, "New messages must be encrypted")
        validate_reply(db, chat_id, body.reply_to_message_id)
        if "\x00" in body.content or "\x00" in (body.client_temp_id or ""):
            raise ValueError
        if body.client_temp_id:
            previous = db.scalar(
                select(Message).where(
                    Message.sender_id == user_id,
                    Message.conversation_id == chat_id,
                    Message.client_temp_id == body.client_temp_id,
                )
            )
            if previous:
                if expired(previous):
                    raise HTTPException(404, "Message unavailable")
                await manager.send_socket(
                    client_id,
                    {
                        "type": "message:new",
                        "message": message_dict(db, previous),
                    },
                )
                return
        chat = db.get(Conversation, chat_id)
        msg = Message(
            conversation_id=chat_id,
            sender_id=user_id,
            content=body.content,
            is_encrypted=body.is_encrypted,
            encryption_metadata=validated_envelope(
                db, user_id, peer_ids, body.encryption_metadata
            ),
            client_temp_id=body.client_temp_id,
            reply_to_message_id=body.reply_to_message_id,
            is_reply=body.reply_to_message_id is not None,
        )
        stamp_message(msg, chat.disappearing_timer_seconds)
        db.add(msg)
        db.flush()
        for peer_id in peer_ids:
            if peer_id != user_id:
                db.add(
                    MessageReceipt(
                        message_id=msg.id,
                        user_id=peer_id,
                        status="delivered" if manager.sockets(peer_id, db) else "sent",
                    )
                )
        chat.updated_at = now()
        db.flush()
        payload = {
            "type": "message:new",
            "message": message_dict(db, msg),
        }
    elif kind == "message:react":
        message_id = event.get("message_id")
        if not isinstance(message_id, str) or len(message_id) != 36:
            raise ValueError("Invalid message identifier")
        payload = toggle_message_reaction(
            db, user_id, chat_id, message_id, event.get("emoji"), commit=False
        )
    elif kind == "message:read":
        updates = advance(db, user_id, chat_id, commit=False)
    else:
        payload = {
            "type": kind,
            "conversation_id": chat_id,
            "user_id": user_id,
        }
    if kind in {"message:send", "message:react"}:
        await manager.broadcast(peer_ids, payload)
    elif kind == "message:read":
        await notify(updates)
    else:
        await manager.broadcast(peer_ids, payload, exclude=user_id)


async def dispatch(user_id, family, client_id, raw):
    if not raw or len(raw) > MAX_FRAME_SIZE:
        raise HTTPException(413, "Realtime event too large")
    if not allowed("events", user_id, 240):
        raise HTTPException(429, "Too many realtime events")
    event = {}
    grouped = unified = is_call = False
    kind = None
    try:
        parsed = json.loads(raw)
        if not isinstance(parsed, dict) or not isinstance(parsed.get("type"), str):
            raise ValueError("Object and event type required")
        event = parsed
        kind = event["type"]
        async with realtime_transaction() as db:
            require_client(db, user_id, family, client_id)
            if kind.startswith(("call:", "group_call:")):
                is_call = True
                await maintain(db)
                chat_id = event_fields(event).get("conversation_id")
                users = {user_id}
                if kind == "call:invite" and chat_id:
                    users.update(
                        db.scalars(
                            select(ConversationMember.user_id).where(
                                ConversationMember.conversation_id == chat_id
                            )
                        )
                    )
                state = CallState(
                    db,
                    users=users,
                    call_id=event_fields(event).get("call_id"),
                    conversation_id=chat_id,
                )
                unified = kind in GROUP_ACTIONS or (
                    kind in PEER_ACTIONS
                    and isinstance(event.get("call_id"), str)
                    and event["call_id"] in state.group.rooms
                )
                grouped = unified or kind.startswith("group_call:")
                if grouped:
                    action = GROUP_ACTIONS.get(kind, kind.removeprefix("call:"))
                    await state.group.handle(
                        user_id,
                        client_id,
                        f"group_call:{action}" if unified else kind,
                        event,
                        unified=unified,
                    )
                else:
                    await state.direct.handle(user_id, client_id, kind, event)
                state.save()
            else:
                await handle_chat(db, user_id, client_id, kind, event, len(raw))
        return
    except (
        ValueError,
        TypeError,
        ValidationError,
        SQLAlchemyError,
        HTTPException,
        GroupCallError,
    ) as exc:
        if isinstance(exc, RealtimeDisconnected) or (
            isinstance(exc, HTTPException) and exc.status_code == 401
        ):
            raise
        failure = isinstance(exc, SQLAlchemyError)
        if failure:
            logger.warning("Realtime event persistence failed (%s)", type(exc).__name__)
        if grouped:
            code = (
                exc.code
                if isinstance(exc, GroupCallError)
                else "UNAVAILABLE"
                if failure
                else "INVALID_SIGNAL"
            )
            message = (
                str(exc)
                if isinstance(exc, GroupCallError)
                else "Unable to process this call."
                if failure
                else "Invalid group call event."
            )
            response = {
                "type": (
                    {"CALL_FULL": "call:room_full", "ALREADY_IN_CALL": "call:busy"}.get(
                        code, "call:error"
                    )
                    if unified
                    else "group_call:error"
                ),
                "is_group": True,
                "action": kind,
                "code": code,
                "message": message,
                **event_fields(event),
            }
            if code == "CALL_FULL":
                response["max_participants"] = MAX_GROUP_CALL_PARTICIPANTS
        elif is_call:
            response = {
                "type": "call:error",
                "action": kind,
                **event_fields(event),
                "message": exc.detail
                if isinstance(exc, HTTPException)
                else "Invalid call event",
            }
        else:
            response = {
                "type": "error",
                "message": exc.detail
                if isinstance(exc, HTTPException)
                else "Unable to process event"
                if failure
                else "Invalid event",
            }
            temp_id = event.get("client_temp_id")
            if (
                kind == "message:send"
                and isinstance(temp_id, str)
                and len(temp_id) <= 100
            ):
                response.update(client_temp_id=temp_id, **event_fields(event))
        await manager.send_socket(client_id, response)


@router.post("/api/realtime/connections/{client_id}")
async def connect_http(
    client_id: UUID, request: Request, user: User = Depends(get_current_user)
):
    return {
        "cursor": await open_connection(user.id, request.state.family, str(client_id))
    }


@router.get("/api/realtime/connections/{client_id}")
async def poll_http(
    client_id: UUID,
    request: Request,
    cursor: int = Query(ge=0, le=9007199254740991),
    user: User = Depends(get_current_user),
):
    return await poll(user.id, request.state.family, str(client_id), cursor)


@router.post("/api/realtime/connections/{client_id}/events")
async def send_http(
    client_id: UUID, request: Request, user: User = Depends(get_current_user)
):
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > MAX_FRAME_SIZE:
            raise HTTPException(413, "Realtime event too large")
    await dispatch(user.id, request.state.family, str(client_id), bytes(data))
    return {"ok": True}


@router.delete("/api/realtime/connections/{client_id}", status_code=204)
async def disconnect_http(
    client_id: UUID, request: Request, user: User = Depends(get_current_user)
):
    await remove_clients(
        RealtimeClient.id == str(client_id),
        RealtimeClient.user_id == user.id,
        RealtimeClient.family == request.state.family,
    )


@router.websocket("/ws")
async def websocket_endpoint(socket: WebSocket):
    protocols = socket.scope.get("subprotocols", [])
    subprotocol = ticket = None
    if not socket.query_params and len(protocols) == 2 and protocols[0] == "signal":
        if protocols[1].startswith("ticket."):
            ticket, subprotocol = protocols[1].removeprefix("ticket."), "signal"
    elif not PRODUCTION and list(socket.query_params.keys()) == ["ticket"]:
        values = socket.query_params.getlist("ticket")
        if len(values) == 1:
            ticket = values[0]
    if (
        socket.headers.get("origin") not in ALLOWED_ORIGINS
        or not ticket
        or not allowed("connect", client_ip(socket), 60)
    ):
        await socket.close(code=1008)
        return
    with SessionLocal() as db:
        session = consume_ticket(db, ticket)
    if not session:
        await socket.close(code=1008)
        return
    client_id = uid()
    user_id, family = session.user_id, session.token_family_id
    try:
        cursor = await open_connection(user_id, family, client_id)
    except HTTPException:
        await socket.close(code=1008)
        return
    pending = None
    try:
        await socket.accept(subprotocol=subprotocol)
        pending = asyncio.create_task(socket.receive())
        while True:
            done, _ = await asyncio.wait({pending}, timeout=0.08)
            if done:
                frame = pending.result()
                if frame["type"] == "websocket.disconnect":
                    break
                try:
                    await dispatch(
                        user_id, family, client_id, (frame.get("text") or "").encode()
                    )
                except HTTPException as exc:
                    await socket.close(
                        code=4401 if exc.status_code in (401, 409) else 1008
                    )
                    break
                pending = asyncio.create_task(socket.receive())
            try:
                batch = await poll(user_id, family, client_id, cursor)
            except HTTPException:
                await socket.close(code=4401)
                break
            for event in batch["events"]:
                await socket.send_json(event)
            cursor = batch["cursor"]
    except WebSocketDisconnect:
        pass
    finally:
        if pending is not None:
            pending.cancel()
        with CancelScope(shield=True):
            await remove_clients(RealtimeClient.id == client_id)
