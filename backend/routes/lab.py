"""REST routes: the Lab page (Kazu only).

Runs experiments/udp_tcp_test.py on the server and keeps the last 10 runs in
memory. Nothing here touches the database, the chat code, or the WebSocket
protocol: a run is a short-lived subprocess plus two optional `tc` commands.
"""
from __future__ import annotations

import json
import logging
import shutil
import subprocess
import sys
import threading
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from auth import get_current_user
from config import BASE_DIR
from db import utc_now

logger = logging.getLogger("uvicorn")

LAB_USERNAME = "Kazu"
PROJECT_DIR = BASE_DIR.parent
SCRIPT_PATH = PROJECT_DIR / "experiments" / "udp_tcp_test.py"
MAX_RESULTS = 10
RUN_TIMEOUT_SECONDS = 60
TC_TIMEOUT_SECONDS = 15

# Fixed command lists: no shell, no request data, nothing interpolated.
TC_PATH = shutil.which("tc") or "/usr/sbin/tc"
TC_ADD = ["sudo", TC_PATH, "qdisc", "add", "dev", "lo", "root", "netem", "loss", "10%"]
TC_DELETE = ["sudo", TC_PATH, "qdisc", "del", "dev", "lo", "root"]

router = APIRouter()

# At most one run at a time; the second caller gets a 409.
_run_lock = threading.Lock()
_results: list[dict[str, Any]] = []
_results_lock = threading.Lock()


class LabRunBody(BaseModel):
    mode: str = Field(pattern="^(baseline|loss)$")


def require_lab_user(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    """Server-side gate: the Lab belongs to the user named Kazu, nobody else."""
    if user["username"] != LAB_USERNAME:
        raise HTTPException(status_code=403, detail="The Lab is only available to Kazu.")
    return user


def _run_tc(command: list[str]) -> bool:
    """Run one of the two fixed tc commands. Returns True when it succeeded."""
    try:
        completed = subprocess.run(
            command, capture_output=True, text=True, timeout=TC_TIMEOUT_SECONDS
        )
    except FileNotFoundError:
        logger.error("Lab: could not run %s (command not found)", command[0])
        return False
    except subprocess.TimeoutExpired:
        logger.error("Lab: timed out running tc")
        return False
    except OSError as exc:
        logger.error("Lab: could not run tc: %s", exc)
        return False

    if completed.returncode != 0:
        logger.error(
            "Lab: tc exited with %s: %s",
            completed.returncode,
            (completed.stderr or completed.stdout).strip(),
        )
        return False
    return True


def _run_script() -> dict[str, Any]:
    """Run the comparison script and parse its single JSON object."""
    command = [sys.executable, str(SCRIPT_PATH), "--json"]
    try:
        completed = subprocess.run(
            command,
            cwd=str(PROJECT_DIR),
            capture_output=True,
            text=True,
            timeout=RUN_TIMEOUT_SECONDS,
        )
    except subprocess.TimeoutExpired:
        logger.error("Lab: %s timed out after %s s", SCRIPT_PATH.name, RUN_TIMEOUT_SECONDS)
        raise HTTPException(
            status_code=504, detail="The test timed out after 60 seconds."
        )
    except OSError as exc:
        logger.error("Lab: could not start %s: %s", SCRIPT_PATH.name, exc)
        raise HTTPException(status_code=500, detail="Could not start the test script.")

    if completed.returncode != 0:
        logger.error(
            "Lab: %s failed with exit code %s: %s",
            SCRIPT_PATH.name,
            completed.returncode,
            (completed.stderr or completed.stdout).strip(),
        )
        raise HTTPException(status_code=500, detail="The test script failed on the server.")

    try:
        payload = json.loads(completed.stdout)
    except json.JSONDecodeError:
        logger.error("Lab: unreadable output from %s", SCRIPT_PATH.name)
        raise HTTPException(
            status_code=500, detail="The test script returned unreadable output."
        )
    if not isinstance(payload, dict) or "tcp" not in payload or "udp" not in payload:
        logger.error("Lab: unexpected output from %s", SCRIPT_PATH.name)
        raise HTTPException(
            status_code=500, detail="The test script returned unexpected output."
        )
    return payload


def _execute(mode: str) -> dict[str, Any]:
    """One run: optionally turn on packet loss, run the script, undo the loss."""
    if mode == "loss":
        if not _run_tc(TC_ADD):
            # Do not run the test, and leave no qdisc behind.
            _run_tc(TC_DELETE)
            raise HTTPException(
                status_code=500,
                detail=(
                    "Could not enable packet loss on the server. Check the sudoers "
                    "line for tc in the README."
                ),
            )
        try:
            payload = _run_script()
        finally:
            _run_tc(TC_DELETE)
    else:
        payload = _run_script()
    return payload


_run_counter = 0


def _store(mode: str, payload: dict[str, Any]) -> dict[str, Any]:
    """Remember a run in memory: newest first, capped at the last 10."""
    global _run_counter
    with _results_lock:
        _run_counter += 1
        record = {
            "id": _run_counter,
            "mode": mode,
            "finishedAt": utc_now(),
            "result": payload,
        }
        _results.insert(0, record)
        del _results[MAX_RESULTS:]
        return record


@router.post("/api/lab/run")
def run(body: LabRunBody, user: dict[str, Any] = Depends(require_lab_user)) -> dict[str, Any]:
    if not SCRIPT_PATH.is_file():
        logger.error("Lab: %s is missing", SCRIPT_PATH)
        raise HTTPException(status_code=500, detail="The test script is missing on the server.")

    if not _run_lock.acquire(blocking=False):
        raise HTTPException(status_code=409, detail="A run is already in progress.")

    logger.info("Lab: starting %s run for %s", body.mode, user["username"])
    try:
        payload = _execute(body.mode)
        record = _store(body.mode, payload)
    except HTTPException as exc:
        logger.error("Lab: %s run failed: %s", body.mode, exc.detail)
        raise
    except Exception as exc:  # noqa: BLE001 - log and report anything unexpected
        logger.error("Lab: %s run errored: %s", body.mode, exc)
        raise HTTPException(status_code=500, detail="The run failed on the server.")
    finally:
        _run_lock.release()

    logger.info(
        "Lab: %s run finished (%s sent, %s sent)",
        body.mode,
        payload.get("tcp", {}).get("sent"),
        payload.get("udp", {}).get("sent"),
    )
    return record


@router.get("/api/lab/results")
def results(user: dict[str, Any] = Depends(require_lab_user)) -> list[dict[str, Any]]:
    with _results_lock:
        return list(_results)


@router.get("/api/lab/status")
def status(user: dict[str, Any] = Depends(require_lab_user)) -> dict[str, Any]:
    return {"running": _run_lock.locked()}
