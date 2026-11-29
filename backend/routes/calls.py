"""REST routes: ICE server configuration for WebRTC calls.

The client asks for the list right before it builds an RTCPeerConnection.
Servers come from the ICE_SERVERS environment variable (a JSON string) so
TURN credentials stay out of the repository; without it we serve a public
STUN server, which is enough for two browsers on the same machine.
"""
from __future__ import annotations

import json
import logging
import os
from typing import Any

from fastapi import APIRouter, Depends

from auth import get_current_user

logger = logging.getLogger("uvicorn")

DEFAULT_ICE_SERVERS: list[dict[str, Any]] = [
    {"urls": "stun:stun.l.google.com:19302"}
]

router = APIRouter()


def ice_servers() -> list[dict[str, Any]]:
    """Read ICE_SERVERS from the environment, falling back to plain STUN."""
    raw = os.environ.get("ICE_SERVERS", "").strip()
    if not raw:
        return list(DEFAULT_ICE_SERVERS)

    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        logger.warning("ICE_SERVERS is not valid JSON; using the default STUN server.")
        return list(DEFAULT_ICE_SERVERS)

    if not isinstance(parsed, list):
        logger.warning("ICE_SERVERS is not a JSON list; using the default STUN server.")
        return list(DEFAULT_ICE_SERVERS)

    servers = [entry for entry in parsed if isinstance(entry, dict)]
    if not servers:
        logger.warning("ICE_SERVERS holds no servers; using the default STUN server.")
        return list(DEFAULT_ICE_SERVERS)
    return servers


@router.get("/api/ice")
def ice(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    return {"iceServers": ice_servers()}
