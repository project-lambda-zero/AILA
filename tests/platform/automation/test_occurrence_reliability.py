"""Race, coalescing, revision-fence, and orphan-recovery automation tests."""
from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from arq.worker import Retry
from fastapi import HTTPException
from sqlmodel import select

import aila.platform.automation.dispatch as dispatch_module
from aila.api.auth import AuthContext
from aila.api.routers.automation import create_schedule
from aila.api.schemas.automation import AutomationScheduleCreate
from aila.platform.automation.dispatch import (
    _disable_fenced_schedule,
    run_automation_action,
)
from aila.platform.automation.lock import LockBackendUnavailableError
from aila.platform.automation.models import AutomationRunRecord, AutomationScheduleRecord
from aila.platform.automation.registration import build_automation_registry
from aila.platform.automation.registry import AutomationAction, AutomationRegistry
from aila.platform.automation.runner import AutomationRunner
from aila.platform.tasks.models import TaskHandle, TaskRecord
from aila.platform.tasks.queue import (
    AmbiguousTaskSubmissionError,
    _compute_task_input_hash,
    qualified_task_name,
)
from aila.storage.database import async_session_scope


class _Queue:
    def __init__(self, *, ambiguous: bool = False) -> None:
        self.calls: list[dict[str, Any]] = []
        self.ambiguous = ambiguous

    async def submit(self, **kwargs: Any) -> TaskHandle:
        self.calls.append(kwargs)
        task_id = kwargs["task_id"]
        if self.ambiguous:
            raise AmbiguousTaskSubmissionError(task_id)
        return TaskHandle(task_id=task_id)


async def _validator(**_kwargs: Any) -> None:
    return None


def _module_registry() -> AutomationRegistry:
    registry = AutomationRegistry()
    registry.register(
        AutomationAction(
            action_id="tests.assess",
            handler_fn=lambda **_kwargs: None,
            description="test module target",
            module_id="tests",
            target_kind="pentest_target",
            validate_schedule=_validator,
        )
    )
    return registry


def _request(registry: AutomationRegistry) -> Any:
    return SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(automation_registry=registry))
    )


def _auth(auth_type: str = "user") -> AuthContext:
    return AuthContext(
        user_id="owner" if auth_type == "user" else "key",
        role="operator",
        auth_type=auth_type,
        team_id="team-a",
    )


@pytest.mark.usefixtures("test_db")
async def test_module_schedule_creation_is_paused_and_never_dispatches() -> None:
    response = await getattr(create_schedule, "__wrapped__", create_schedule)(
        _request(_module_registry()),
        AutomationScheduleCreate(
            action_id="tests.assess",
            target_name="target-1",
            cron_expression="* * * * *",
            action_kwargs={"campaign": {"checks": ["one"]}},
            enabled=True,
        ),
        _auth(),
    )
    assert response.data.enabled is False
    assert response.data.disable_reason == "enable_required"
    assert response.data.owner_user_id == "owner"
    assert response.data.execution_user_id == "owner"
    assert response.data.last_run_at is None
    async with async_session_scope() as session:
        runs = (await session.exec(select(AutomationRunRecord))).all()
        assert runs == []
        stored = await session.get(AutomationScheduleRecord, response.data.id)
        assert stored is not None and stored.cron_cursor_at is not None
        assert AutomationRunner._is_due(stored, stored.cron_cursor_at) is False


@pytest.mark.usefixtures("test_db")
async def test_security_schedule_rejects_api_key_before_validation() -> None:
    registry = _module_registry()
    action = registry.require_action("tests.assess")
    registry = AutomationRegistry()
    registry.register(
        AutomationAction(
            action_id=action.action_id,
            handler_fn=action.handler_fn,
            description=action.description,
            module_id=action.module_id,
            target_kind=action.target_kind,
            validate_schedule=action.validate_schedule,
            requires_icuhub_grant=True,
        )
    )
    with pytest.raises(HTTPException) as caught:
        await getattr(create_schedule, "__wrapped__", create_schedule)(
            _request(registry),
            AutomationScheduleCreate(
                action_id="tests.assess",
                target_name="target-1",
                cron_expression="* * * * *",
                enabled=False,
            ),
            _auth("api_key"),
        )
    assert caught.value.status_code == 403


async def _schedule(last_run_at: datetime | None = None) -> str:
    schedule_id = str(uuid.uuid4())
    async with async_session_scope() as session:
        record = AutomationScheduleRecord(
            id=schedule_id,
            action_id="platform.health_check",
            target_name="platform",
            cron_expression="* * * * *",
            cron_timezone="UTC",
            action_kwargs_json="{}",
            enabled=True,
            created_by="system",
            last_run_at=last_run_at,
        )
        session.add(record)
        await session.commit()
    return schedule_id


@pytest.mark.usefixtures("test_db")
async def test_latest_only_coalescing_audits_missed_without_catchup_storm(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "aila.platform.automation.runner.acquire_occurrence_lock",
        lambda *_args: _lock_unavailable(),
    )
    schedule_id = await _schedule(datetime.now(UTC) - timedelta(minutes=4))
    queue = _Queue()
    registry = AutomationRegistry()
    registry.register_action(
        action_id="platform.health_check",
        handler_fn=lambda **_kwargs: None,
        description="test",
        module_id="platform",
    )
    assert await AutomationRunner(registry, queue).tick() == 1  # type: ignore[arg-type]
    assert len(queue.calls) == 1
    occurrence = queue.calls[0]["kwargs"]["occurrence_at"]
    assert queue.calls[0]["kwargs"]["schedule_id"] == schedule_id
    assert queue.calls[0]["kwargs"]["schedule_revision"] == 1
    async with async_session_scope() as session:
        runs = list(
            (
                await session.exec(
                    select(AutomationRunRecord).where(
                        AutomationRunRecord.schedule_id == schedule_id
                    )
                )
            ).all()
        )
    assert len([run for run in runs if run.outcome == "coalesced"]) >= 2
    assert sum(run.outcome.startswith("submitted:") for run in runs) == 1
    assert all(run.occurrence_at.isoformat().endswith("+00:00") for run in runs)
    assert occurrence.endswith("Z")


@pytest.mark.usefixtures("test_db")
async def test_ambiguous_dispatch_is_fenced_and_not_blindly_retried(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "aila.platform.automation.runner.acquire_occurrence_lock",
        lambda *_args: _lock_unavailable(),
    )
    schedule_id = await _schedule()
    queue = _Queue(ambiguous=True)
    registry = AutomationRegistry()
    registry.register_action(
        action_id="platform.health_check",
        handler_fn=lambda **_kwargs: None,
        description="test",
        module_id="platform",
    )
    runner = AutomationRunner(registry, queue)  # type: ignore[arg-type]
    assert await runner.tick() == 0
    assert await runner.tick() == 0
    assert len(queue.calls) == 1
    async with async_session_scope() as session:
        run = (
            await session.exec(
                select(AutomationRunRecord).where(
                    AutomationRunRecord.schedule_id == schedule_id
                )
            )
        ).one()
        assert run.outcome == "needs_reconciliation"
        assert run.task_id == queue.calls[0]["task_id"]


@pytest.mark.usefixtures("test_db")
async def test_orphan_without_task_or_redis_job_becomes_definitive_failure() -> None:
    schedule_id = await _schedule()
    occurrence = datetime.now(UTC) - timedelta(minutes=1)
    async with async_session_scope() as session:
        session.add(
            AutomationRunRecord(
                schedule_id=schedule_id,
                team_id=None,
                schedule_revision=1,
                occurrence_at=occurrence,
                started_at=occurrence,
                lease_expires_at=occurrence,
                outcome="dispatching",
                task_id=str(uuid.uuid4()),
            )
        )
        await session.commit()
    queue = _Queue()
    runner = AutomationRunner(AutomationRegistry(), queue)  # type: ignore[arg-type]
    monkeypatch = pytest.MonkeyPatch()
    try:
        monkeypatch.setattr(runner, "_redis_job_state", lambda _task_id: _absent())
        assert await runner.recover_orphaned_occurrences() == 1
    finally:
        monkeypatch.undo()
    async with async_session_scope() as session:
        run = (await session.exec(select(AutomationRunRecord))).one()
        assert run.outcome == "dispatch_failed"
        assert run.finished_at is not None


@pytest.mark.usefixtures("test_db")
async def test_orphan_recovery_adopts_live_exact_task_without_requeue() -> None:
    schedule_id = await _schedule()
    occurrence = datetime.now(UTC) - timedelta(minutes=1)
    task_id = str(uuid.uuid4())
    async with async_session_scope() as session:
        session.add(
            TaskRecord(
                id=task_id,
                track="default",
                fn_path=qualified_task_name(run_automation_action),
                fn_module="__platform__",
                status="queued",
                user_id="system",
                group_id="system",
                kwargs_json="{}",
            )
        )
        session.add(
            AutomationRunRecord(
                schedule_id=schedule_id,
                team_id=None,
                schedule_revision=1,
                occurrence_at=occurrence,
                started_at=occurrence,
                lease_expires_at=occurrence,
                outcome="needs_reconciliation",
                task_id=task_id,
            )
        )
        await session.commit()
    queue = _Queue()
    runner = AutomationRunner(AutomationRegistry(), queue)  # type: ignore[arg-type]
    monkeypatch = pytest.MonkeyPatch()
    try:
        monkeypatch.setattr(runner, "_redis_job_state", lambda _task_id: _present())
        assert await runner.recover_orphaned_occurrences() == 1
    finally:
        monkeypatch.undo()
    async with async_session_scope() as session:
        run = (await session.exec(select(AutomationRunRecord))).one()
        task = await session.get(TaskRecord, task_id)
        assert run.outcome == f"submitted:{task_id}"
        assert task is not None and task.status == "queued"
    assert queue.calls == []


@pytest.mark.usefixtures("test_db")
async def test_unknown_action_uses_wrapper_retry_without_duplicate_handler_send(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    schedule_id = await _schedule()
    occurrence = datetime.now(UTC).replace(microsecond=0) - timedelta(minutes=1)
    task_id = str(uuid.uuid4())
    async with async_session_scope() as session:
        session.add(
            AutomationRunRecord(
                schedule_id=schedule_id,
                team_id=None,
                schedule_revision=1,
                occurrence_at=occurrence,
                started_at=occurrence,
                outcome=f"submitted:{task_id}",
                task_id=task_id,
            )
        )
        session.add(
            TaskRecord(
                id=task_id,
                track="default",
                fn_path=qualified_task_name(run_automation_action),
                fn_module="__platform__",
                status="queued",
                user_id="system",
                group_id="system",
                kwargs_json="{}",
            )
        )
        await session.commit()
    kwargs = {
        "action_id": "platform.health_check",
        "action_kwargs": {"target_name": "platform"},
        "schedule_id": schedule_id,
        "occurrence_at": occurrence.isoformat().replace("+00:00", "Z"),
        "schedule_revision": 1,
    }
    monkeypatch.setattr(
        "aila.platform.automation.dispatch.build_automation_registry",
        AutomationRegistry,
    )
    with pytest.raises(Retry):
        await run_automation_action(  # type: ignore[call-arg]
            {"job_id": task_id, "job_try": 1}, **kwargs
        )

    invoked = 0

    async def handler(**_kwargs: Any) -> dict[str, bool]:
        nonlocal invoked
        invoked += 1
        return {"completed": True}

    recovered = AutomationRegistry()
    recovered.register_action(
        action_id="platform.health_check",
        handler_fn=handler,
        description="test",
        module_id="platform",
    )
    monkeypatch.setattr(
        "aila.platform.automation.dispatch.build_automation_registry",
        lambda: recovered,
    )
    result = await run_automation_action(  # type: ignore[call-arg]
        {"job_id": task_id, "job_try": 2}, **kwargs
    )
    assert result["result"] == {"completed": True}
    assert invoked == 1


async def _insert_submitted_occurrence(schedule_id: str, occurrence: datetime) -> str:
    task_id = str(uuid.uuid4())
    async with async_session_scope() as session:
        session.add(
            AutomationRunRecord(
                schedule_id=schedule_id,
                team_id=None,
                schedule_revision=1,
                occurrence_at=occurrence,
                started_at=occurrence,
                outcome=f"submitted:{task_id}",
                task_id=task_id,
            )
        )
        session.add(
            TaskRecord(
                id=task_id,
                track="default",
                fn_path=qualified_task_name(run_automation_action),
                fn_module="__platform__",
                status="queued",
                user_id="system",
                group_id="system",
                kwargs_json="{}",
            )
        )
        await session.commit()
    return task_id


@pytest.mark.parametrize(
    ("error", "expected_outcome"),
    [
        (ValueError("malformed inventory"), "action_failed"),
        (RuntimeError("handler failed"), "action_failed"),
        (ImportError("module unavailable"), "dispatch_failed"),
        (TimeoutError("dispatch deadline"), "needs_reconciliation"),
    ],
)
@pytest.mark.usefixtures("test_db")
async def test_action_failures_persist_truthful_outcomes_without_disabling_schedule(
    monkeypatch: pytest.MonkeyPatch,
    error: Exception,
    expected_outcome: str,
) -> None:
    schedule_id = await _schedule()
    occurrence = datetime.now(UTC).replace(microsecond=0) - timedelta(minutes=1)
    task_id = await _insert_submitted_occurrence(schedule_id, occurrence)

    async def handler(**_kwargs: Any) -> None:
        raise error

    registry = AutomationRegistry()
    registry.register_action(
        action_id="platform.health_check",
        handler_fn=handler,
        description="test",
        module_id="platform",
    )
    monkeypatch.setattr(
        "aila.platform.automation.dispatch.build_automation_registry",
        lambda: registry,
    )
    with pytest.raises(type(error)):
        await run_automation_action(  # type: ignore[call-arg]
            {"job_id": task_id, "job_try": 1},
            action_id="platform.health_check",
            action_kwargs={"target_name": "platform"},
            schedule_id=schedule_id,
            occurrence_at=occurrence.isoformat().replace("+00:00", "Z"),
            schedule_revision=1,
        )
    async with async_session_scope() as session:
        run = (
            await session.exec(
                select(AutomationRunRecord).where(AutomationRunRecord.task_id == task_id)
            )
        ).one()
        schedule = await session.get(AutomationScheduleRecord, schedule_id)
        assert run.outcome == expected_outcome
        assert run.finished_at is not None
        assert schedule is not None and schedule.enabled is True


@pytest.mark.usefixtures("test_db")
async def test_registry_discovery_failure_marks_fenced_occurrence_dispatch_failed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    schedule_id = await _schedule()
    occurrence = datetime.now(UTC).replace(microsecond=0) - timedelta(minutes=1)
    task_id = await _insert_submitted_occurrence(schedule_id, occurrence)

    def fail_discovery() -> AutomationRegistry:
        raise ImportError("rolling deploy")

    monkeypatch.setattr(
        "aila.platform.automation.dispatch.build_automation_registry",
        fail_discovery,
    )
    with pytest.raises(ImportError):
        await run_automation_action(  # type: ignore[call-arg]
            {"job_id": task_id, "job_try": 1},
            action_id="platform.health_check",
            action_kwargs={"target_name": "platform"},
            schedule_id=schedule_id,
            occurrence_at=occurrence.isoformat().replace("+00:00", "Z"),
            schedule_revision=1,
        )
    async with async_session_scope() as session:
        run = (
            await session.exec(
                select(AutomationRunRecord).where(AutomationRunRecord.task_id == task_id)
            )
        ).one()
        assert run.outcome == "dispatch_failed"


@pytest.mark.usefixtures("test_db")
async def test_failed_failure_outcome_write_becomes_needs_reconciliation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    schedule_id = await _schedule()
    occurrence = datetime.now(UTC).replace(microsecond=0) - timedelta(minutes=1)
    task_id = await _insert_submitted_occurrence(schedule_id, occurrence)

    async def handler(**_kwargs: Any) -> None:
        raise RuntimeError("handler failed")

    registry = AutomationRegistry()
    registry.register_action(
        action_id="platform.health_check",
        handler_fn=handler,
        description="test",
        module_id="platform",
    )
    monkeypatch.setattr(
        "aila.platform.automation.dispatch.build_automation_registry",
        lambda: registry,
    )
    real_update = dispatch_module._update_run_outcome

    async def fail_action_update(run_id: str, **kwargs: Any) -> None:
        if kwargs["outcome"] == "action_failed":
            raise RuntimeError("database interrupted")
        await real_update(run_id, **kwargs)

    monkeypatch.setattr(dispatch_module, "_update_run_outcome", fail_action_update)
    with pytest.raises(RuntimeError, match="handler failed"):
        await run_automation_action(  # type: ignore[call-arg]
            {"job_id": task_id, "job_try": 1},
            action_id="platform.health_check",
            action_kwargs={"target_name": "platform"},
            schedule_id=schedule_id,
            occurrence_at=occurrence.isoformat().replace("+00:00", "Z"),
            schedule_revision=1,
        )
    async with async_session_scope() as session:
        run = (
            await session.exec(
                select(AutomationRunRecord).where(AutomationRunRecord.task_id == task_id)
            )
        ).one()
        assert run.outcome == "needs_reconciliation"


@pytest.mark.usefixtures("test_db")
async def test_old_revision_worker_cannot_run_or_overwrite_corrected_schedule(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    invoked = False

    async def handler(**_kwargs: Any) -> None:
        nonlocal invoked
        invoked = True

    registry = AutomationRegistry()
    registry.register_action(
        action_id="platform.health_check",
        handler_fn=handler,
        description="test",
        module_id="platform",
    )
    monkeypatch.setattr(
        "aila.platform.automation.dispatch.build_automation_registry",
        lambda: registry,
    )
    schedule_id = await _schedule()
    occurrence = datetime.now(UTC).replace(microsecond=0) - timedelta(minutes=1)
    task_id = str(uuid.uuid4())
    async with async_session_scope() as session:
        schedule = await session.get(AutomationScheduleRecord, schedule_id)
        assert schedule is not None
        schedule.revision = 2
        schedule.enabled = False
        schedule.last_run_result = "corrected"
        session.add(schedule)
        session.add(
            AutomationRunRecord(
                schedule_id=schedule_id,
                team_id=None,
                schedule_revision=1,
                occurrence_at=occurrence,
                started_at=occurrence,
                outcome="submitted:old",
                task_id=task_id,
            )
        )
        session.add(
            TaskRecord(
                id=task_id,
                track="default",
                fn_path=qualified_task_name(run_automation_action),
                fn_module="__platform__",
                status="queued",
                user_id="system",
                group_id="system",
                kwargs_json="{}",
            )
        )
        await session.commit()
    result = await run_automation_action(  # type: ignore[call-arg]
        {"job_id": task_id, "job_try": 1},
        action_id="platform.health_check",
        action_kwargs={"target_name": "platform"},
        schedule_id=schedule_id,
        occurrence_at=occurrence.isoformat().replace("+00:00", "Z"),
        schedule_revision=1,
    )
    assert result["result"]["occurrence_outcome"] == "skipped:revision_fenced"
    assert invoked is False
    async with async_session_scope() as session:
        schedule = await session.get(AutomationScheduleRecord, schedule_id)
        run = (await session.exec(select(AutomationRunRecord))).one()
        assert schedule is not None and schedule.last_run_result == "corrected"
        assert run.outcome == "skipped:revision_fenced"


@pytest.mark.usefixtures("test_db")
async def test_old_revision_failure_cannot_disable_corrected_schedule() -> None:
    schedule_id = await _schedule()
    async with async_session_scope() as session:
        schedule = await session.get(AutomationScheduleRecord, schedule_id)
        assert schedule is not None
        schedule.revision = 2
        schedule.last_run_result = "corrected"
        session.add(schedule)
        await session.commit()
    await _disable_fenced_schedule(
        schedule_id=schedule_id,
        revision=1,
        reason="source_review_required",
    )
    async with async_session_scope() as session:
        schedule = await session.get(AutomationScheduleRecord, schedule_id)
        assert schedule is not None
        assert schedule.enabled is True
        assert schedule.disable_reason is None
        assert schedule.last_run_result == "corrected"


def test_real_pentest_actions_are_discovered_without_platform_module_imports() -> None:
    registry = build_automation_registry()
    inventory = registry.require_action("pentest.litellm_inventory_sync")
    assessment = registry.require_action("pentest.assess_target")
    assert inventory.target_kind == "litellm_integration"
    assert assessment.target_kind == "pentest_target"
    assert inventory.requires_icuhub_grant is True
    assert assessment.requires_icuhub_grant is True
    assert assessment.export_assessments is not None
    assert assessment.export_governance is not None


def test_module_registration_is_deterministic_and_duplicate_safe(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class _Module:
        module_id = "tests"

        def automation_actions(self) -> tuple[AutomationAction, ...]:
            return (
                AutomationAction(
                    action_id="tests.assess",
                    handler_fn=lambda **_kwargs: None,
                    description="test",
                    module_id="tests",
                    target_kind="pentest_target",
                    validate_schedule=_validator,
                ),
            )

    monkeypatch.setattr(
        "aila.platform.automation.registration.load_builtin_modules",
        lambda: [_Module()],
    )
    first = build_automation_registry()
    second = build_automation_registry()
    assert [a.action_id for a in first.list_actions()] == [
        a.action_id for a in second.list_actions()
    ]
    assert first.require_action("tests.assess").target_kind == "pentest_target"
    with pytest.raises(ValueError, match="Duplicate automation action"):
        first.register(first.require_action("tests.assess"))


def test_occurrence_identity_participates_in_task_input_hash() -> None:
    identity = {
        "user_id": "owner",
        "owner_user_id": "owner",
        "execution_user_id": "owner",
        "team_id": "team-a",
        "icuhub_grant_id": "grant-a",
    }
    base = {
        "action_id": "pentest.assess_target",
        "action_kwargs": {"target_name": "target-1"},
        "schedule_id": "schedule-1",
        "schedule_revision": 1,
        "occurrence_at": "2026-12-23T12:00:00Z",
    }
    first = _compute_task_input_hash("automation.run", base, identity)
    assert first == _compute_task_input_hash("automation.run", dict(base), identity)
    later = dict(base, occurrence_at="2026-12-23T12:01:00Z")
    revised = dict(base, schedule_revision=2)
    assert first != _compute_task_input_hash("automation.run", later, identity)
    assert first != _compute_task_input_hash("automation.run", revised, identity)


async def _present() -> str:
    return "present"


async def _lock_unavailable() -> None:
    raise LockBackendUnavailableError("test")


async def _absent() -> str:
    return "absent"
