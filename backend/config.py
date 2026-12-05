"""Paths and constants shared across the backend."""
from __future__ import annotations

import re
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
CLIENT_DIST = BASE_DIR.parent / "client" / "dist"
DB_PATH = BASE_DIR / "chat.db"
UPLOAD_DIR = BASE_DIR / "uploads"
MAX_UPLOAD_BYTES = 25 * 1024 * 1024

USERNAME_RE = re.compile(r"^[A-Za-z0-9_]{3,20}$")
