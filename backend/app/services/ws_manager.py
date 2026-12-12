import asyncio
from collections import defaultdict
from contextlib import suppress
from time import time

from fastapi import WebSocket
from fastapi.encoders import jsonable_encoder


class ConnectionManager:
    def __init__(self) -> None:
        self.expiry: dict[WebSocket, float] = {}
        self.sessions: dict[WebSocket, str] = {}
        self.connections: dict[str, set[WebSocket]] = defaultdict(set)

    async def connect(
        self,
        user_id: str,
        websocket: WebSocket,
        key: str,
        expiry: float,
        subprotocol: str | None = None,
    ) -> None:
        await websocket.accept(subprotocol=subprotocol)
        self.expiry[websocket] = expiry
        self.sessions[websocket] = key
        self.connections[user_id].add(websocket)

    def disconnect(self, user_id: str, websocket: WebSocket) -> bool:
        self.expiry.pop(websocket, None)
        self.sessions.pop(websocket, None)
        if websocket not in self.connections.get(user_id, ()):
            return False
        self.connections[user_id].discard(websocket)
        if not self.connections[user_id]:
            del self.connections[user_id]
            return True
        return False

    async def revoke_user(self, user_id: str):
        families = {
            self.sessions.get(socket) for socket in self.connections.get(user_id, ())
        }
        for family in families:
            if family:
                await self.revoke(family)

    async def revoke(self, key: str):
        from app.services.group_call_manager import group_calls

        targets = [
            (user_id, socket)
            for user_id, sockets in self.connections.items()
            for socket in sockets
            if self.sessions.get(socket) == key
        ]
        for user_id, socket in targets:
            self.disconnect(user_id, socket)
            with suppress(RuntimeError, OSError):
                await socket.close(code=4401)
            await group_calls.disconnected(user_id, socket)

    def sockets(self, user_id: str) -> list[WebSocket]:
        return [
            socket
            for socket in self.connections.get(user_id, ())
            if socket in self.sessions and self.expiry[socket] > time()
        ]

    async def send_socket(self, socket: WebSocket, event: dict) -> bool:
        if socket not in self.sessions or self.expiry[socket] <= time():
            return False
        try:
            await asyncio.wait_for(socket.send_json(jsonable_encoder(event)), 5)
        except Exception:  # noqa: BLE001 - dead sockets can fail in multiple ways
            self.sessions.pop(socket, None)
            with suppress(RuntimeError, OSError):
                await socket.close(code=1011)
            return False
        return True

    async def send(self, user_id: str, event: dict) -> None:
        for socket in self.sockets(user_id):
            await self.send_socket(socket, event)

    async def broadcast(
        self, user_ids: list[str], event: dict, exclude: str | None = None
    ) -> None:
        await asyncio.gather(
            *(self.send(user_id, event) for user_id in user_ids if user_id != exclude)
        )


manager = ConnectionManager()
