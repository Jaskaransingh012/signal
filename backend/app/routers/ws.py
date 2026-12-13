import asyncio
import json
import logging

from anyio import CancelScope
from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.encoders import jsonable_encoder
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import ALLOWED_ORIGINS, MAX_GROUP_CALL_PARTICIPANTS, PRODUCTION
from app.core.database import SessionLocal
from app.core.rate_limit import allowed, client_ip
from app.core.security import active_session, needs_pin
from app.models import (
    Conversation,
    ConversationMember,
    Message,
    MessageReceipt,
    User,
    now,
)
from app.schemas import MessageSend
from app.services.call_manager import calls
from app.services.chat import member_or_403, message_dict
from app.services.group_call_manager import GroupCallError, group_calls
from app.services.message_encryption import validated_envelope
from app.services.message_state import (
    expired,
    stamp_message,
    toggle_message_reaction,
    validate_reply,
)
from app.services.presence import presence
from app.services.receipts import advance, notify
from app.services.sessions import consume_ticket
from app.services.ws_manager import manager

router = APIRouter()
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


def members(db, chat_id: str) -> list[str]:
    return list(
        db.scalars(
            select(ConversationMember.user_id).where(
                ConversationMember.conversation_id == chat_id
            )
        )
    )


@router.websocket("/ws")
async def websocket_endpoint(socket: WebSocket):
    protocols = socket.scope.get("subprotocols", [])
    subprotocol = None
    ticket = None
    if not socket.query_params and len(protocols) == 2 and protocols[0] == "signal":
        if protocols[1].startswith("ticket."):
            ticket = protocols[1].removeprefix("ticket.")
            subprotocol = "signal"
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
    if not session or len(manager.connections.get(session.user_id, ())) >= 8:
        await socket.close(code=1008)
        return
    user_id = session.user_id
    key = session.token_family_id
    await manager.connect(
        user_id, socket, key, session.expires_at.timestamp(), subprotocol
    )
    try:
        # A revocation could have committed during the awaited handshake.
        with SessionLocal() as db:
            account = db.get(User, user_id)
            valid = (
                active_session(db, key, user_id)
                if account and not needs_pin(account)
                else None
            )
        if not valid:
            await socket.close(code=4401)
            return
        if len(manager.connections[user_id]) == 1:
            await presence(user_id, True)
        while True:
            try:
                frame = await asyncio.wait_for(socket.receive(), timeout=30)
            except TimeoutError:
                frame = None
            if frame and frame["type"] == "websocket.disconnect":
                break
            with SessionLocal() as db:
                account = db.get(User, user_id)
                valid = (
                    active_session(db, key, user_id)
                    if account and not needs_pin(account)
                    else None
                )
            if not valid:
                await socket.close(code=4401)
                break
            manager.expiry[socket] = valid.expires_at.timestamp()
            if not frame:
                continue
            raw = frame.get("text")
            if (
                not raw
                or len(raw.encode()) > 147456
                or not allowed("events", user_id, 240)
            ):
                await socket.close(code=1008)
                break
            send_error_context = {}
            try:
                event = json.loads(raw)
                if not isinstance(event, dict):
                    raise TypeError("Object expected")
                kind = event.get("type")
                grouped = isinstance(kind, str) and kind.startswith("group_call:")
                unified = isinstance(kind, str) and (
                    kind in GROUP_ACTIONS
                    or (
                        kind in PEER_ACTIONS
                        and isinstance(event.get("call_id"), str)
                        and event["call_id"] in group_calls.rooms
                    )
                )
                if grouped or unified:
                    try:
                        action = GROUP_ACTIONS.get(kind, kind.removeprefix("call:"))
                        await group_calls.handle(
                            user_id,
                            socket,
                            f"group_call:{action}" if unified else kind,
                            event,
                            unified=unified,
                        )
                    except (
                        GroupCallError,
                        ValueError,
                        TypeError,
                        SQLAlchemyError,
                    ) as exc:
                        fields = {
                            key: event[key]
                            for key in ("call_id", "conversation_id", "request_id")
                            if isinstance(event.get(key), str) and len(event[key]) == 36
                        }
                        if isinstance(exc, GroupCallError):
                            code, message = exc.code, str(exc)
                        elif isinstance(exc, SQLAlchemyError):
                            code, message = (
                                "UNAVAILABLE",
                                "Unable to process this call.",
                            )
                            logging.getLogger(__name__).error(
                                "Group call persistence failed"
                            )
                        else:
                            code, message = (
                                "INVALID_SIGNAL",
                                "Invalid group call event.",
                            )
                        response_type = "group_call:error"
                        if unified:
                            response_type = {
                                "CALL_FULL": "call:room_full",
                                "ALREADY_IN_CALL": "call:busy",
                            }.get(code, "call:error")
                        await manager.send_socket(
                            socket,
                            {
                                "type": response_type,
                                "is_group": True,
                                "action": kind,
                                **(
                                    {"max_participants": MAX_GROUP_CALL_PARTICIPANTS}
                                    if code == "CALL_FULL"
                                    else {}
                                ),
                                "code": code,
                                "message": message,
                                **fields,
                            },
                        )
                    continue
                if isinstance(kind, str) and kind.startswith("call:"):
                    try:
                        await calls.handle(user_id, socket, kind, event)
                    except (ValueError, TypeError, HTTPException) as exc:
                        await manager.send_socket(
                            socket,
                            {
                                "type": "call:error",
                                "action": kind,
                                "call_id": event.get("call_id")
                                if isinstance(event.get("call_id"), str)
                                and len(event["call_id"]) == 36
                                else None,
                                "request_id": event.get("request_id")
                                if isinstance(event.get("request_id"), str)
                                and len(event["request_id"]) == 36
                                else None,
                                "message": exc.detail
                                if isinstance(exc, HTTPException)
                                else "Invalid call event",
                            },
                        )
                    continue
                limit = (
                    65536
                    if kind == "message:send" and event.get("is_encrypted") is True
                    else 32768
                )
                if len(raw.encode()) > limit:
                    raise ValueError("Invalid event")
                chat_id = event.get("conversation_id", "")
                if not isinstance(chat_id, str) or len(chat_id) != 36:
                    raise ValueError
                temp_id = event.get("client_temp_id")
                if (
                    kind == "message:send"
                    and isinstance(temp_id, str)
                    and len(temp_id) <= 100
                ):
                    send_error_context = {
                        "conversation_id": chat_id,
                        "client_temp_id": temp_id,
                    }
                if kind not in {
                    "message:send",
                    "message:react",
                    "message:read",
                    "typing:start",
                    "typing:stop",
                }:
                    raise ValueError("Unknown event")
                with SessionLocal() as db:
                    member_or_403(db, chat_id, user_id)
                    peer_ids = members(db, chat_id)
                    if kind == "message:send":
                        body = MessageSend.model_validate(event)
                        validate_reply(db, chat_id, body.reply_to_message_id)
                        if "\x00" in body.content or "\x00" in (
                            body.client_temp_id or ""
                        ):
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
                                await socket.send_json(
                                    jsonable_encoder(
                                        {
                                            "type": "message:new",
                                            "message": message_dict(db, previous),
                                        }
                                    )
                                )
                                continue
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
                                        status="delivered"
                                        if peer_id in manager.connections
                                        else "sent",
                                    )
                                )
                        chat.updated_at = now()
                        db.commit()
                        payload = {
                            "type": "message:new",
                            "message": message_dict(db, msg),
                        }
                    elif kind == "message:react":
                        message_id = event.get("message_id")
                        if not isinstance(message_id, str) or len(message_id) != 36:
                            raise ValueError("Invalid message identifier")
                        payload = toggle_message_reaction(
                            db, user_id, chat_id, message_id, event.get("emoji")
                        )
                    elif kind == "message:read":
                        updates = advance(db, user_id, chat_id)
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
            except (
                ValueError,
                TypeError,
                ValidationError,
                json.JSONDecodeError,
            ):
                await socket.send_json(
                    {"type": "error", "message": "Invalid event", **send_error_context}
                )
            except HTTPException as exc:
                await socket.send_json(
                    {"type": "error", "message": exc.detail, **send_error_context}
                )
            except WebSocketDisconnect:
                break
            except (SQLAlchemyError, RecursionError) as exc:
                logging.getLogger(__name__).error(
                    "Event handling failed (%s)", type(exc).__name__
                )
                await socket.send_json(
                    {
                        "type": "error",
                        "message": "Unable to process event",
                        **send_error_context,
                    }
                )
    except WebSocketDisconnect:
        pass
    finally:
        offline = manager.disconnect(user_id, socket)
        # ASGI can cancel a socket handler while its disconnect is being processed.
        with CancelScope(shield=True):
            await group_calls.disconnected(user_id, socket)
            await calls.disconnected(user_id, socket)
            if offline and not manager.sockets(user_id):
                await presence(user_id, False)
