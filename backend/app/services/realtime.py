"""Shared browser leases, cursor reads, and transactional call transitions."""

import json
from dataclasses import asdict
from datetime import datetime, timedelta
from time import time

from fastapi import HTTPException
from sqlalchemy import delete, func, or_, select

from app.core.security import active_session, needs_pin, unauthorized
from app.models import (
    CallLog,
    CallParticipant,
    ConversationMember,
    RealtimeCall,
    RealtimeClient,
    RealtimeEvent,
    User,
    now,
)
from app.services.call_manager import ActiveCall, CallManager
from app.services.group_call_manager import GroupCallManager, Participant, Room
from app.services.receipts import advance, notify
from app.services.ws_manager import (
    EVENT_RETENTION,
    HEARTBEAT_SECONDS,
    lease_cutoff,
    manager,
    realtime_session,
    realtime_transaction,
)

BATCH_SIZE = 100
MAX_CLIENTS = 8


class RealtimeDisconnected(HTTPException):
    def __init__(self):
        super().__init__(409, "Realtime connection expired")


class CallState:
    """A request-local projection, written back under the shared writer lock."""

    def __init__(self, db, *, users=(), call_id=None, conversation_id=None, due=False):
        self.db = db
        self.direct = CallManager()
        self.group = GroupCallManager(self.direct)
        conditions = []
        if call_id:
            conditions.append(RealtimeCall.id == call_id)
        if conversation_id:
            conditions.append(RealtimeCall.conversation_id == conversation_id)
        if due:
            conditions.append(RealtimeCall.deadline <= time())
        if users:
            participant = (
                select(CallParticipant.id)
                .where(
                    CallParticipant.call_id == CallLog.id,
                    CallParticipant.user_id.in_(users),
                    CallParticipant.status == "joined",
                )
                .exists()
            )
            conditions.append(
                RealtimeCall.id.in_(
                    select(CallLog.id).where(
                        or_(
                            CallLog.caller_id.in_(users),
                            CallLog.callee_id.in_(users),
                            participant,
                        )
                    )
                )
            )
        self.rows = {
            row.id: row
            for row in db.scalars(select(RealtimeCall).where(or_(*conditions)))
        }
        for row in self.rows.values():
            state = json.loads(row.payload)
            if row.is_group:
                state["started_at"] = datetime.fromisoformat(state["started_at"])
                state["declined"] = set(state["declined"])
                for participant in state["participants"].values():
                    participant["joined_at"] = datetime.fromisoformat(
                        participant["joined_at"]
                    )
                state["participants"] = {
                    user_id: Participant(**participant)
                    for user_id, participant in state["participants"].items()
                }
                room = Room(**state, deadline=row.deadline)
                self.group.rooms[room.id] = self.group.by_conversation[
                    room.conversation_id
                ] = room
                for user_id in room.participants:
                    self.direct.user_active_call[user_id] = room.id
            else:
                state["ringing_sockets"] = set(state["ringing_sockets"])
                call = ActiveCall(**state, deadline=row.deadline)
                self.direct.active_calls[call.id] = call
                for user_id in (call.caller, call.callee):
                    self.direct.user_active_call[user_id] = call.id

    def save(self):
        active = {**self.direct.active_calls, **self.group.rooms}
        for call_id, row in self.rows.items():
            if call_id not in active:
                self.db.delete(row)
        for call_id, call in active.items():
            is_group = isinstance(call, Room)
            state = asdict(call)
            state.pop("deadline")
            if is_group:
                state["declined"] = sorted(call.declined)
            else:
                state["ringing_sockets"] = sorted(call.ringing_sockets)
            payload = json.dumps(
                state, separators=(",", ":"), default=datetime.isoformat
            )
            record = self.rows.get(call_id)
            if record is None:
                self.db.add(
                    RealtimeCall(
                        id=call_id,
                        conversation_id=call.conversation_id,
                        is_group=is_group,
                        payload=payload,
                        deadline=call.deadline,
                    )
                )
            elif record.payload != payload or record.deadline != call.deadline:
                record.payload = payload
                record.deadline = call.deadline

    async def disconnect(self, user_id, client_id):
        await self.group.disconnected(user_id, client_id)
        await self.direct.disconnected(user_id, client_id)

    async def expire_calls(self):
        timestamp = time()
        for call in list(self.direct.active_calls.values()):
            if call.deadline is not None and call.deadline <= timestamp:
                await self.direct.finish(call, "missed")
        for room in list(self.group.rooms.values()):
            if room.deadline is not None and room.deadline <= timestamp:
                await self.group.depart(room, next(iter(room.participants)), "timeout")


def group_snapshot(db, conversation_id):
    row = db.scalar(
        select(RealtimeCall).where(
            RealtimeCall.conversation_id == conversation_id,
            RealtimeCall.is_group.is_(True),
        )
    )
    if row is None:
        return None
    state = json.loads(row.payload)
    active_tabs = {
        client_id
        for client_id in db.scalars(
            select(RealtimeClient.id).where(
                RealtimeClient.id.in_(
                    [item["socket"] for item in state["participants"].values()]
                ),
                RealtimeClient.heartbeat_at > lease_cutoff(),
            )
        )
    }
    participants = [
        {key: value for key, value in item.items() if key not in {"socket", "unified"}}
        for item in state["participants"].values()
        if item["socket"] in active_tabs
    ]
    if not participants:
        return None
    return {
        "call_id": row.id,
        "conversation_id": row.conversation_id,
        **{
            key: state[key]
            for key in (
                "conversation_name",
                "started_by",
                "starter_name",
                "started_at",
                "call_type",
                "revision",
            )
        },
        "participant_count": len(participants),
        "participants": participants,
    }


async def evict_from_call(chat_id, user_id):
    async with realtime_transaction() as db:
        state = CallState(db, conversation_id=chat_id)
        await state.group.evict(chat_id, user_id)
        state.save()


def require_session(db, user_id, family):
    user = db.get(User, user_id)
    if not user or needs_pin(user) or not active_session(db, family, user_id):
        raise unauthorized()
    return user


async def publish_presence(db, user, online):
    user.is_online = online
    if not online:
        user.last_seen = now()
    own_chats = select(ConversationMember.conversation_id).where(
        ConversationMember.user_id == user.id
    )
    peers = set(
        db.scalars(
            select(ConversationMember.user_id).where(
                ConversationMember.conversation_id.in_(own_chats)
            )
        )
    ) | {user.id}
    await manager.broadcast(
        list(peers),
        {"type": "presence:update", "user_id": user.id, "is_online": online},
    )
    if online:
        await notify(advance(db, user.id, commit=False))


async def _remove(db, clients, state):
    users = {client.user_id for client in clients}
    for client in clients:
        db.delete(client)
    db.flush()
    for client in clients:
        await state.disconnect(client.user_id, client.id)
    for user_id in users:
        user = db.get(User, user_id)
        if user and user.is_online and not manager.sockets(user_id, db):
            await publish_presence(db, user, False)


async def remove_clients(*conditions):
    async with realtime_transaction() as db:
        clients = list(db.scalars(select(RealtimeClient).where(*conditions)))
        if clients:
            state = CallState(db, users={client.user_id for client in clients})
            await _remove(db, clients, state)
            state.save()


async def maintain(db):
    cutoff = lease_cutoff()
    expired = list(
        db.scalars(
            select(RealtimeClient)
            .where(RealtimeClient.heartbeat_at <= cutoff)
            .order_by(RealtimeClient.heartbeat_at)
            .limit(BATCH_SIZE)
        )
    )
    due = db.scalar(
        select(RealtimeCall.id).where(RealtimeCall.deadline <= time()).limit(1)
    )
    if expired or due:
        state = CallState(
            db, users={client.user_id for client in expired}, due=bool(due)
        )
        await _remove(db, expired, state)
        await state.expire_calls()
        state.save()


async def sweep():
    async with realtime_transaction() as db:
        await maintain(db)
        old = (
            select(RealtimeEvent.id)
            .where(RealtimeEvent.created_at <= now() - EVENT_RETENTION)
            .limit(1000)
        )
        db.execute(delete(RealtimeEvent).where(RealtimeEvent.id.in_(old)))


async def open_connection(user_id, family, client_id):
    async with realtime_transaction() as db:
        user = require_session(db, user_id, family)
        await maintain(db)
        existing = db.get(RealtimeClient, client_id)
        if existing:
            if (existing.user_id, existing.family) != (user_id, family):
                raise HTTPException(404, "Realtime connection not found")
            existing.heartbeat_at = now()
            return existing.initial_cursor
        sockets = manager.sockets(user_id, db)
        if len(sockets) >= MAX_CLIENTS:
            raise HTTPException(429, "Too many active realtime connections")
        cursor = db.scalar(select(func.max(RealtimeEvent.id))) or 0
        db.add(
            RealtimeClient(
                id=client_id,
                user_id=user_id,
                family=family,
                heartbeat_at=now(),
                initial_cursor=cursor,
            )
        )
        if not sockets:
            await publish_presence(db, user, True)
        return cursor


def require_client(db, user_id, family, client_id):
    require_session(db, user_id, family)
    client = db.get(RealtimeClient, client_id)
    if (
        client is None
        or (client.user_id, client.family) != (user_id, family)
        or client.heartbeat_at <= lease_cutoff()
    ):
        raise RealtimeDisconnected()
    return client


def read_events(db, client, cursor):
    cutoff = now() - EVENT_RETENTION
    rows = list(
        db.scalars(
            select(RealtimeEvent)
            .where(
                RealtimeEvent.user_id == client.user_id,
                or_(
                    RealtimeEvent.client_id.is_(None),
                    RealtimeEvent.client_id == client.id,
                ),
                RealtimeEvent.id > max(cursor, client.initial_cursor),
                RealtimeEvent.created_at > cutoff,
            )
            .order_by(RealtimeEvent.id)
            .limit(BATCH_SIZE)
        )
    )
    payloads = [json.loads(row.payload) for row in rows]
    message_updates = {
        "message:new",
        "message:reaction_updated",
        "typing:start",
        "typing:stop",
        "messages:expired",
        "conversation:timer_updated",
    }
    scoped = {
        event.get("message", {}).get("conversation_id") or event.get("conversation_id")
        for event in payloads
        if event["type"] in message_updates
    }
    memberships = (
        set(
            db.scalars(
                select(ConversationMember.conversation_id).where(
                    ConversationMember.user_id == client.user_id,
                    ConversationMember.conversation_id.in_(scoped),
                )
            )
        )
        if scoped
        else set()
    )
    events = []
    instant = now()
    for event in payloads:
        if event["type"] in message_updates:
            message = event.get("message", {})
            chat_id = message.get("conversation_id") or event.get("conversation_id")
            expiry = message.get("expires_at")
            if chat_id not in memberships or (
                expiry and datetime.fromisoformat(expiry) <= instant
            ):
                continue
        events.append(event)
    return {
        "events": events,
        "cursor": rows[-1].id if rows else max(cursor, client.initial_cursor),
        "more": len(rows) == BATCH_SIZE,
    }


async def poll(user_id, family, client_id, cursor):
    with realtime_session() as db:
        client = require_client(db, user_id, family, client_id)
        refresh = client.heartbeat_at <= now() - timedelta(seconds=HEARTBEAT_SECONDS)
        due = db.scalar(
            select(RealtimeCall.id).where(RealtimeCall.deadline <= time()).limit(1)
        )
        if not refresh and not due:
            return read_events(db, client, cursor)
    async with realtime_transaction() as db:
        client = require_client(db, user_id, family, client_id)
        if refresh:
            client.heartbeat_at = now()
        await maintain(db)
        if refresh:
            db.execute(
                delete(RealtimeEvent).where(
                    RealtimeEvent.id.in_(
                        select(RealtimeEvent.id)
                        .where(RealtimeEvent.created_at <= now() - EVENT_RETENTION)
                        .limit(500)
                    )
                )
            )
        return read_events(db, client, cursor)
