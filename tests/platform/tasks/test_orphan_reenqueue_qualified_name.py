"""Worker orphan recovery uses the tracked same-job queue primitive."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from inspect import signature
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from sqlmodel import Session, select

import aila.platform.tasks.worker as worker_mod
from aila.platform.tasks.constants import HEARTBEAT_INTERVAL_S
from aila.platform.tasks.models import TaskRecord, TaskStatus

from .conftest import sqlite_db_env


def _fake_redis_client(*, lock_present: bool = False) -> MagicMock:
    client = MagicMock()
    client.exists = AsyncMock(return_value=int(lock_present))
    client.delete = AsyncMock(return_value=1)
    client.aclose = AsyncMock()
    return client


def _insert_running(
    session: Session, *, fn_path: str, stale: bool = True,
) -> str:
    task_id = str(uuid4())
    stamp = datetime.now(UTC) - (
        timedelta(minutes=10) if stale else timedelta(seconds=1)
    )
    session.add(TaskRecord(
        id=task_id,
        track="vulnerability",
        fn_path=fn_path,
        fn_module="vulnerability",
        status=TaskStatus.RUNNING,
        user_id="u",
        group_id="operator",
        kwargs_json='{"target_id": "abc123"}',
        created_at=stamp,
        updated_at=stamp,
        started_at=stamp,
        heartbeat_at=stamp,
    ))
    session.commit()
    return task_id


def test_boot_grace_covers_three_heartbeats() -> None:
    grace = signature(worker_mod._sweep_orphan_running_tasks).parameters[
        "grace_seconds"
    ].default
    assert grace >= HEARTBEAT_INTERVAL_S * 3


@pytest.mark.asyncio
async def test_reverse_sweep_resumes_same_tracked_job(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AILA_PLATFORM_REDIS_URL", "redis://127.0.0.1:6379/15")
    fn_path = "aila.modules.vulnerability.workflow.run_investigation_turn"
    redis = _fake_redis_client()
    resume = AsyncMock(return_value=True)
    raw_pool = AsyncMock()

    with sqlite_db_env(tmp_path, "orphan_reenq") as (engine, _):
        with Session(engine) as session:
            task_id = _insert_running(session, fn_path=fn_path)

        with patch(
            "aila.platform.tasks.worker._workflow_cursor_state",
            new=AsyncMock(return_value="investigation_loop"),
        ), patch(
            "aila.platform.tasks.worker.aioredis.Redis.from_url",
            return_value=redis,
        ), patch(
            "aila.platform.tasks.state_reconciler.requeue_same_job_id",
            new=resume,
        ), patch(
            "arq.create_pool", new=raw_pool,
        ), patch(
            "aila.platform.services.resilience.get_default_resilience_layer",
        ) as resilience:
            resilience.return_value.emit_recovery_event = AsyncMock()
            await worker_mod._sweep_orphan_running_tasks()

        with Session(engine) as session:
            rows = list(session.exec(select(TaskRecord)).all())

    resume.assert_awaited_once_with(task_id, track="vulnerability")
    raw_pool.assert_not_awaited()
    redis.delete.assert_not_awaited()
    assert [row.id for row in rows] == [task_id]


@pytest.mark.asyncio
async def test_reverse_sweep_resume_refusal_leaves_retryable_row(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AILA_PLATFORM_REDIS_URL", "redis://127.0.0.1:6379/15")
    resume = AsyncMock(return_value=False)
    with sqlite_db_env(tmp_path, "orphan_reenq_refused") as (engine, _):
        with Session(engine) as session:
            task_id = _insert_running(
                session, fn_path="aila.modules.vulnerability.workflow.run",
            )
        with patch(
            "aila.platform.tasks.worker._workflow_cursor_state",
            new=AsyncMock(return_value="investigation_loop"),
        ), patch(
            "aila.platform.tasks.worker.aioredis.Redis.from_url",
            return_value=_fake_redis_client(),
        ), patch("aila.platform.tasks.state_reconciler.requeue_same_job_id", new=resume):
            await worker_mod._sweep_orphan_running_tasks()
        with Session(engine) as session:
            row = session.get(TaskRecord, task_id)
            assert row is not None
            assert row.status == TaskStatus.RUNNING.value
            assert row.completed_at is None
            assert len(list(session.exec(select(TaskRecord)).all())) == 1


@pytest.mark.asyncio
async def test_reverse_sweep_boot_grace_and_present_lock_are_safe(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AILA_PLATFORM_REDIS_URL", "redis://127.0.0.1:6379/15")
    resume = AsyncMock(return_value=True)
    redis = _fake_redis_client(lock_present=True)
    with sqlite_db_env(tmp_path, "orphan_present_lock") as (engine, _):
        with Session(engine) as session:
            task_id = _insert_running(
                session, fn_path="aila.modules.vulnerability.workflow.run",
            )
        with patch(
            "aila.platform.tasks.worker._workflow_cursor_state",
            new=AsyncMock(return_value="investigation_loop"),
        ) as cursor, patch(
            "aila.platform.tasks.worker.aioredis.Redis.from_url",
            return_value=redis,
        ), patch("aila.platform.tasks.state_reconciler.requeue_same_job_id", new=resume):
            await worker_mod._sweep_orphan_running_tasks()
        with Session(engine) as session:
            row = session.get(TaskRecord, task_id)
            assert row is not None
            assert row.status == TaskStatus.RUNNING.value

    cursor.assert_not_awaited()
    resume.assert_not_awaited()
    redis.delete.assert_not_awaited()
