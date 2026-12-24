"""Attempt-fenced reconciliation for durable conversation worker loss."""
from __future__ import annotations

import json
import logging
from typing import Any

from sqlmodel import col, select

from aila.platform.sessions.service import (
    InvalidTurnStateError,
    cancel_turn,
    fail_turn,
)
from aila.platform.tasks.models import TaskRecord, TaskStatus
from aila.platform.tasks.sweeps import SweepPriority, register_periodic_sweep
from aila.storage.database import async_session_scope
from aila.storage.db_models import SessionTurnRecord

__all__ = ["reconcile_orphan_session_turns"]

_log = logging.getLogger(__name__)
_CHAT_TASK_NAME = "aila.platform.tasks.chat.run_chat_turn"
_RECONCILE_BATCH = 500
_ACTIVE_STATES = {"queued", "running", "cancelling"}
_TERMINAL_TASK_STATES = {
    TaskStatus.DONE,
    TaskStatus.FAILED,
    TaskStatus.CANCELLED,
    TaskStatus.DEAD_LETTER,
}


def _chat_identity(record: TaskRecord) -> dict[str, Any] | None:
    if record.track != "sessions" or record.fn_path != _CHAT_TASK_NAME:
        return None
    try:
        value = json.loads(record.kwargs_json)
    except (TypeError, ValueError) as exc:
        _log.warning(
            "Skipping terminal chat task with invalid JSON identity: %s (%s)",
            record.id,
            type(exc).__name__,
        )
        return None
    if not isinstance(value, dict):
        return None
    required_strings = ("turn_id", "session_id", "user_id", "request_hash")
    if any(not isinstance(value.get(key), str) or not value[key] for key in required_strings):
        return None
    attempt = value.get("attempt")
    if isinstance(attempt, bool) or not isinstance(attempt, int) or attempt < 1:
        return None
    if "team_id" in value and value["team_id"] is not None and not isinstance(value["team_id"], str):
        return None
    return value


async def reconcile_orphan_session_turns() -> int:
    """Settle active turns only after their exact task attempt is terminal.

    The task payload is the immutable execution identity. A stale task can never
    fail or cancel a newer attempt, even if it names the same conversation turn.
    """
    async with async_session_scope() as db:
        tasks = (
            await db.exec(
                select(TaskRecord)
                .join(
                    SessionTurnRecord,
                    col(SessionTurnRecord.task_id) == col(TaskRecord.id),
                )
                .where(
                    TaskRecord.track == "sessions",
                    col(TaskRecord.status).in_(_TERMINAL_TASK_STATES),
                    col(SessionTurnRecord.status).in_(_ACTIVE_STATES),
                )
                .order_by(col(TaskRecord.updated_at))
                .limit(_RECONCILE_BATCH)
            )
        ).all()

    reconciled = 0
    for task in tasks:
        identity = _chat_identity(task)
        if identity is None:
            continue
        try:
            async with async_session_scope() as db:
                current_task = (
                    await db.exec(
                        select(TaskRecord)
                        .where(TaskRecord.id == task.id)
                        .with_for_update()
                    )
                ).one_or_none()
                if (
                    current_task is None
                    or current_task.status not in _TERMINAL_TASK_STATES
                    or current_task.kwargs_json != task.kwargs_json
                ):
                    continue
                turn = (
                    await db.exec(
                        select(SessionTurnRecord)
                        .where(SessionTurnRecord.id == identity["turn_id"])
                        .with_for_update()
                    )
                ).one_or_none()
                if (
                    turn is None
                    or turn.status not in _ACTIVE_STATES
                    or turn.task_id != task.id
                    or turn.attempt != identity["attempt"]
                    or turn.session_id != identity["session_id"]
                    or turn.user_id != identity["user_id"]
                    or turn.team_id != identity.get("team_id")
                    or turn.request_hash != identity["request_hash"]
                ):
                    continue
                if turn.status == "cancelling":
                    await cancel_turn(
                        db,
                        turn_id=turn.id,
                        user_id=turn.user_id,
                        team_id=turn.team_id,
                        expected_attempt=turn.attempt,
                    )
                else:
                    await fail_turn(
                        db,
                        turn_id=turn.id,
                        user_id=turn.user_id,
                        team_id=turn.team_id,
                        expected_attempt=turn.attempt,
                        error=(
                            "The exact session worker attempt ended without a durable "
                            f"turn result (task status: {current_task.status})."
                        ),
                    )
                reconciled += 1
        except InvalidTurnStateError:
            # A live worker completion/cancellation won the row lock race.
            continue
    return reconciled


register_periodic_sweep(
    "sessions.orphan_turns",
    reconcile_orphan_session_turns,
    order=SweepPriority.RECONCILE,
)
