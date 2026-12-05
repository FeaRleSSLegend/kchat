"""Pydantic request bodies for the REST API."""
from __future__ import annotations

from pydantic import BaseModel, Field


class AuthBody(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)


class DmBody(BaseModel):
    username: str = Field(min_length=1, max_length=64)


class GroupBody(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class MessageBody(BaseModel):
    content: str = Field(min_length=1, max_length=4000)
    replyToId: int | None = None
