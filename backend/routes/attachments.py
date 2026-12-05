"""REST routes: upload a file into a conversation, and download it again.

Download URLs carry a random unguessable key instead of a login header, so
<img>, <video> and <audio> tags can load them. Only known media types are
served inline; everything else is forced to download, so an uploaded HTML or
SVG file can never run on this site.
"""
from __future__ import annotations

import re
import secrets
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse

import services
from auth import get_current_user
from config import MAX_UPLOAD_BYTES, UPLOAD_DIR
from db import db
from websocket import manager

router = APIRouter()

INLINE_TYPES = {
    "image": {"image/png", "image/jpeg", "image/gif", "image/webp"},
    "video": {"video/mp4", "video/webm", "video/quicktime"},
    "audio": {"audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav"},
}
KEY_RE = re.compile(r"^[A-Za-z0-9_-]{20,80}$")


def attachment_kind(mime: str, voice: bool) -> str:
    for kind, types in INLINE_TYPES.items():
        if mime in types:
            return "voice" if voice and kind == "audio" else kind
    return "file"


@router.post("/api/conversations/{conversation_id}/attachments")
async def upload_attachment(
    conversation_id: int,
    file: UploadFile = File(...),
    caption: str = Form(default="", max_length=4000),
    voice: bool = Form(default=False),
    duration: int | None = Form(default=None, ge=0, le=3600),
    replyToId: int | None = Form(default=None),
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    if not db.is_member(conversation_id, user["id"]):
        raise HTTPException(status_code=403, detail="You are not a member of this conversation.")
    if not services.valid_reply(conversation_id, replyToId):
        raise HTTPException(status_code=400, detail=services.BAD_REPLY)

    mime = (file.content_type or "").split(";")[0].strip().lower()
    mime = mime or "application/octet-stream"
    name = Path((file.filename or "").replace("\\", "/")).name[-200:] or "file"

    UPLOAD_DIR.mkdir(exist_ok=True)
    key = secrets.token_urlsafe(32)
    path = UPLOAD_DIR / key
    size = 0
    saved = False
    try:
        with path.open("wb") as target:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_UPLOAD_BYTES:
                    limit = MAX_UPLOAD_BYTES // (1024 * 1024)
                    raise HTTPException(status_code=413, detail=f"Files can be up to {limit} MB.")
                target.write(chunk)
        if size == 0:
            raise HTTPException(status_code=400, detail="That file is empty.")

        message, member_ids = services.save_message(
            conversation_id,
            user["id"],
            caption.strip(),
            reply_to_id=replyToId,
            attachment={
                "file_key": key,
                "name": name,
                "mime": mime,
                "size": size,
                "kind": attachment_kind(mime, voice),
                "duration_seconds": duration,
            },
        )
        saved = True
    finally:
        if not saved:
            path.unlink(missing_ok=True)

    await manager.send_to_users(member_ids, {"type": "new_message", "message": message})
    return message


@router.get("/api/files/{key}")
def download_attachment(key: str) -> FileResponse:
    row = db.attachment_by_key(key) if KEY_RE.match(key) else None
    path = UPLOAD_DIR / key
    if row is None or not path.is_file():
        raise HTTPException(status_code=404, detail="File not found.")
    inline = row["kind"] != "file"
    return FileResponse(
        path,
        media_type=row["mime"] if inline else "application/octet-stream",
        filename=row["name"],
        content_disposition_type="inline" if inline else "attachment",
        headers={
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox",
        },
    )
