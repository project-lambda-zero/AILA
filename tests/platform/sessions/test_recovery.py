"""Terminal worker reconciliation is exact-attempt fenced and event-producing."""
from __future__ import annotations

import json
from contextlib import asynccontextmanager
from datetime import timedelta
from typing import Any

import pytest
from sqlmodel.ext.asyncio.session import AsyncSession

from aila.platform.contracts import utc_now
from aila.platform.sessions import recovery as recovery_module
from aila.platform.sessions.events import read_session_events
from aila.platform.sessions.recovery import reconcile_orphan_session_turns
from aila.platform.sessions.service import (
    bind_turn_task,
    get_turn,
    request_cancellation,
    start_turn,
    submit_turn,
)
from aila.platform.tasks.models import TaskRecord, TaskStatus
from aila.storage.db_models import SessionRecord, SessionTurnRecord


@pytest.fixture(autouse=True)
def _isolated_recovery_scope(
    session_db: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    @asynccontextmanager
    async def scope():
        async with AsyncSession(session_db.bind, expire_on_commit=False) as db:
            yield db

    monkeypatch.setattr(recovery_module, "async_session_scope", scope)


async def _submission(db: AsyncSession):
    db.add(SessionRecord(id="session-1", user_id="alice", team_id="team-a", title="Recovery"))
    await db.commit()
    return await submit_turn(
        db,
        session_id="session-1",
        user_id="alice",
        team_id="team-a",
        role="operator",
        auth_type="user",
        content="hello",
        idempotency_key="request-1",
    )


def _task(turn_id: str, status: TaskStatus, kwargs: dict[str, Any]) -> TaskRecord:
    record = TaskRecord(
        id=f"task-{turn_id}",
        track="sessions",
        fn_path="aila.platform.tasks.chat.run_chat_turn",
        fn_module="aila.platform.tasks.chat",
        status=status,
        user_id="alice",
        group_id="operator",
        kwargs_json=json.dumps(kwargs),
    )
    record.team_id = "team-a"
    return record


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("turn_state", "task_status", "expected", "event_type"),
    [
        ("queued", TaskStatus.FAILED, "failed", "turn.failed"),
        ("running", TaskStatus.DEAD_LETTER, "failed", "turn.failed"),
        ("running", TaskStatus.CANCELLED, "failed", "turn.failed"),
        ("cancelling", TaskStatus.CANCELLED, "cancelled", "turn.cancelled"),
    ],
)
async def test_terminal_task_settles_exact_orphaned_turn(
    session_db: AsyncSession,
    turn_state: str,
    task_status: TaskStatus,
    expected: str,
    event_type: str,
) -> None:
    submission = await _submission(session_db)
    task_id = f"task-{submission.turn.id}"
    if turn_state == "queued":
        await bind_turn_task(
            session_db,
            turn_id=submission.turn.id,
            user_id="alice",
            team_id="team-a",
            task_id=task_id,
        )
    else:
        await start_turn(
            session_db,
            turn_id=submission.turn.id,
            user_id="alice",
            team_id="team-a",
            attempt=1,
            task_id=task_id,
        )
    if turn_state == "cancelling":
        await request_cancellation(
            session_db,
            turn_id=submission.turn.id,
            user_id="alice",
            team_id="team-a",
            expected_attempt=1,
        )
    session_db.add(_task(submission.turn.id, task_status, submission.task_kwargs))
    await session_db.commit()

    assert await reconcile_orphan_session_turns() == 1
    settled = await get_turn(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
    )
    assert settled.status == expected
    assert settled.completed_at is not None
    events = await read_session_events(
        session_db,
        session_id="session-1",
        user_id="alice",
        team_id="team-a",
    )
    assert events[-1].event_type == event_type
    assert events[-1].payload["attempt"] == 1
    # Terminal reconciliation is idempotent on subsequent cron ticks.
    assert await reconcile_orphan_session_turns() == 0


@pytest.mark.asyncio
async def test_stale_terminal_task_cannot_settle_newer_attempt(session_db: AsyncSession) -> None:
    submission = await _submission(session_db)
    session_db.add(_task(submission.turn.id, TaskStatus.DEAD_LETTER, submission.task_kwargs))
    await session_db.commit()
    turn = await session_db.get(SessionTurnRecord, submission.turn.id)
    assert turn is not None
    turn.task_id = "replacement-task"
    turn.attempt = 2
    turn.status = "running"
    session_db.add(turn)
    await session_db.commit()

    assert await reconcile_orphan_session_turns() == 0
    current = await get_turn(
        session_db,
        turn_id=turn.id,
        user_id="alice",
        team_id="team-a",
    )
    assert current.status == "running"
    assert current.task_id == "replacement-task"
    assert current.attempt == 2


@pytest.mark.asyncio
async def test_active_orphan_is_not_starved_by_settled_history(
    session_db: AsyncSession,
) -> None:
    submission = await _submission(session_db)
    task_id = f"task-{submission.turn.id}"
    await bind_turn_task(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
        task_id=task_id,
    )
    now = utc_now()
    for index in range(501):
        turn_id = f"historical-turn-{index}"
        kwargs = {
            "turn_id": turn_id,
            "session_id": "session-1",
            "user_id": "alice",
            "team_id": "team-a",
            "attempt": 1,
            "request_hash": f"historical-hash-{index}",
        }
        task = _task(turn_id, TaskStatus.DONE, kwargs)
        task.updated_at = now - timedelta(days=1) + timedelta(microseconds=index)
        session_db.add(task)
        session_db.add(SessionTurnRecord(
            id=turn_id,
            session_id="session-1",
            user_id="alice",
            team_id="team-a",
            role="operator",
            auth_type="user",
            user_message_id=f"historical-message-{index}",
            idempotency_key=f"historical-request-{index}",
            request_hash=kwargs["request_hash"],
            status="completed",
            task_id=task.id,
            completed_at=now - timedelta(days=1),
        ))
    session_db.add(_task(submission.turn.id, TaskStatus.DEAD_LETTER, submission.task_kwargs))
    await session_db.commit()

    assert await reconcile_orphan_session_turns() == 1
    settled = await get_turn(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
    )
    assert settled.status == "failed"
    assert settled.completed_at is not None
