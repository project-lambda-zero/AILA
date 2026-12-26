"""Focused deterministic queue and strict worker-admission fault tests."""
from __future__ import annotations

import uuid
from typing import Any

import pytest
from sqlmodel import select

from aila.platform.exceptions import WorkerUnreachableError
from aila.platform.tasks.context import TaskContext
from aila.platform.tasks.models import TaskRecord, TaskStatus
from aila.platform.tasks.queue import AmbiguousTaskSubmissionError, TaskQueue
from aila.platform.tasks.template import platform_task
from aila.storage.database import async_session_scope


def _platform_fn() -> Any:
    def fn(**_kwargs: Any) -> None:
        return None

    fn.__qualname__ = "deterministic_test_fn"
    fn.__module__ = "aila.platform.tasks.queue"
    return fn


@pytest.mark.usefixtures("test_db")
async def test_lost_response_after_acceptance_preserves_exact_task_and_never_replays(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    task_id = str(uuid.uuid4())
    accepted: list[str] = []

    async def lost_zadd_response(**kwargs: Any) -> str:
        accepted.append(kwargs["task_id"])
        raise OSError("response lost after Redis ZADD")

    monkeypatch.setenv("AILA_PLATFORM_REDIS_URL", "redis://127.0.0.1:6379/0")
    queue = TaskQueue(config_registry=None, module_id="__platform__")
    monkeypatch.setattr(queue, "_drain_requested", lambda _url: _false())
    monkeypatch.setattr(queue, "_arq_enqueue_async_detailed", lost_zadd_response)
    kwargs: dict[str, object] = {"assessment_id": "assessment-1", "occurrence_at": "2026-12-23T12:00:00Z"}

    with pytest.raises(AmbiguousTaskSubmissionError) as caught:
        await queue.submit(
            track="pentest",
            fn=_platform_fn(),
            kwargs=kwargs,
            user_id="system",
            task_id=task_id,
            preserve_on_ambiguous=True,
        )
    assert caught.value.task_id == task_id
    async with async_session_scope() as session:
        persisted = await session.get(TaskRecord, task_id)
        assert persisted is not None
        assert persisted.status == TaskStatus.QUEUED

    # Recovery sees the exact persisted submission and returns it without another send.
    handle = await queue.submit(
        track="pentest",
        fn=_platform_fn(),
        kwargs=kwargs,
        user_id="system",
        task_id=task_id,
        preserve_on_ambiguous=True,
    )
    assert handle.task_id == task_id
    assert accepted == [task_id]


@pytest.mark.usefixtures("test_db")
async def test_definitive_pre_enqueue_refusal_leaves_no_task(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("AILA_PLATFORM_REDIS_URL", raising=False)
    queue = TaskQueue(config_registry=None, module_id="__platform__")
    task_id = str(uuid.uuid4())
    with pytest.raises(WorkerUnreachableError) as caught:
        await queue.submit(
            track="pentest",
            fn=_platform_fn(),
            kwargs={"occurrence_at": "2026-12-23T12:00:00Z"},
            user_id="system",
            task_id=task_id,
            preserve_on_ambiguous=True,
        )
    assert not isinstance(caught.value, AmbiguousTaskSubmissionError)
    async with async_session_scope() as session:
        assert await session.get(TaskRecord, task_id) is None


@pytest.mark.usefixtures("test_db")
async def test_require_task_record_fails_closed_before_handler() -> None:
    invoked = False

    @platform_task(
        track="default",
        module_id="__platform__",
        require_task_record=True,
        max_tries=1,
    )
    async def strict_task(ctx: TaskContext) -> dict[str, Any]:
        nonlocal invoked
        invoked = True
        return {"task_id": ctx.task_id}

    with pytest.raises(PermissionError, match="no persisted TaskRecord"):
        await strict_task(  # type: ignore[call-arg]
            {"job_id": str(uuid.uuid4()), "job_try": 1}
        )
    assert invoked is False


@pytest.mark.usefixtures("test_db")
async def test_require_task_record_refuses_terminal_tombstoned_row() -> None:
    task_id = str(uuid.uuid4())
    invoked = False
    async with async_session_scope() as session:
        session.add(
            TaskRecord(
                id=task_id,
                track="default",
                fn_path="strict-terminal",
                fn_module="__platform__",
                status=TaskStatus.CANCELLED,
                user_id="system",
                group_id="system",
                kwargs_json="{}",
            )
        )
        await session.commit()

    @platform_task(
        track="default",
        module_id="__platform__",
        require_task_record=True,
        max_tries=1,
    )
    async def strict_terminal_task(ctx: TaskContext) -> dict[str, Any]:
        nonlocal invoked
        invoked = True
        return {"task_id": ctx.task_id}

    with pytest.raises(PermissionError, match="terminal, paused, or tombstoned"):
        await strict_terminal_task(  # type: ignore[call-arg]
            {"job_id": task_id, "job_try": 1}
        )
    assert invoked is False


@pytest.mark.usefixtures("test_db")
async def test_deterministic_id_rejects_different_occurrence(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    queue = TaskQueue(config_registry=None, module_id="__platform__")
    monkeypatch.setenv("AILA_PLATFORM_REDIS_URL", "redis://127.0.0.1:6379/0")
    monkeypatch.setattr(queue, "_drain_requested", lambda _url: _false())
    monkeypatch_id = str(uuid.uuid4())
    async with async_session_scope() as session:
        record = TaskRecord(
            id=monkeypatch_id,
            track="pentest",
            fn_path="aila.platform.tasks.queue.deterministic_test_fn",
            fn_module="__platform__",
            status=TaskStatus.DONE,
            user_id="system",
            group_id="system",
            kwargs_json="{}",
            input_hash="different",
        )
        record.team_id = None  # type: ignore[attr-defined]
        session.add(record)
        await session.commit()
    with pytest.raises(ValueError, match="already in use"):
        await queue.submit(
            track="pentest",
            fn=_platform_fn(),
            kwargs={"occurrence_at": "2026-12-23T12:01:00Z"},
            user_id="system",
            task_id=monkeypatch_id,
            preserve_on_ambiguous=True,
        )
    async with async_session_scope() as session:
        assert len((await session.exec(select(TaskRecord))).all()) == 1


async def _false() -> bool:
    return False
