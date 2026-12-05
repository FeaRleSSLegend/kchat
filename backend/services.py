"""Chat logic shared by the REST routes and the WebSocket endpoint."""
from __future__ import annotations

import sqlite3
from typing import Any

from fastapi import HTTPException

from db import db


def start_dm(user_id: int, username: str) -> dict[str, Any]:
    target = db.user_by_username(username.strip())
    if target is None:
        raise HTTPException(status_code=404, detail="No user found with that username.")
    target_id = int(target["id"])
    if target_id == user_id:
        raise HTTPException(status_code=400, detail="You cannot start a chat with yourself.")

    conversation_id = db.get_or_create_dm(user_id, target_id)
    conversation = db.conversation(conversation_id, user_id)
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    return conversation


def create_group(user_id: int, raw_name: str) -> dict[str, Any]:
    name = raw_name.strip()
    if not 2 <= len(name) <= 40:
        raise HTTPException(status_code=400, detail="Group name must be 2-40 characters.")
    if db.group_by_name(name) is not None:
        raise HTTPException(status_code=409, detail="A group with that name already exists.")

    try:
        conversation_id = db.create_group(name, user_id)
    except sqlite3.IntegrityError:
        raise HTTPException(status_code=409, detail="A group with that name already exists.")

    conversation = db.conversation(conversation_id, user_id)
    if conversation is None:
        raise HTTPException(status_code=404, detail="Group not found.")
    return conversation


def join_group(user_id: int, raw_name: str) -> dict[str, Any]:
    name = raw_name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Enter a group name.")
    group = db.group_by_name(name)
    if group is None:
        raise HTTPException(status_code=404, detail="No group found with that name.")

    conversation_id = int(group["id"])
    db.join_group(conversation_id, user_id)
    conversation = db.conversation(conversation_id, user_id)
    if conversation is None:
        raise HTTPException(status_code=404, detail="Group not found.")
    return conversation


BAD_REPLY = "You can only reply to a message in this conversation."


def valid_reply(conversation_id: int, reply_to_id: int | None) -> bool:
    return reply_to_id is None or db.message_in_conversation(reply_to_id, conversation_id)


def save_message(
    conversation_id: int,
    sender_id: int,
    content: str,
    reply_to_id: int | None = None,
    attachment: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], list[int]]:
    """Persist a message; returns it with the member ids to deliver it to."""
    message = db.create_message(conversation_id, sender_id, content, reply_to_id, attachment)
    return message, db.member_ids(conversation_id)
