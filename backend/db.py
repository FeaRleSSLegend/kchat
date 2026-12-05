"""SQLite connection, schema creation, and query helpers."""
from __future__ import annotations

import secrets
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from threading import RLock
from typing import Any

from config import DB_PATH


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def call_log_time() -> str:
    """Millisecond precision so two call rooms back to back never touch."""
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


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


def call_log_payload(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "conversationId": row["conversation_id"],
        "callerId": row["caller_id"],
        "calleeId": row["callee_id"],
        "callType": row["call_type"],
        "status": row["status"],
        "startedAt": row["started_at"],
        "endedAt": row["ended_at"],
        "duration": row["duration_seconds"],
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
        self._apply_migrations()

    def _apply_migrations(self) -> None:
        """Run every migration script once, in filename order.

        The scripts are idempotent (CREATE TABLE IF NOT EXISTS), so applying
        them on every startup is safe.
        """
        scripts = sorted((Path(__file__).resolve().parent / "migrations").glob("*.sql"))
        with self._lock, self._conn:
            for script in scripts:
                self._conn.executescript(script.read_text(encoding="utf-8"))

    def create_user(self, username: str, password_hash: str) -> dict[str, Any]:
        with self._lock, self._conn:
            cursor = self._conn.execute(
                "INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)",
                (username, password_hash, utc_now()),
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

    def conversation_type(self, conversation_id: int) -> str | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT type FROM conversations WHERE id = ?", (conversation_id,)
            ).fetchone()
        return str(row["type"]) if row is not None else None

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
            "lastMessage": self.with_extras(message_payload(last_row)) if last_row else None,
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

    def with_extras(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Add the reply preview and attachment (or None) to a message payload."""
        with self._lock:
            reply = self._conn.execute(
                """
                SELECT m.id, u.username, m.content, a.kind, a.name
                FROM message_replies r
                JOIN messages m ON m.id = r.reply_to_id
                JOIN users u ON u.id = m.sender_id
                LEFT JOIN message_attachments a ON a.message_id = m.id
                WHERE r.message_id = ?
                """,
                (payload["id"],),
            ).fetchone()
            attachment = self._conn.execute(
                "SELECT * FROM message_attachments WHERE message_id = ?", (payload["id"],)
            ).fetchone()
        payload["replyTo"] = None if reply is None else {
            "id": reply["id"],
            "senderUsername": reply["username"],
            "content": reply["content"][:200],
            "attachmentKind": reply["kind"],
            "attachmentName": reply["name"],
        }
        payload["attachment"] = None if attachment is None else {
            "url": f"/api/files/{attachment['file_key']}",
            "name": attachment["name"],
            "mime": attachment["mime"],
            "size": attachment["size"],
            "kind": attachment["kind"],
            "duration": attachment["duration_seconds"],
        }
        return payload

    def message_in_conversation(self, message_id: int, conversation_id: int) -> bool:
        with self._lock:
            row = self._conn.execute(
                "SELECT 1 FROM messages WHERE id = ? AND conversation_id = ?",
                (message_id, conversation_id),
            ).fetchone()
        return row is not None

    def attachment_by_key(self, key: str) -> sqlite3.Row | None:
        with self._lock:
            return self._conn.execute(
                "SELECT * FROM message_attachments WHERE file_key = ?", (key,)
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
        return [self.with_extras(message_payload(row)) for row in rows]

    def create_message(
        self,
        conversation_id: int,
        sender_id: int,
        content: str,
        reply_to_id: int | None = None,
        attachment: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        with self._lock, self._conn:
            cursor = self._conn.execute(
                """
                INSERT INTO messages (conversation_id, sender_id, content, created_at)
                VALUES (?, ?, ?, ?)
                """,
                (conversation_id, sender_id, content, utc_now()),
            )
            message_id = int(cursor.lastrowid)
            if reply_to_id is not None:
                self._conn.execute(
                    "INSERT INTO message_replies (message_id, reply_to_id) VALUES (?, ?)",
                    (message_id, reply_to_id),
                )
            if attachment is not None:
                self._conn.execute(
                    """
                    INSERT INTO message_attachments
                        (message_id, file_key, name, mime, size, kind, duration_seconds)
                    VALUES (:message_id, :file_key, :name, :mime, :size, :kind, :duration_seconds)
                    """,
                    {"message_id": message_id, **attachment},
                )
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
        return self.with_extras(message_payload(row))

    def insert_call_log(
        self,
        conversation_id: int,
        caller_id: int,
        callee_id: int | None,
        call_type: str,
        status: str,
        started_at: str,
        ended_at: str | None = None,
    ) -> dict[str, Any]:
        ended = ended_at or call_log_time()
        duration = max(
            0,
            int(
                (
                    datetime.fromisoformat(ended) - datetime.fromisoformat(started_at)
                ).total_seconds()
            ),
        )
        with self._lock, self._conn:
            cursor = self._conn.execute(
                """
                INSERT INTO call_logs
                    (conversation_id, caller_id, callee_id, call_type, status,
                     started_at, ended_at, duration_seconds)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    conversation_id,
                    caller_id,
                    callee_id,
                    call_type,
                    status,
                    started_at,
                    ended,
                    duration,
                ),
            )
            row = self._conn.execute(
                "SELECT * FROM call_logs WHERE id = ?", (int(cursor.lastrowid),)
            ).fetchone()
        return call_log_payload(row)

    def call_logs(self, conversation_id: int) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT * FROM call_logs
                WHERE conversation_id = ?
                ORDER BY id ASC
                """,
                (conversation_id,),
            ).fetchall()
        return [call_log_payload(row) for row in rows]


db = Database(DB_PATH)
