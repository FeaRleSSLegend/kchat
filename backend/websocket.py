"""The /ws endpoint and the connection manager (online users, broadcasting).

Besides chat messages, /ws carries the signaling for calls:
- 1:1 calls: offers, answers, ICE candidates, rejections, and hang-ups.
- Group call rooms: join/leave plus the per-peer offers/answers/ICE used to
  build the mesh.

Signaling only moves the SDP and candidate blobs between the sockets; the
media itself never touches this server. Nothing is stored in the database
except the call_logs rows written when a call or a room session ends.
"""
from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import dataclass
from typing import Any

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect

import services
from db import call_log_time, db

logger = logging.getLogger("uvicorn")

CALL_TYPES = {"voice", "video"}
# The call messages a client may send. Anything else stays unsupported.
CALL_EVENTS = {"call_offer", "call_answer", "ice_candidate", "call_reject", "call_end"}
# The group call room messages a client may send.
ROOM_EVENTS = {"room_join", "room_leave", "room_offer", "room_answer", "room_ice"}

ROOM_MAX_PARTICIPANTS = 8
# A call nobody answers is a missed call after 45 seconds.
CALL_RING_TIMEOUT_SECONDS = 45


@dataclass
class ActiveCall:
    conversation_id: int
    caller_id: int
    callee_id: int
    call_type: str
    started_at: str
    answered: bool = False
    timeout: asyncio.Task[None] | None = None


# conversation_id -> the call currently ringing or active in that DM.
active_calls: dict[int, ActiveCall] = {}
# conversation_id -> user_id -> {"username", "joined_at"} for open group rooms.
rooms: dict[int, dict[int, dict[str, str]]] = {}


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


# ---------- 1:1 call logs ----------


async def publish_call_log(conversation_id: int, log: dict[str, Any]) -> None:
    """Tell every member of the conversation about a finished call."""
    await manager.send_to_users(
        db.member_ids(conversation_id), {"type": "call_log", "log": log}
    )


async def finalize_call(call: ActiveCall, status: str) -> None:
    """Save the log row for a finished 1:1 call and notify the members."""
    timeout = call.timeout
    call.timeout = None
    if timeout is not None and timeout is not asyncio.current_task():
        timeout.cancel()
    if active_calls.get(call.conversation_id) is call:
        active_calls.pop(call.conversation_id, None)

    log = db.insert_call_log(
        conversation_id=call.conversation_id,
        caller_id=call.caller_id,
        callee_id=call.callee_id,
        call_type=call.call_type,
        status=status,
        started_at=call.started_at,
    )
    logger.info(
        "Call: logged conversation %s (%s call, %s, user %s -> user %s)",
        call.conversation_id,
        call.call_type,
        status,
        call.caller_id,
        call.callee_id,
    )
    await publish_call_log(call.conversation_id, log)


async def ring_timeout(conversation_id: int, call: ActiveCall) -> None:
    """Nobody answered within 45 seconds: the call is missed."""
    try:
        await asyncio.sleep(CALL_RING_TIMEOUT_SECONDS)
    except asyncio.CancelledError:
        return
    if active_calls.get(conversation_id) is not call or call.answered:
        return
    await finalize_call(call, "missed")
    # Both sides clean up: the caller sees the ring end, the callee's screen goes.
    await manager.send_to_user(
        call.caller_id, {"type": "call_end", "fromUserId": call.callee_id}
    )
    await manager.send_to_user(
        call.callee_id, {"type": "call_end", "fromUserId": call.caller_id}
    )


def find_call_between(user_a: int, user_b: int) -> ActiveCall | None:
    for call in active_calls.values():
        if {call.caller_id, call.callee_id} == {user_a, user_b}:
            return call
    return None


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

        # A leftover call in this DM never finished cleanly: close it out first.
        previous = active_calls.get(conversation_id)
        if previous is not None:
            await finalize_call(previous, "failed")

        call = ActiveCall(
            conversation_id=conversation_id,
            caller_id=user_id,
            callee_id=to_user_id,
            call_type=call_type,
            started_at=call_log_time(),
        )
        active_calls[conversation_id] = call
        call.timeout = asyncio.create_task(ring_timeout(conversation_id, call))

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
        call = find_call_between(user_id, to_user_id)
        if call is not None and call.callee_id == user_id and call.caller_id == to_user_id:
            if not call.answered:
                call.answered = True
                if call.timeout is not None:
                    call.timeout.cancel()
                    call.timeout = None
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
        call = find_call_between(user_id, to_user_id)
        if call is not None:
            if call.answered:
                status = "completed"
            elif user_id == call.caller_id:
                # The caller hung up while it was still ringing.
                status = "missed"
            else:
                # The callee's side ended an unanswered call: not a clean decline.
                status = "failed"
            await finalize_call(call, status)
        return

    if event_type == "call_reject":
        await manager.send_to_user(
            to_user_id, {"type": "call_reject", "fromUserId": user_id}
        )
        call = find_call_between(user_id, to_user_id)
        if call is not None and call.callee_id == user_id and call.caller_id == to_user_id:
            await finalize_call(call, "failed" if call.answered else "declined")
        return

    await reject_call(websocket, user_id, event_type, "Unsupported call event.")


# ---------- group call rooms ----------


def room_participants(conversation_id: int) -> list[dict[str, Any]]:
    members = rooms.get(conversation_id, {})
    return [
        {"userId": member_id, "username": profile["username"]}
        for member_id, profile in sorted(members.items())
    ]


async def broadcast_room_state(conversation_id: int) -> None:
    """Tell every member of the group who is in the room right now."""
    await manager.send_to_users(
        db.member_ids(conversation_id),
        {
            "type": "room_state",
            "conversationId": conversation_id,
            "participants": room_participants(conversation_id),
        },
    )


async def leave_room(conversation_id: int, user_id: int, reason: str) -> None:
    """Remove one user from a room, save their session, broadcast the state.

    The room itself stays open until its last participant leaves.
    """
    members = rooms.get(conversation_id)
    if members is None or user_id not in members:
        return
    profile = members.pop(user_id)
    logger.info(
        "Room: user %s left room in conversation %s (%s)",
        user_id,
        conversation_id,
        reason,
    )
    log = db.insert_call_log(
        conversation_id=conversation_id,
        caller_id=user_id,
        callee_id=None,
        call_type="group",
        status="completed",
        started_at=profile["joined_at"],
    )
    await publish_call_log(conversation_id, log)
    if not members:
        rooms.pop(conversation_id, None)
    await broadcast_room_state(conversation_id)


async def reject_room(websocket: WebSocket, user_id: int, event_type: Any, message: str) -> None:
    """Refuse a bad room message: tell the sender, log it, never log the payload."""
    logger.warning("Room: rejected %s from user %s", event_type, user_id)
    await websocket.send_json({"type": "error", "message": message})


async def handle_room_event(
    websocket: WebSocket, user_id: int, username: str, data: dict[str, Any]
) -> None:
    """Validate one room message, then join/leave or forward it to a peer."""
    event_type = data.get("type")

    conversation_id = parse_int(data.get("conversationId"))
    if conversation_id is None:
        await reject_room(websocket, user_id, event_type, "That call room is not valid.")
        return

    if not db.is_member(conversation_id, user_id):
        await reject_room(
            websocket, user_id, event_type, "You are not a member of this conversation."
        )
        return

    if db.conversation_type(conversation_id) != "group":
        await reject_room(websocket, user_id, event_type, "Call rooms are for group chats.")
        return

    if event_type == "room_join":
        members = rooms.setdefault(conversation_id, {})
        if user_id in members:
            # Already in this room; re-joining changes nothing.
            return
        if len(members) >= ROOM_MAX_PARTICIPANTS:
            await reject_room(websocket, user_id, event_type, "That call room is full.")
            return
        members[user_id] = {"username": username, "joined_at": call_log_time()}
        logger.info(
            "Room: user %s joined room in conversation %s", user_id, conversation_id
        )
        await broadcast_room_state(conversation_id)
        return

    if event_type == "room_leave":
        if user_id not in rooms.get(conversation_id, {}):
            await reject_room(websocket, user_id, event_type, "You are not in that call.")
            return
        await leave_room(conversation_id, user_id, "requested")
        return

    # room_offer / room_answer / room_ice: mesh signaling, target user only.
    to_user_id = parse_int(data.get("toUserId"))
    if to_user_id is None or to_user_id == user_id:
        await reject_room(websocket, user_id, event_type, "That call signal is not valid.")
        return

    members = rooms.get(conversation_id, {})
    if user_id not in members:
        await reject_room(websocket, user_id, event_type, "You are not in that call.")
        return
    if to_user_id not in members:
        await reject_room(websocket, user_id, event_type, "That person is not in the call.")
        return

    if event_type in {"room_offer", "room_answer"}:
        sdp = data.get("sdp")
        if not isinstance(sdp, str) or not sdp.strip():
            await reject_room(websocket, user_id, event_type, "That call signal is not valid.")
            return
        payload = {
            "type": event_type,
            "fromUserId": user_id,
            "conversationId": conversation_id,
            "sdp": sdp,
        }
    elif event_type == "room_ice":
        candidate = data.get("candidate")
        if not isinstance(candidate, dict):
            await reject_room(websocket, user_id, event_type, "That call signal is not valid.")
            return
        payload = {
            "type": "room_ice",
            "fromUserId": user_id,
            "conversationId": conversation_id,
            "candidate": candidate,
        }
    else:
        await reject_room(websocket, user_id, event_type, "Unsupported room event.")
        return

    # Ids only: SDP and candidate contents are never logged.
    logger.info(
        "Room: %s from user %s to user %s (conversation %s)",
        event_type,
        user_id,
        to_user_id,
        conversation_id,
    )
    await manager.send_to_user(to_user_id, payload)


async def handle_offline(user_id: int) -> None:
    """The user's last socket closed: end their calls and rooms."""
    for call in list(active_calls.values()):
        if user_id not in (call.caller_id, call.callee_id):
            continue
        other_id = call.callee_id if user_id == call.caller_id else call.caller_id
        await finalize_call(call, "completed" if call.answered else "missed")
        await manager.send_to_user(other_id, {"type": "call_end", "fromUserId": user_id})

    for conversation_id in list(rooms):
        await leave_room(conversation_id, user_id, "disconnected")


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

        # Current room state so a freshly opened client sees open rooms.
        for conversation_id in list(rooms):
            await websocket.send_json(
                {
                    "type": "room_state",
                    "conversationId": conversation_id,
                    "participants": room_participants(conversation_id),
                }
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

            if isinstance(event_type, str) and event_type in ROOM_EVENTS:
                await handle_room_event(websocket, user_id, str(user["username"]), data)
                continue

            if event_type == "typing":
                # Relayed to the other members only; never stored.
                conversation_id = parse_int(data.get("conversationId"))
                if conversation_id is None or not db.is_member(conversation_id, user_id):
                    continue
                await manager.send_to_users(
                    [m for m in db.member_ids(conversation_id) if m != user_id],
                    {
                        "type": "typing",
                        "conversationId": conversation_id,
                        "userId": user_id,
                        "username": str(user["username"]),
                        "typing": data.get("typing") is True,
                    },
                )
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

            reply_to_id = parse_int(data.get("replyToId"))
            if not services.valid_reply(conversation_id, reply_to_id):
                await websocket.send_json({"type": "error", "message": services.BAD_REPLY})
                continue

            message, member_ids = services.save_message(
                conversation_id, user_id, content, reply_to_id=reply_to_id
            )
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
            await handle_offline(user_id)
