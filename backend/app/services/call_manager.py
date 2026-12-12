import asyncio
import json
import logging
from dataclasses import dataclass, field

from fastapi import HTTPException, WebSocket
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.database import SessionLocal
from app.core.rate_limit import allowed
from app.models import (
    CallLog,
    CallParticipant,
    Conversation,
    ConversationMember,
    Message,
    MessageReceipt,
    User,
    now,
)
from app.services.chat import message_dict, user_dict
from app.services.message_state import stamp_message
from app.services.ws_manager import manager

RING_SECONDS = 35
logger = logging.getLogger(__name__)


def timeline_message(db: Session, log: CallLog, *, receipt_status: str) -> Message:
    content = {
        "call_id": log.id,
        "status": log.status,
        "duration_seconds": log.duration_seconds,
        "caller_id": log.caller_id,
        "call_type": log.call_type,
    }
    if log.is_group:
        content["is_group"] = True
        content["participant_count"] = len(
            set(
                db.scalars(
                    select(CallParticipant.user_id).where(
                        CallParticipant.call_id == log.id,
                        CallParticipant.status != "declined",
                    )
                )
            )
        )
        recipients = db.scalars(
            select(ConversationMember.user_id).where(
                ConversationMember.conversation_id == log.conversation_id,
                ConversationMember.user_id != log.caller_id,
            )
        ).all()
    else:
        recipients = [log.callee_id]
    message = Message(
        id=log.id,
        conversation_id=log.conversation_id,
        sender_id=log.caller_id,
        message_type="call",
        content=json.dumps(content, separators=(",", ":")),
        created_at=log.ended_at,
    )
    chat = db.get(Conversation, log.conversation_id)
    stamp_message(message, chat.disappearing_timer_seconds)
    db.add(message)
    db.add_all(
        MessageReceipt(
            message_id=log.id,
            user_id=user_id,
            status=("delivered" if manager.sockets(user_id) else "sent")
            if log.is_group
            else receipt_status,
        )
        for user_id in recipients
    )
    chat.updated_at = max(chat.updated_at, log.ended_at)
    return message


def finish_log(db: Session, log: CallLog, status: str) -> dict | None:
    log.status = status
    log.ended_at = now()
    log.duration_seconds = (
        max(0, int((log.ended_at - log.answered_at).total_seconds()))
        if log.answered_at
        else 0
    )
    if status == "busy":
        return None
    message = timeline_message(
        db,
        log,
        receipt_status="delivered"
        if log.callee_id and manager.sockets(log.callee_id)
        else "sent",
    )
    return message_dict(db, message)


def recover_calls(db: Session) -> None:
    for log in db.scalars(select(CallLog).where(CallLog.ended_at.is_(None))):
        finish_log(db, log, "completed" if log.answered_at else "missed")
        if log.is_group:
            for participant in db.scalars(
                select(CallParticipant).where(
                    CallParticipant.call_id == log.id,
                    CallParticipant.status == "joined",
                )
            ):
                participant.status = "left"
                participant.left_at = log.ended_at
    db.commit()


@dataclass
class ActiveCall:
    id: str
    conversation_id: str
    caller: str
    callee: str
    caller_socket: WebSocket
    ringing_sockets: set[WebSocket] = field(default_factory=set)
    callee_socket: WebSocket | None = None
    timeout: asyncio.Task | None = None
    offered: bool = False
    answered: bool = False
    call_type: str = "voice"
    media: dict[str, dict[str, bool]] = field(default_factory=dict)

    def event(self, kind: str, **fields) -> dict:
        return {
            "type": "call:" + kind,
            "call_id": self.id,
            "conversation_id": self.conversation_id,
            "call_type": self.call_type,
            **fields,
        }


class CallManager:
    def __init__(self):
        # Access stays on the WebSocket event loop. Mutate state before yielding.
        self.active_calls: dict[str, ActiveCall] = {}
        self.user_active_call: dict[str, str] = {}

    async def invite(self, user_id: str, socket: WebSocket, event: dict) -> None:
        chat_id = identifier(event, "conversation_id")
        call_type = requested_call_type(event)
        request_id = event.get("request_id")
        if request_id is not None:
            identifier(event, "request_id")
        if not allowed("call-invite", user_id, 12):
            raise HTTPException(429, "Too many call attempts. Try again in a minute.")
        with SessionLocal.begin() as db:
            chat = db.get(Conversation, chat_id)
            members = set(
                db.scalars(
                    select(ConversationMember.user_id).where(
                        ConversationMember.conversation_id == chat_id
                    )
                )
            )
            if not chat or user_id not in members:
                raise HTTPException(403, "Not a conversation member")
            if chat.type != "direct" or len(members) != 2:
                raise HTTPException(
                    400, f"{call_type.title()} calls require a one-to-one chat"
                )
            callee = next(iter(members - {user_id}))
            sockets = set(manager.sockets(callee))
            busy = user_id in self.user_active_call or callee in self.user_active_call
            status = "busy" if busy else "ringing" if sockets else "missed"
            log = CallLog(
                conversation_id=chat_id,
                caller_id=user_id,
                callee_id=callee,
                status=status,
                call_type=call_type,
            )
            db.add(log)
            db.flush()
            call = ActiveCall(
                log.id, chat_id, user_id, callee, socket, sockets, call_type=call_type
            )
            caller = user_dict(db.get(User, user_id))
            peer = user_dict(db.get(User, callee))
            message = finish_log(db, log, status) if status != "ringing" else None
        if status == "busy":
            await manager.send_socket(
                socket, call.event("busy", reason="busy", request_id=request_id)
            )
        elif status == "missed":
            await manager.send_socket(
                socket,
                call.event("unavailable", reason="offline", request_id=request_id),
            )
            await self.broadcast_message(call, message)
        else:
            self.active_calls[call.id] = call
            self.user_active_call[user_id] = self.user_active_call[callee] = call.id
            call.timeout = asyncio.create_task(self.ring_timeout(call))
            if not await manager.send_socket(
                socket, call.event("ringing", callee=peer, request_id=request_id)
            ):
                await self.finish(call, "canceled", "disconnected")
                return
            for target in sockets:
                if (
                    self.active_calls.get(call.id) is not call
                    or call.callee_socket is not None
                ):
                    break
                await manager.send_socket(target, call.event("incoming", caller=caller))

    async def ring_timeout(self, call: ActiveCall) -> None:
        await asyncio.sleep(RING_SECONDS)
        if call.callee_socket is None:
            try:
                await self.finish(call, "missed")
            except SQLAlchemyError:
                logger.error("Could not persist call timeout for %s", call.id)

    async def broadcast_message(self, call: ActiveCall, message: dict) -> None:
        await manager.broadcast(
            [call.caller, call.callee], {"type": "message:new", "message": message}
        )

    async def finish(
        self, call: ActiveCall, status: str, reason: str | None = None
    ) -> None:
        if self.active_calls.get(call.id) is not call:
            return
        self.active_calls.pop(call.id)
        self.user_active_call.pop(call.caller)
        self.user_active_call.pop(call.callee)
        if call.timeout and call.timeout is not asyncio.current_task():
            call.timeout.cancel()
        message = None
        try:
            with SessionLocal.begin() as db:
                log = db.get(CallLog, call.id)
                if log:
                    message = finish_log(db, log, status)
        finally:
            await manager.broadcast(
                [call.caller, call.callee],
                call.event("ended", reason=reason or status, status=status),
            )
        if message:
            await self.broadcast_message(call, message)

    async def handle(
        self, user_id: str, socket: WebSocket, kind: str, event: dict
    ) -> None:
        if kind == "call:invite":
            await self.invite(user_id, socket, event)
            return
        call_id = identifier(event, "call_id")
        call = self.active_calls.get(call_id)
        if call is None or user_id not in (call.caller, call.callee):
            raise HTTPException(403, "Call is unavailable")
        caller = user_id == call.caller and socket is call.caller_socket
        callee = user_id == call.callee and socket is call.callee_socket
        ringing = call.callee_socket is None
        if ringing and socket in call.ringing_sockets and user_id == call.callee:
            if kind == "call:reject":
                await self.finish(call, "declined")
                return
            if kind == "call:accept":
                initial_media = media_update(
                    event, default={"is_video_off": call.call_type != "video"}
                )
                with SessionLocal.begin() as db:
                    log = db.get(CallLog, call.id)
                    log.status = "connected"
                    log.answered_at = now()
                call.callee_socket = socket
                call.media[user_id] = initial_media
                if call.timeout:
                    call.timeout.cancel()
                # Acknowledge the winning tab before allowing the caller's offer.
                await manager.send_socket(socket, call.event("accepted"))
                if self.active_calls.get(call.id) is call:
                    await manager.send_socket(
                        call.caller_socket, call.event("accepted", **initial_media)
                    )
                for other in list(call.ringing_sockets - {socket}):
                    await manager.send_socket(other, call.event("dismiss"))
                call.ringing_sockets.clear()
                return
        if not (caller or callee):
            raise HTTPException(403, "This tab is not in the call")
        if kind == "call:end" or (kind == "call:cancel" and ringing and caller):
            await self.finish(call, "canceled" if ringing else "completed")
            return
        if ringing:
            raise HTTPException(400, "Call has not been accepted")
        destination = call.callee_socket if caller else call.caller_socket
        other_id = call.callee if caller else call.caller
        if event.get("target_user_id", other_id) != other_id:
            raise HTTPException(403, "The target is not participating in this call")
        if kind in ("call:offer", "call:answer"):
            sdp = signaling_sdp(event.get("sdp"), video=call.call_type == "video")
            if kind == "call:offer" and caller and not call.offered:
                call.offered = True
            elif (
                kind == "call:answer" and callee and call.offered and not call.answered
            ):
                call.answered = True
            else:
                raise ValueError("Unexpected SDP")
            payload = {"sdp": sdp}
        elif kind == "call:ice":
            payload = {"candidate": ice_candidate(event.get("candidate"))}
        elif kind == "call:mute_state" and type(event.get("is_muted")) is bool:
            call.media.setdefault(user_id, {})["is_muted"] = event["is_muted"]
            payload = {"is_muted": event["is_muted"]}
        elif kind == "call:media_state":
            state = call.media.setdefault(
                user_id, {"is_muted": False, "is_video_off": call.call_type != "video"}
            )
            state.update(media_update(event))
            payload = {"user_id": user_id, **state}
        else:
            raise ValueError("Invalid call event")
        await manager.send_socket(
            destination,
            call.event(kind.removeprefix("call:"), from_user_id=user_id, **payload),
        )

    async def disconnected(self, user_id: str, socket: WebSocket) -> None:
        call = self.active_calls.get(self.user_active_call.get(user_id, ""))
        if not call:
            return
        call.ringing_sockets.discard(socket)
        if call.callee_socket:
            status = (
                "completed"
                if socket in (call.caller_socket, call.callee_socket)
                else None
            )
        elif socket is call.caller_socket:
            status = "canceled"
        else:
            status = (
                "missed"
                if user_id == call.callee and not call.ringing_sockets
                else None
            )
        if status:
            try:
                await self.finish(call, status, "disconnected")
            except SQLAlchemyError:
                logger.error("Could not persist disconnected call %s", call.id)


def identifier(event: dict, key: str) -> str:
    value = event.get(key)
    if not isinstance(value, str) or len(value) != 36:
        raise ValueError("Invalid call identifier")
    return value


def requested_call_type(event: dict) -> str:
    value = event.get("call_type", "voice")
    if value not in ("voice", "video"):
        raise ValueError("Invalid call type")
    return value


def media_update(event: dict, *, default: dict | None = None) -> dict[str, bool]:
    update = {key: event[key] for key in ("is_muted", "is_video_off") if key in event}
    if any(type(value) is not bool for value in update.values()) or (
        not update and default is None
    ):
        raise ValueError("Invalid media state")
    return {**(default or {}), **update}


def signaling_sdp(sdp, *, video: bool = False) -> str:
    if (
        not isinstance(sdp, str)
        or not sdp.startswith(("v=0\r\n", "v=0\n"))
        or len(sdp.encode()) > (65536 if video else 32768)
    ):
        raise ValueError("Invalid SDP")
    return sdp


def ice_candidate(candidate) -> dict:
    if not isinstance(candidate, dict) or candidate.keys() - {
        "candidate",
        "sdpMid",
        "sdpMLineIndex",
        "usernameFragment",
    }:
        raise ValueError("Invalid ICE candidate")
    value = candidate.get("candidate")
    mid, line, fragment = (
        candidate.get(key) for key in ("sdpMid", "sdpMLineIndex", "usernameFragment")
    )
    if (
        not isinstance(value, str)
        or not value.startswith("candidate:")
        or (mid is not None and not isinstance(mid, str))
        or (line is not None and (type(line) is not int or not 0 <= line <= 65535))
        or (mid is None and line is None)
        or (fragment is not None and not isinstance(fragment, str))
        or len(json.dumps(candidate, ensure_ascii=False).encode()) > 4096
    ):
        raise ValueError("Invalid ICE candidate")
    return candidate


calls = CallManager()
