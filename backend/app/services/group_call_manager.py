import asyncio
import logging
from dataclasses import dataclass, field
from datetime import datetime

from fastapi import WebSocket
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import MAX_GROUP_CALL_PARTICIPANTS
from app.core.database import SessionLocal
from app.core.rate_limit import allowed
from app.models import (
    CallLog,
    CallParticipant,
    Conversation,
    ConversationMember,
    User,
    now,
)
from app.services.call_manager import (
    calls,
    finish_log,
    ice_candidate,
    identifier,
    media_update,
    requested_call_type,
    signaling_sdp,
)
from app.services.ws_manager import manager

SOLO_TIMEOUT_SECONDS = 45
logger = logging.getLogger(__name__)


class GroupCallError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass
class Participant:
    user_id: str
    participant_id: str
    socket: WebSocket
    joined_at: datetime
    display_name: str
    avatar_initials: str
    avatar_color: str
    is_muted: bool = False
    is_video_off: bool = True
    unified: bool = False

    def snapshot(self) -> dict:
        return {
            "user_id": self.user_id,
            "participant_id": self.participant_id,
            "joined_at": self.joined_at,
            "display_name": self.display_name,
            "avatar_initials": self.avatar_initials,
            "avatar_color": self.avatar_color,
            "is_muted": self.is_muted,
            "is_video_off": self.is_video_off,
        }


@dataclass
class Room:
    id: str
    conversation_id: str
    conversation_name: str
    started_by: str
    starter_name: str
    started_at: datetime
    call_type: str
    unified: bool
    participants: dict[str, Participant] = field(default_factory=dict)
    declined: set[str] = field(default_factory=set)
    revision: int = 0
    timeout: asyncio.Task | None = None

    def summary(self) -> dict:
        return {
            "call_id": self.id,
            "conversation_id": self.conversation_id,
            "conversation_name": self.conversation_name,
            "started_by": self.started_by,
            "starter_name": self.starter_name,
            "started_at": self.started_at,
            "call_type": self.call_type,
            "participant_count": len(self.participants),
            "revision": self.revision,
        }

    def snapshot(self) -> dict:
        return {
            **self.summary(),
            "participants": [p.snapshot() for p in self.participants.values()],
        }

    def event(self, name: str, **values) -> dict:
        return {
            "type": "group_call:" + name,
            "call_id": self.id,
            "conversation_id": self.conversation_id,
            "call_type": self.call_type,
            **values,
        }

    def roster_event(self, name: str, **values) -> dict:
        return {"type": "group_call:" + name, **self.snapshot(), **values}


def member_ids(db: Session, chat_id: str) -> list[str]:
    return list(
        db.scalars(
            select(ConversationMember.user_id).where(
                ConversationMember.conversation_id == chat_id
            )
        )
    )


def group_members(
    db: Session, chat_id: str, user_id: str
) -> tuple[Conversation, list[str]]:
    chat = db.get(Conversation, chat_id)
    members = member_ids(db, chat_id)
    if chat is None or user_id not in members:
        raise GroupCallError("FORBIDDEN", "You are not a member of this conversation.")
    if chat.type != "group":
        raise GroupCallError(
            "INVALID_CONVERSATION", "Group calls require a group conversation."
        )
    return chat, members


class GroupCallManager:
    def __init__(self) -> None:
        # The WebSocket loop owns these maps and the shared direct/group reservations.
        self.rooms: dict[str, Room] = {}
        self.by_conversation: dict[str, Room] = {}

    async def join(
        self, user_id: str, socket: WebSocket, kind: str, event: dict, unified: bool
    ) -> None:
        call_id = identifier(event, "call_id") if kind == "join" else None
        if call_id:
            target_room = self.rooms.get(call_id)
            if target_room is None:
                raise GroupCallError("CALL_ENDED", "This group call has ended.")
            chat_id = target_room.conversation_id
            if event.get("conversation_id", chat_id) != chat_id:
                raise GroupCallError(
                    "FORBIDDEN", "This call belongs to another conversation."
                )
        else:
            chat_id = identifier(event, "conversation_id")
        request_id = (
            identifier(event, "request_id")
            if event.get("request_id") is not None
            else None
        )
        room = self.by_conversation.get(chat_id)
        requested_type = requested_call_type(event) if kind == "start" else "voice"
        call_type = room.call_type if room else requested_type
        media = media_update(
            event, default={"is_muted": False, "is_video_off": call_type != "video"}
        )
        if call_type == "voice":
            media["is_video_off"] = True
        with SessionLocal.begin() as db:
            chat, members = group_members(db, chat_id, user_id)
            if call_id and (room is None or room.id != call_id):
                raise GroupCallError("CALL_ENDED", "This group call has ended.")
            reservation = calls.user_active_call.get(user_id)
            existing = room.participants.get(user_id) if room else None
            if reservation and (existing is None or existing.socket is not socket):
                raise GroupCallError("ALREADY_IN_CALL", "You are already in a call.")
            if existing:
                state = room.roster_event("state", request_id=request_id, offer_to=[])
                created = False
            else:
                if room and len(room.participants) >= MAX_GROUP_CALL_PARTICIPANTS:
                    raise GroupCallError("CALL_FULL", "This group call is full.")
                if room is None and not allowed(
                    "group-call-start", (user_id, chat_id), 6
                ):
                    raise GroupCallError(
                        "RATE_LIMITED", "Too many call attempts. Try again in a minute."
                    )
                profile = db.get(User, user_id)
                created = room is None
                if created:
                    connected = unified or call_type == "video"
                    log = CallLog(
                        conversation_id=chat_id,
                        caller_id=user_id,
                        is_group=True,
                        call_type=call_type,
                        status="connected" if connected else "ringing",
                        answered_at=now() if connected else None,
                    )
                    db.add(log)
                    db.flush()
                    room = Room(
                        log.id,
                        chat_id,
                        chat.name or "Group",
                        user_id,
                        profile.display_name,
                        log.started_at,
                        call_type,
                        unified or call_type == "video",
                    )
                elif len(room.participants) == 1:
                    log = db.get(CallLog, room.id)
                    if log.answered_at is None:
                        log.status = "connected"
                        log.answered_at = now()
                row = CallParticipant(call_id=room.id, user_id=user_id, status="joined")
                db.add(row)
                db.flush()
                participant = Participant(
                    user_id,
                    row.id,
                    socket,
                    row.joined_at,
                    profile.display_name,
                    profile.avatar_initials,
                    profile.avatar_color,
                    is_muted=media["is_muted"],
                    is_video_off=media["is_video_off"],
                    unified=unified,
                )
        if not existing:
            room.unified = room.unified or unified
            offer_to = list(room.participants)
            room.participants[user_id] = participant
            room.revision += 1
            calls.user_active_call[user_id] = room.id
            if created:
                self.rooms[room.id] = self.by_conversation[chat_id] = room
                if not room.unified:
                    room.timeout = asyncio.create_task(self.solo_timeout(room))
            elif room.timeout:
                room.timeout.cancel()
                room.timeout = None
            state = room.roster_event("state", request_id=request_id, offer_to=offer_to)
            update = (
                room.roster_event("started")
                if created
                else room.roster_event(
                    "participant_joined", participant=participant.snapshot()
                )
            )
        if unified:
            state = {**state, "type": "call:room_state", "is_group": True}
        if not await manager.send_socket(socket, state):
            await self.disconnected(user_id, socket)
            return
        if existing:
            return
        if (
            self.rooms.get(room.id) is room
            and room.participants.get(user_id) is participant
        ):
            # The joining socket has its peer list before peers can signal back.
            await manager.broadcast(members, update)
            if created and room.unified:
                await manager.broadcast(
                    members, {**update, "type": "call:group_started", "is_group": True}
                )
            elif room.unified:
                await self.notify_peers(
                    room, "participant_joined", update, exclude=user_id
                )
                await manager.broadcast(
                    members,
                    {**room.snapshot(), "type": "call:group_update", "is_group": True},
                )
        await asyncio.gather(
            *(
                manager.send_socket(tab, room.event("dismiss"))
                for tab in manager.sockets(user_id)
                if tab is not socket
            )
        )

    async def solo_timeout(self, room: Room) -> None:
        await asyncio.sleep(SOLO_TIMEOUT_SECONDS)
        if self.rooms.get(room.id) is room and len(room.participants) == 1:
            await self.depart(room, next(iter(room.participants)), "timeout")

    async def depart(self, room: Room, user_id: str, reason: str) -> None:
        participant = room.participants.get(user_id)
        if not participant:
            return
        last = len(room.participants) == 1
        message = None
        try:
            with SessionLocal.begin() as db:
                row = db.get(CallParticipant, participant.participant_id)
                row.status, row.left_at = "left", now()
                members = member_ids(db, room.conversation_id)
                if last:
                    log = db.get(CallLog, room.id)
                    status = (
                        "completed"
                        if log.answered_at
                        else "missed"
                        if reason == "timeout"
                        else "canceled"
                    )
                    message = finish_log(db, log, status)
                    duration = log.duration_seconds
        except SQLAlchemyError:
            logger.exception("Could not persist departure from group call %s", room.id)
            members = list(room.participants)
            status, duration = "canceled", 0
        room.participants.pop(user_id)
        room.revision += 1
        calls.user_active_call.pop(user_id, None)
        if last:
            self.rooms.pop(room.id, None)
            self.by_conversation.pop(room.conversation_id, None)
            if room.timeout and room.timeout is not asyncio.current_task():
                room.timeout.cancel()
        update = room.roster_event("participant_left", user_id=user_id)
        if reason == "removed_from_group":
            removed = room.roster_event(
                "ended", status="canceled", duration_seconds=0, reason=reason
            )
            await manager.send(user_id, removed)
            if room.unified:
                await manager.send(
                    user_id, {**removed, "type": "call:ended", "is_group": True}
                )
        await manager.broadcast(members, update)
        await self.notify_peers(room, "participant_left", update)
        if not last and room.unified:
            await manager.broadcast(
                members,
                {**room.snapshot(), "type": "call:group_update", "is_group": True},
            )
        if last:
            ended = room.roster_event(
                "ended", status=status, duration_seconds=duration, reason=reason
            )
            await manager.broadcast(
                members,
                ended,
            )
            if room.unified:
                await manager.broadcast(
                    members, {**ended, "type": "call:ended", "is_group": True}
                )
            if message:
                await manager.broadcast(
                    members, {"type": "message:new", "message": message}
                )

    async def disconnected(self, user_id: str, socket: WebSocket) -> None:
        room = self.rooms.get(calls.user_active_call.get(user_id, ""))
        participant = room.participants.get(user_id) if room else None
        if participant and participant.socket is socket:
            await self.depart(room, user_id, "disconnected")

    async def evict(self, chat_id: str, user_id: str) -> None:
        room = self.by_conversation.get(chat_id)
        if room:
            await self.depart(room, user_id, "removed_from_group")

    async def notify_peers(
        self, room: Room, action: str, event: dict, exclude: str = ""
    ) -> None:
        await asyncio.gather(
            *(
                manager.send_socket(
                    peer.socket, {**event, "type": f"call:{action}", "is_group": True}
                )
                for peer in room.participants.values()
                if peer.unified and peer.user_id != exclude
            )
        )

    async def handle(
        self,
        user_id: str,
        socket: WebSocket,
        kind: str,
        event: dict,
        *,
        unified: bool = False,
    ) -> None:
        action = kind.removeprefix("group_call:")
        if action in ("start", "join"):
            await self.join(user_id, socket, action, event, unified)
            return
        call_id = identifier(event, "call_id")
        room = self.rooms.get(call_id)
        if room is None:
            raise GroupCallError("CALL_ENDED", "This group call has ended.")
        with SessionLocal.begin() as db:
            _, members = group_members(db, room.conversation_id, user_id)
            if (
                action == "decline"
                and user_id not in room.participants
                and user_id not in room.declined
            ):
                db.add(
                    CallParticipant(
                        call_id=room.id,
                        user_id=user_id,
                        status="declined",
                        left_at=now(),
                    )
                )
        participant = room.participants.get(user_id)
        if action == "decline":
            if participant is None:
                room.declined.add(user_id)
            await manager.send(user_id, room.event("dismiss"))
            return
        if participant is None or participant.socket is not socket:
            raise GroupCallError(
                "FORBIDDEN", "This tab is not participating in the call."
            )
        if action == "leave":
            if (
                event.get("participant_id", participant.participant_id)
                != participant.participant_id
            ):
                raise GroupCallError("FORBIDDEN", "This call connection has changed.")
            await self.depart(room, user_id, "left")
            return
        if action in ("mute_state", "media_state"):
            update = media_update(
                event
                if action == "media_state"
                else {"is_muted": event.get("is_muted")}
            )
            for key, value in update.items():
                setattr(participant, key, value)
            room.revision += 1
            snapshot = room.roster_event(
                "mute_state",
                user_id=user_id,
                is_muted=participant.is_muted,
                is_video_off=participant.is_video_off,
            )
            await asyncio.gather(
                *(
                    manager.send_socket(peer.socket, snapshot)
                    for peer in room.participants.values()
                )
            )
            await self.notify_peers(room, "media_state", snapshot, exclude=user_id)
            return
        target_id = identifier(event, "target_user_id")
        target = room.participants.get(target_id)
        if target is None or target is participant or target_id not in members:
            raise GroupCallError(
                "INVALID_TARGET", "The target is not participating in this call."
            )
        if (
            event.get("target_participant_id", target.participant_id)
            != target.participant_id
        ):
            raise GroupCallError("INVALID_TARGET", "The target's connection changed.")
        if action in ("offer", "answer"):
            order = list(room.participants)
            if (order.index(user_id) > order.index(target_id)) != (action == "offer"):
                raise GroupCallError(
                    "INVALID_SIGNAL", "Only the newer participant can offer."
                )
            payload = {
                "sdp": signaling_sdp(event.get("sdp"), video=room.call_type == "video")
            }
        elif action == "ice":
            payload = {"candidate": ice_candidate(event.get("candidate"))}
        else:
            raise ValueError("Invalid group call event")
        signal = room.event(
            action,
            from_user_id=user_id,
            from_participant=participant.snapshot(),
            target_participant_id=target.participant_id,
            room_revision=room.revision,
            **payload,
        )
        if target.unified:
            signal.update(type=f"call:{action}", is_group=True)
        await manager.send_socket(target.socket, signal)


group_calls = GroupCallManager()
