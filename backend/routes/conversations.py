"""REST routes: conversations, DMs, groups, and conversation messages."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException

import services
from auth import get_current_user
from db import db
from models import DmBody, GroupBody, MessageBody
from websocket import manager

router = APIRouter()


@router.get("/api/conversations")
def conversations(user: dict[str, Any] = Depends(get_current_user)) -> list[dict[str, Any]]:
    return db.list_conversations(user["id"])


@router.post("/api/conversations/dm")
def start_dm(body: DmBody, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    return services.start_dm(user["id"], body.username)


@router.post("/api/groups")
def create_group(body: GroupBody, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    return services.create_group(user["id"], body.name)


@router.post("/api/groups/join")
def join_group(body: GroupBody, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    return services.join_group(user["id"], body.name)


@router.get("/api/conversations/{conversation_id}/messages")
def conversation_messages(
    conversation_id: int, user: dict[str, Any] = Depends(get_current_user)
) -> list[dict[str, Any]]:
    if not db.is_member(conversation_id, user["id"]):
        raise HTTPException(status_code=403, detail="You are not a member of this conversation.")
    return db.messages(conversation_id)


@router.get("/api/conversations/{conversation_id}/calls")
def conversation_calls(
    conversation_id: int, user: dict[str, Any] = Depends(get_current_user)
) -> list[dict[str, Any]]:
    """Call history for one conversation; members only."""
    if not db.is_member(conversation_id, user["id"]):
        raise HTTPException(status_code=403, detail="You are not a member of this conversation.")
    return db.call_logs(conversation_id)


@router.post("/api/conversations/{conversation_id}/messages")
async def send_message(
    conversation_id: int,
    body: MessageBody,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    if not db.is_member(conversation_id, user["id"]):
        raise HTTPException(status_code=403, detail="You are not a member of this conversation.")
    content = body.content.strip()
    if not content:
        raise HTTPException(status_code=400, detail="Message cannot be empty.")
    if not services.valid_reply(conversation_id, body.replyToId):
        raise HTTPException(status_code=400, detail=services.BAD_REPLY)

    message, member_ids = services.save_message(
        conversation_id, user["id"], content, reply_to_id=body.replyToId
    )
    await manager.send_to_users(member_ids, {"type": "new_message", "message": message})
    return message
