"""The transport-independent realtime event log and connection leases."""

import asyncio
import json
from contextlib import asynccontextmanager, contextmanager, nullcontext
from contextvars import ContextVar
from datetime import timedelta

from fastapi.encoders import jsonable_encoder
from sqlalchemy import insert, select
from sqlalchemy.exc import OperationalError

from app.core.database import SessionLocal
from app.models import RealtimeClient, RealtimeEvent, now

HEARTBEAT_SECONDS = 8
LEASE_SECONDS = 60
EVENT_RETENTION = timedelta(minutes=10)
_session = ContextVar("realtime_session", default=None)


@asynccontextmanager
async def realtime_transaction():
    with SessionLocal() as db:
        # libSQL can return SQLITE_BUSY instead of waiting for the current writer.
        # Retry only lock acquisition, before any event or business mutation.
        for attempt in range(5):
            try:
                db.connection().exec_driver_sql("BEGIN IMMEDIATE")
                break
            except (OperationalError, ValueError) as error:
                message = str(error).lower()
                if attempt == 4 or not any(
                    key in message for key in ("database is locked", "sqlite_busy")
                ):
                    raise
                db.rollback()
                await asyncio.sleep(0.025 * 2**attempt)
        token = _session.set(db)
        try:
            yield db
            db.commit()
        finally:
            _session.reset(token)


@contextmanager
def realtime_session():
    current = _session.get()
    if current is not None:
        yield current
    else:
        with SessionLocal.begin() as db:
            yield db


def lease_cutoff():
    return now() - timedelta(seconds=LEASE_SECONDS)


class ConnectionManager:
    def online_users(self, db, user_ids) -> set[str]:
        return set(
            db.scalars(
                select(RealtimeClient.user_id)
                .where(
                    RealtimeClient.user_id.in_(user_ids),
                    RealtimeClient.heartbeat_at > lease_cutoff(),
                )
                .distinct()
            )
        )

    def sockets(self, user_id: str, db=None) -> list[str]:
        query = select(RealtimeClient.id).where(
            RealtimeClient.user_id == user_id,
            RealtimeClient.heartbeat_at > lease_cutoff(),
        )
        if db is not None:
            return list(db.scalars(query))
        with realtime_session() as session:
            return list(session.scalars(query))

    async def send_socket(self, client_id: str | None, event: dict) -> bool:
        if not client_id:
            return False
        with realtime_session() as db:
            client = db.get(RealtimeClient, client_id)
            if client is None or client.heartbeat_at <= lease_cutoff():
                return False
            db.add(
                RealtimeEvent(
                    user_id=client.user_id,
                    client_id=client_id,
                    payload=json.dumps(jsonable_encoder(event), separators=(",", ":")),
                )
            )
        return True

    async def send(self, user_id: str, event: dict, *, db=None) -> None:
        await self.broadcast([user_id], event, db=db)

    async def broadcast(
        self, user_ids: list[str], event: dict, exclude: str | None = None, *, db=None
    ) -> None:
        recipients = set(user_ids) - {exclude}
        if not recipients:
            return
        payload = json.dumps(jsonable_encoder(event), separators=(",", ":"))
        with realtime_session() if db is None else nullcontext(db) as session:
            session.execute(
                insert(RealtimeEvent).values(
                    [{"user_id": user_id, "payload": payload} for user_id in recipients]
                )
            )

    async def revoke(self, key: str) -> None:
        from app.services.realtime import remove_clients

        await remove_clients(RealtimeClient.family == key)

    async def revoke_user(self, user_id: str) -> None:
        from app.services.realtime import remove_clients

        await remove_clients(RealtimeClient.user_id == user_id)


manager = ConnectionManager()
