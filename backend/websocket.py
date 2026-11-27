"""The /ws endpoint and the connection manager (online users, broadcasting)."""
from __future__ import annotations

import asyncio
import json
from typing import Any

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect

import services
from db import db


class ConnectionManager:
    def __init__(self) -> None:
        self._connections: dict[int, set[WebSocket]] = {}
        self._lock = asyncio.Lock()

    async def connect(self, websocket: WebSocket, user_id: int) -> None:
        await websocket.accept()
        async with self._lock:
            self._connections.setdefault(user_id, set()).add(websocket)

    async def disconnect(self, websocket: WebSocket, user_id: int) -> bool:
        async with self._lock:
            sockets = self._connections.get(user_id)
            if sockets is None:
                return False
            sockets.discard(websocket)
            if sockets:
                return False
            self._connections.pop(user_id, None)
            return True

    def online_user_ids(self) -> list[int]:
        return list(self._connections.keys())

    async def send_to_user(self, user_id: int, payload: dict[str, Any]) -> None:
        for websocket in list(self._connections.get(user_id, set())):
            try:
                await websocket.send_json(payload)
            except Exception:
                pass

    async def send_to_users(self, user_ids: list[int], payload: dict[str, Any]) -> None:
        await asyncio.gather(
            *(self.send_to_user(user_id, payload) for user_id in user_ids)
        )

    async def broadcast(self, payload: dict[str, Any]) -> None:
        tasks = []
        for sockets in list(self._connections.values()):
            for websocket in list(sockets):
                tasks.append(self._safe_send(websocket, payload))
        if tasks:
            await asyncio.gather(*tasks)

    @staticmethod
    async def _safe_send(websocket: WebSocket, payload: dict[str, Any]) -> None:
        try:
            await websocket.send_json(payload)
        except Exception:
            pass


manager = ConnectionManager()
router = APIRouter()


def parse_int(value: Any) -> int | None:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return None
    return parsed


@router.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket, token: str | None = Query(default=None)) -> None:
    user = db.user_by_token(token) if token else None
    if user is None:
        await websocket.accept()
        await websocket.close(code=4001)
        return

    user_id = int(user["id"])
    await manager.connect(websocket, user_id)
    try:
        await websocket.send_json(
            {"type": "presence_list", "userIds": sorted(manager.online_user_ids())}
        )
        await manager.broadcast(
            {"type": "presence", "userId": user_id, "online": True}
        )

        while True:
            raw = await websocket.receive_text()
            try:
                data = json.loads(raw)
            except json.JSONDecodeError:
                await websocket.send_json({"type": "error", "message": "Malformed message."})
                continue
            if not isinstance(data, dict):
                await websocket.send_json({"type": "error", "message": "Malformed message."})
                continue

            event_type = data.get("type")
            if event_type == "ping":
                await websocket.send_json({"type": "pong"})
                continue

            if event_type != "message":
                await websocket.send_json(
                    {"type": "error", "message": "Unsupported socket event."}
                )
                continue

            conversation_id = parse_int(data.get("conversationId"))
            content = data.get("content")
            if conversation_id is None or not isinstance(content, str):
                await websocket.send_json(
                    {"type": "error", "message": "A message needs a conversation and text."}
                )
                continue

            content = content.strip()
            if not content:
                await websocket.send_json(
                    {"type": "error", "message": "Message cannot be empty."}
                )
                continue
            if len(content) > 4000:
                await websocket.send_json(
                    {"type": "error", "message": "Message is too long."}
                )
                continue
            if not db.is_member(conversation_id, user_id):
                await websocket.send_json(
                    {"type": "error", "message": "You are not a member of this conversation."}
                )
                continue

            message, member_ids = services.save_message(conversation_id, user_id, content)
            await manager.send_to_users(
                member_ids,
                {"type": "new_message", "message": message},
            )
    except WebSocketDisconnect:
        pass
    finally:
        last_connection = await manager.disconnect(websocket, user_id)
        if last_connection:
            await manager.broadcast(
                {"type": "presence", "userId": user_id, "online": False}
            )
