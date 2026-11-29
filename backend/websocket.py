"""The /ws endpoint and the connection manager (online users, broadcasting).

Besides chat messages, /ws carries the signaling for 1:1 calls: offers,
answers, ICE candidates, rejections, and hang-ups. Signaling only moves the
SDP and candidate blobs between the two sockets; the media itself never
touches this server.
"""
from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect

import services
from db import db

logger = logging.getLogger("uvicorn")

CALL_TYPES = {"voice", "video"}
# The call messages a client may send. Anything else stays unsupported.
CALL_EVENTS = {"call_offer", "call_answer", "ice_candidate", "call_reject", "call_end"}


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


async def reject_call(websocket: WebSocket, user_id: int, event_type: Any, message: str) -> None:
    """Refuse a bad call message: tell the sender, log it, never log the payload."""
    logger.warning("Call: rejected %s from user %s", event_type, user_id)
    await websocket.send_json({"type": "error", "message": message})


async def handle_call_event(websocket: WebSocket, user_id: int, data: dict[str, Any]) -> None:
    """Validate one signaling message and forward it to the target user only."""
    event_type = data.get("type")

    if event_type == "call_offer":
        conversation_id = parse_int(data.get("conversationId"))
        to_user_id = parse_int(data.get("toUserId"))
        call_type = data.get("callType")
        sdp = data.get("sdp")
        if (
            conversation_id is None
            or to_user_id is None
            or not isinstance(call_type, str)
            or call_type not in CALL_TYPES
            or not isinstance(sdp, str)
            or not sdp.strip()
        ):
            await reject_call(websocket, user_id, event_type, "That call offer is not valid.")
            return

        if not db.is_member(conversation_id, user_id) or not db.is_member(
            conversation_id, to_user_id
        ):
            await reject_call(
                websocket, user_id, event_type, "You are not a member of this conversation."
            )
            return

        if to_user_id not in manager.online_user_ids():
            logger.warning(
                "Call: rejected offer from user %s to offline user %s", user_id, to_user_id
            )
            await websocket.send_json(
                {"type": "call_error", "message": "User is offline."}
            )
            return

        logger.info(
            "Call: offer from user %s to user %s (conversation %s, %s)",
            user_id,
            to_user_id,
            conversation_id,
            call_type,
        )
        await manager.send_to_user(
            to_user_id,
            {
                "type": "call_offer",
                "fromUserId": user_id,
                "conversationId": conversation_id,
                "callType": call_type,
                "sdp": sdp,
            },
        )
        return

    to_user_id = parse_int(data.get("toUserId"))
    if to_user_id is None:
        await reject_call(websocket, user_id, event_type, "That call signal is not valid.")
        return

    if event_type == "call_answer":
        sdp = data.get("sdp")
        if not isinstance(sdp, str) or not sdp.strip():
            await reject_call(websocket, user_id, event_type, "That call signal is not valid.")
            return
        await manager.send_to_user(
            to_user_id,
            {"type": "call_answer", "fromUserId": user_id, "sdp": sdp},
        )
        return

    if event_type == "ice_candidate":
        candidate = data.get("candidate")
        if not isinstance(candidate, dict):
            await reject_call(websocket, user_id, event_type, "That call signal is not valid.")
            return
        await manager.send_to_user(
            to_user_id,
            {"type": "ice_candidate", "fromUserId": user_id, "candidate": candidate},
        )
        return

    if event_type == "call_end":
        logger.info("Call: end from user %s to user %s", user_id, to_user_id)
        await manager.send_to_user(
            to_user_id, {"type": "call_end", "fromUserId": user_id}
        )
        return

    if event_type == "call_reject":
        await manager.send_to_user(
            to_user_id, {"type": "call_reject", "fromUserId": user_id}
        )
        return

    await reject_call(websocket, user_id, event_type, "Unsupported call event.")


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

            if isinstance(event_type, str) and event_type in CALL_EVENTS:
                await handle_call_event(websocket, user_id, data)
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
