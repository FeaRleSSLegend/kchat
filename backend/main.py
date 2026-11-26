from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import re
import secrets
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from threading import RLock
from typing import Any

from fastapi import (
    Depends,
    FastAPI,
    Header,
    HTTPException,
    Query,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent
CLIENT_DIST = BASE_DIR.parent / "client" / "dist"
DB_PATH = BASE_DIR / "chat.db"

USERNAME_RE = re.compile(r"^[A-Za-z0-9_]{3,20}$")


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 120_000)
    return f"{salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        salt_hex, digest_hex = stored.split("$", 1)
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(digest_hex)
    except ValueError:
        return False
    actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 120_000)
    return hmac.compare_digest(actual, expected)


def public_user(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    return {"id": row["id"], "username": row["username"]}


def message_payload(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "conversationId": row["conversation_id"],
        "senderId": row["sender_id"],
        "senderUsername": row["sender_username"],
        "content": row["content"],
        "createdAt": row["created_at"],
    }


class Database:
    def __init__(self, path: Path) -> None:
        self._lock = RLock()
        self._conn = sqlite3.connect(path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.executescript(
            """
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS conversations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                type TEXT NOT NULL CHECK (type IN ('dm', 'group')),
                name TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE UNIQUE INDEX IF NOT EXISTS idx_group_name
                ON conversations(name COLLATE NOCASE)
                WHERE type = 'group';

            CREATE TABLE IF NOT EXISTS conversation_members (
                conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                PRIMARY KEY (conversation_id, user_id)
            );

            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                content TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_messages_conversation
                ON messages(conversation_id, id);
            """
        )
        self._conn.commit()

    def create_user(self, username: str, password: str) -> dict[str, Any]:
        with self._lock, self._conn:
            cursor = self._conn.execute(
                "INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)",
                (username, hash_password(password), utc_now()),
            )
            user_id = int(cursor.lastrowid)
            row = self._conn.execute(
                "SELECT id, username FROM users WHERE id = ?", (user_id,)
            ).fetchone()
        return public_user(row)

    def user_by_username(self, username: str) -> sqlite3.Row | None:
        with self._lock:
            return self._conn.execute(
                "SELECT * FROM users WHERE username = ? COLLATE NOCASE", (username,)
            ).fetchone()

    def user_by_id(self, user_id: int) -> sqlite3.Row | None:
        with self._lock:
            return self._conn.execute(
                "SELECT * FROM users WHERE id = ?", (user_id,)
            ).fetchone()

    def create_session(self, user_id: int) -> str:
        token = secrets.token_urlsafe(32)
        with self._lock, self._conn:
            self._conn.execute(
                "INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)",
                (token, user_id, utc_now()),
            )
        return token

    def user_by_token(self, token: str) -> sqlite3.Row | None:
        with self._lock:
            return self._conn.execute(
                """
                SELECT u.id, u.username
                FROM sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token = ?
                """,
                (token,),
            ).fetchone()

    def is_member(self, conversation_id: int, user_id: int) -> bool:
        with self._lock:
            row = self._conn.execute(
                """
                SELECT 1 FROM conversation_members
                WHERE conversation_id = ? AND user_id = ?
                """,
                (conversation_id, user_id),
            ).fetchone()
        return row is not None

    def member_ids(self, conversation_id: int) -> list[int]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT user_id FROM conversation_members WHERE conversation_id = ?",
                (conversation_id,),
            ).fetchall()
        return [int(row["user_id"]) for row in rows]

    def get_or_create_dm(self, user_id: int, other_id: int) -> int:
        with self._lock, self._conn:
            existing = self._conn.execute(
                """
                SELECT c.id
                FROM conversations c
                JOIN conversation_members a ON a.conversation_id = c.id AND a.user_id = ?
                JOIN conversation_members b ON b.conversation_id = c.id AND b.user_id = ?
                WHERE c.type = 'dm'
                  AND (SELECT COUNT(*) FROM conversation_members x
                       WHERE x.conversation_id = c.id) = 2
                LIMIT 1
                """,
                (user_id, other_id),
            ).fetchone()
            if existing:
                return int(existing["id"])

            cursor = self._conn.execute(
                "INSERT INTO conversations (type, name, created_at) VALUES ('dm', '', ?)",
                (utc_now(),),
            )
            conversation_id = int(cursor.lastrowid)
            self._conn.executemany(
                "INSERT INTO conversation_members (conversation_id, user_id) VALUES (?, ?)",
                [(conversation_id, user_id), (conversation_id, other_id)],
            )
        return conversation_id

    def create_group(self, name: str, creator_id: int) -> int:
        with self._lock, self._conn:
            cursor = self._conn.execute(
                "INSERT INTO conversations (type, name, created_at) VALUES ('group', ?, ?)",
                (name, utc_now()),
            )
            conversation_id = int(cursor.lastrowid)
            self._conn.execute(
                "INSERT INTO conversation_members (conversation_id, user_id) VALUES (?, ?)",
                (conversation_id, creator_id),
            )
        return conversation_id

    def group_by_name(self, name: str) -> sqlite3.Row | None:
        with self._lock:
            return self._conn.execute(
                """
                SELECT * FROM conversations
                WHERE type = 'group' AND name = ? COLLATE NOCASE
                """,
                (name,),
            ).fetchone()

    def join_group(self, conversation_id: int, user_id: int) -> None:
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT OR IGNORE INTO conversation_members (conversation_id, user_id)
                VALUES (?, ?)
                """,
                (conversation_id, user_id),
            )

    def conversation(self, conversation_id: int, viewer_id: int) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                """
                SELECT
                    c.id,
                    c.type,
                    c.name,
                    c.created_at,
                    (SELECT COUNT(*) FROM conversation_members x
                     WHERE x.conversation_id = c.id) AS member_count,
                    (SELECT u.id FROM conversation_members x
                     JOIN users u ON u.id = x.user_id
                     WHERE x.conversation_id = c.id AND x.user_id <> ?
                     LIMIT 1) AS other_user_id,
                    (SELECT u.username FROM conversation_members x
                     JOIN users u ON u.id = x.user_id
                     WHERE x.conversation_id = c.id AND x.user_id <> ?
                     LIMIT 1) AS other_username
                FROM conversations c
                WHERE c.id = ?
                """,
                (viewer_id, viewer_id, conversation_id),
            ).fetchone()
        if row is None:
            return None

        last_row = self.latest_message(conversation_id)
        is_dm = row["type"] == "dm"
        return {
            "id": int(row["id"]),
            "type": row["type"],
            "name": row["other_username"] if is_dm else row["name"],
            "otherUserId": int(row["other_user_id"]) if is_dm else None,
            "memberCount": int(row["member_count"]),
            "lastMessage": message_payload(last_row) if last_row else None,
            "createdAt": row["created_at"],
        }

    def list_conversations(self, user_id: int) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT c.id
                FROM conversations c
                JOIN conversation_members cm
                  ON cm.conversation_id = c.id AND cm.user_id = ?
                ORDER BY COALESCE(
                    (SELECT m.created_at FROM messages m
                     WHERE m.conversation_id = c.id
                     ORDER BY m.id DESC LIMIT 1),
                    c.created_at
                ) DESC, c.id DESC
                """,
                (user_id,),
            ).fetchall()
        result = []
        for row in rows:
            conversation = self.conversation(int(row["id"]), user_id)
            if conversation is not None:
                result.append(conversation)
        return result

    def latest_message(self, conversation_id: int) -> sqlite3.Row | None:
        with self._lock:
            return self._conn.execute(
                """
                SELECT m.id, m.conversation_id, m.sender_id, u.username AS sender_username,
                       m.content, m.created_at
                FROM messages m
                JOIN users u ON u.id = m.sender_id
                WHERE m.conversation_id = ?
                ORDER BY m.id DESC
                LIMIT 1
                """,
                (conversation_id,),
            ).fetchone()

    def messages(self, conversation_id: int) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT m.id, m.conversation_id, m.sender_id, u.username AS sender_username,
                       m.content, m.created_at
                FROM messages m
                JOIN users u ON u.id = m.sender_id
                WHERE m.conversation_id = ?
                ORDER BY m.id ASC
                """,
                (conversation_id,),
            ).fetchall()
        return [message_payload(row) for row in rows]

    def create_message(self, conversation_id: int, sender_id: int, content: str) -> dict[str, Any]:
        with self._lock, self._conn:
            cursor = self._conn.execute(
                """
                INSERT INTO messages (conversation_id, sender_id, content, created_at)
                VALUES (?, ?, ?, ?)
                """,
                (conversation_id, sender_id, content, utc_now()),
            )
            message_id = int(cursor.lastrowid)
            row = self._conn.execute(
                """
                SELECT m.id, m.conversation_id, m.sender_id, u.username AS sender_username,
                       m.content, m.created_at
                FROM messages m
                JOIN users u ON u.id = m.sender_id
                WHERE m.id = ?
                """,
                (message_id,),
            ).fetchone()
        return message_payload(row)


db = Database(DB_PATH)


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


class AuthBody(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)


class DmBody(BaseModel):
    username: str = Field(min_length=1, max_length=64)


class GroupBody(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class MessageBody(BaseModel):
    content: str = Field(min_length=1, max_length=4000)


app = FastAPI(title="Relay Chat API")


def current_user(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Please log in to continue.")
    token = authorization[7:].strip()
    user = db.user_by_token(token) if token else None
    if user is None:
        raise HTTPException(status_code=401, detail="Session expired. Please log in again.")
    return {"id": int(user["id"]), "username": user["username"]}


@app.post("/api/signup")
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
        user = db.create_user(username, body.password)
    except sqlite3.IntegrityError:
        raise HTTPException(status_code=409, detail="That username is already taken.")

    return {"token": db.create_session(user["id"]), "user": user}


@app.post("/api/login")
def login(body: AuthBody) -> dict[str, Any]:
    user = db.user_by_username(body.username.strip())
    if user is None or not verify_password(body.password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid username or password.")
    return {
        "token": db.create_session(int(user["id"])),
        "user": public_user(user),
    }


@app.get("/api/me")
def me(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    return user


@app.get("/api/conversations")
def conversations(user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    return db.list_conversations(user["id"])


@app.post("/api/conversations/dm")
def start_dm(body: DmBody, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    target = db.user_by_username(body.username.strip())
    if target is None:
        raise HTTPException(status_code=404, detail="No user found with that username.")
    target_id = int(target["id"])
    if target_id == user["id"]:
        raise HTTPException(status_code=400, detail="You cannot start a chat with yourself.")

    conversation_id = db.get_or_create_dm(user["id"], target_id)
    conversation = db.conversation(conversation_id, user["id"])
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    return conversation


@app.post("/api/groups")
def create_group(body: GroupBody, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    name = body.name.strip()
    if not 2 <= len(name) <= 40:
        raise HTTPException(status_code=400, detail="Group name must be 2-40 characters.")
    if db.group_by_name(name) is not None:
        raise HTTPException(status_code=409, detail="A group with that name already exists.")

    try:
        conversation_id = db.create_group(name, user["id"])
    except sqlite3.IntegrityError:
        raise HTTPException(status_code=409, detail="A group with that name already exists.")

    conversation = db.conversation(conversation_id, user["id"])
    if conversation is None:
        raise HTTPException(status_code=404, detail="Group not found.")
    return conversation


@app.post("/api/groups/join")
def join_group(body: GroupBody, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Enter a group name.")
    group = db.group_by_name(name)
    if group is None:
        raise HTTPException(status_code=404, detail="No group found with that name.")

    conversation_id = int(group["id"])
    db.join_group(conversation_id, user["id"])
    conversation = db.conversation(conversation_id, user["id"])
    if conversation is None:
        raise HTTPException(status_code=404, detail="Group not found.")
    return conversation


@app.get("/api/conversations/{conversation_id}/messages")
def conversation_messages(
    conversation_id: int, user: dict[str, Any] = Depends(current_user)
) -> list[dict[str, Any]]:
    if not db.is_member(conversation_id, user["id"]):
        raise HTTPException(status_code=403, detail="You are not a member of this conversation.")
    return db.messages(conversation_id)


@app.post("/api/conversations/{conversation_id}/messages")
async def send_message(
    conversation_id: int,
    body: MessageBody,
    user: dict[str, Any] = Depends(current_user),
) -> dict[str, Any]:
    if not db.is_member(conversation_id, user["id"]):
        raise HTTPException(status_code=403, detail="You are not a member of this conversation.")
    content = body.content.strip()
    if not content:
        raise HTTPException(status_code=400, detail="Message cannot be empty.")

    message = db.create_message(conversation_id, user["id"], content)
    await manager.send_to_users(
        db.member_ids(conversation_id), {"type": "new_message", "message": message}
    )
    return message


def parse_int(value: Any) -> int | None:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return None
    return parsed


@app.websocket("/ws")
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

            message = db.create_message(conversation_id, user_id, content)
            await manager.send_to_users(
                db.member_ids(conversation_id),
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


if CLIENT_DIST.is_dir():
    assets_dir = CLIENT_DIST / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_client(full_path: str) -> FileResponse:
        if full_path.startswith("api") or full_path.startswith("ws"):
            raise HTTPException(status_code=404, detail="Not found")

        dist_root = CLIENT_DIST.resolve()
        if full_path:
            requested = (CLIENT_DIST / full_path).resolve()
            if requested.is_file() and dist_root in requested.parents:
                return FileResponse(requested)
        return FileResponse(CLIENT_DIST / "index.html")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
