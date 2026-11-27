"""REST routes: /api/signup, /api/login, /api/me."""
from __future__ import annotations

import sqlite3
from typing import Any

from fastapi import APIRouter, Depends, HTTPException

from auth import get_current_user, hash_password, verify_password
from config import USERNAME_RE
from db import db, public_user
from models import AuthBody

router = APIRouter()


@router.post("/api/signup")
def signup(body: AuthBody) -> dict[str, Any]:
    username = body.username.strip()
    if not USERNAME_RE.match(username):
        raise HTTPException(
            status_code=400,
            detail="Username must be 3-20 characters using letters, numbers, or underscores.",
        )
    if len(body.password) < 6:
        raise HTTPException(status_code=400, detail="Password must be at least 6 characters.")

    try:
        user = db.create_user(username, hash_password(body.password))
    except sqlite3.IntegrityError:
        raise HTTPException(status_code=409, detail="That username is already taken.")

    return {"token": db.create_session(user["id"]), "user": user}


@router.post("/api/login")
def login(body: AuthBody) -> dict[str, Any]:
    user = db.user_by_username(body.username.strip())
    if user is None or not verify_password(body.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid username or password.")
    return {
        "token": db.create_session(int(user["id"])),
        "user": public_user(user),
    }


@router.get("/api/me")
def me(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    return user
