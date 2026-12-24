"""Focused ICUHUB grant binding tests for automation schedules."""
from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from aila.api.auth import AuthContext
from aila.api.routers.automation import create_schedule
from aila.api.schemas.automation import AutomationScheduleCreate
from aila.platform.automation.lock import LockBackendUnavailableError
from aila.platform.automation.models import (
    ICUHUB_GRANT_INACTIVE_DISABLE_REASON,
    ICUHUB_GRANT_REQUIRED_DISABLE_REASON,
    AutomationScheduleRecord,
)
from aila.platform.automation.registry import AutomationRegistry
from aila.platform.automation.runner import AutomationRunner
from aila.platform.services.icuhub import (
    IcuHubExecutionPrincipal,
    IcuHubGrantInactiveError,
    IcuHubUnavailableError,
)
from aila.platform.tasks.models import TaskHandle
from aila.storage.database import async_session_scope
from aila.storage.db_models import ManagedSystemRecord

pytestmark = pytest.mark.asyncio


def _noop_handler(**_kwargs: Any) -> None:
    return None


def _registry(*, integration: bool = True) -> AutomationRegistry:
    registry = AutomationRegistry()
    registry.register_action(
        action_id="tests.integration" if integration else "tests.unrelated",
        handler_fn=_noop_handler,
        description="test action",
        module_id="vr",
        requires_icuhub_grant=integration,
    )
    return registry


class _Queue:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    async def submit(self, **kwargs: Any) -> TaskHandle:
        self.calls.append(kwargs)
        return TaskHandle(task_id=str(uuid4()))


async def _schedule(
    *,
    integration: bool = True,
    grant_id: str | None = "grant-creator",
) -> str:
    schedule_id = str(uuid4())
    async with async_session_scope() as session:
        schedule = AutomationScheduleRecord(
            id=schedule_id,
            action_id="tests.integration" if integration else "tests.unrelated",
            target_name=f"target-{schedule_id}",
            cron_expression="* * * * *",
            cron_timezone="UTC",
            action_kwargs_json="{}",
            enabled=True,
            created_by="creator",
            owner_user_id="creator" if integration else None,
            execution_user_id="creator" if integration else None,
            icuhub_grant_id=grant_id,
        )
        schedule.team_id = "team-a"
        session.add(schedule)
        await session.commit()
    return schedule_id


async def _load(schedule_id: str) -> AutomationScheduleRecord:
    async with async_session_scope() as session:
        row = await session.get(AutomationScheduleRecord, schedule_id)
        assert row is not None
        return row


def _no_redis(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        "aila.platform.automation.runner.acquire_occurrence_lock",
        AsyncMock(side_effect=LockBackendUnavailableError("test without Redis")),
    )


async def test_integration_schedule_without_grant_is_disabled(
    test_db: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    del test_db
    schedule_id = await _schedule(grant_id=None)
    resolver = AsyncMock()
    monkeypatch.setattr(
        "aila.platform.automation.runner.require_schedule_principal",
        resolver,
    )
    queue = _Queue()

    submitted = await AutomationRunner(_registry(), queue).tick()  # type: ignore[arg-type]

    row = await _load(schedule_id)
    assert submitted == 0
    assert row.enabled is False
    assert row.disable_reason == ICUHUB_GRANT_REQUIRED_DISABLE_REASON
    assert queue.calls == []
    resolver.assert_not_awaited()


async def test_permanent_revocation_disables_with_typed_reason(
    test_db: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    del test_db
    schedule_id = await _schedule()
    monkeypatch.setattr(
        "aila.platform.automation.runner.require_schedule_principal",
        AsyncMock(side_effect=IcuHubGrantInactiveError("revoked")),
    )
    queue = _Queue()

    submitted = await AutomationRunner(_registry(), queue).tick()  # type: ignore[arg-type]

    row = await _load(schedule_id)
    assert submitted == 0
    assert row.enabled is False
    assert row.disable_reason == ICUHUB_GRANT_INACTIVE_DISABLE_REASON
    assert queue.calls == []


async def test_transient_grant_outage_does_not_disable(
    test_db: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    del test_db
    schedule_id = await _schedule()
    monkeypatch.setattr(
        "aila.platform.automation.runner.require_schedule_principal",
        AsyncMock(side_effect=IcuHubUnavailableError("temporary")),
    )
    queue = _Queue()

    submitted = await AutomationRunner(_registry(), queue).tick()  # type: ignore[arg-type]

    row = await _load(schedule_id)
    assert submitted == 0
    assert row.enabled is True
    assert row.disable_reason is None
    assert row.last_run_at is None
    assert queue.calls == []


async def test_schedule_occurrence_uses_creator_explicit_grant(
    test_db: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    del test_db
    await _schedule()
    principal = IcuHubExecutionPrincipal(
        user_id="creator",
        team_id="team-a",
        grant_id="grant-creator",
        icuhub_subject="subject",
    )
    resolver = AsyncMock(return_value=principal)
    monkeypatch.setattr(
        "aila.platform.automation.runner.require_schedule_principal",
        resolver,
    )
    _no_redis(monkeypatch)
    queue = _Queue()

    submitted = await AutomationRunner(_registry(), queue).tick()  # type: ignore[arg-type]

    assert submitted == 1
    (call,) = queue.calls
    assert call["user_id"] == "creator"
    assert call["owner_user_id"] == "creator"
    assert call["execution_user_id"] == "creator"
    assert call["icuhub_grant_id"] == "grant-creator"
    assert call["team_id"] == "team-a"
    resolver.assert_awaited_once_with(
        "creator",
        team_id="team-a",
        grant_id="grant-creator",
    )


async def test_unrelated_schedule_submission_is_unchanged(
    test_db: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    del test_db
    await _schedule(integration=False, grant_id=None)
    resolver = AsyncMock()
    monkeypatch.setattr(
        "aila.platform.automation.runner.require_schedule_principal",
        resolver,
    )
    _no_redis(monkeypatch)
    queue = _Queue()

    submitted = await AutomationRunner(
        _registry(integration=False),
        queue,  # type: ignore[arg-type]
    ).tick()

    assert submitted == 1
    (call,) = queue.calls
    assert call["user_id"] == "creator"
    assert call["team_id"] == "team-a"
    assert call["owner_user_id"] is None
    assert call["execution_user_id"] is None
    assert call["icuhub_grant_id"] is None
    resolver.assert_not_awaited()


async def test_create_schedule_rejects_out_of_range_cron_step(
    test_db: None,
) -> None:
    del test_db
    request = SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(automation_registry=_registry(integration=False)),
        ),
    )
    handler = getattr(create_schedule, "__wrapped__", create_schedule)

    with pytest.raises(HTTPException) as caught:
        await handler(
            request,
            AutomationScheduleCreate(
                action_id="tests.unrelated",
                target_name="unused-before-validation",
                cron_expression="*/61 * * * *",
            ),
            AuthContext(
                user_id="creator",
                role="operator",
                auth_type="user",
                team_id="team-a",
            ),
        )
    assert caught.value.status_code == 422


async def test_create_integration_schedule_without_grant_stores_disabled(
    test_db: None,
) -> None:
    del test_db
    registry = _registry()
    request = SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(automation_registry=registry),
        ),
    )
    target_name = f"system-{uuid4().hex}"
    async with async_session_scope() as session:
        system = ManagedSystemRecord(
            name=target_name,
            host="127.0.0.1",
            username="test",
        )
        system.team_id = "team-a"
        session.add(system)
        await session.commit()

    handler = getattr(create_schedule, "__wrapped__", create_schedule)
    response = await handler(
        request,  # type: ignore[arg-type]
        AutomationScheduleCreate(
            action_id="tests.integration",
            target_name=target_name,
            cron_expression="* * * * *",
            enabled=True,
        ),
        AuthContext(
            user_id="creator",
            role="operator",
            auth_type="user",
            team_id="team-a",
        ),
    )

    assert response.data.enabled is False
    assert response.data.disable_reason == ICUHUB_GRANT_REQUIRED_DISABLE_REASON
    assert response.data.icuhub_grant_id is None
