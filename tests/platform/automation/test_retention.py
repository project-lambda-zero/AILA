"""SecurityAudit 010: bounded schedule and occurrence retention."""
from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlmodel import select

from aila.platform.automation.models import AutomationRunRecord, AutomationScheduleRecord
from aila.platform.automation.registry import AutomationRegistry
from aila.platform.automation.retention import automation_retention
from aila.platform.tasks.models import TaskRecord
from aila.storage.database import async_session_scope
from aila.storage.db_models import AuditEventRecord

_NOW = datetime(2026, 12, 24, tzinfo=UTC)
_OLD = _NOW - timedelta(days=181)


async def _schedule(*, deleted: bool, team_id: str = "team-a") -> str:
    schedule_id = str(uuid.uuid4())
    async with async_session_scope() as session:
        schedule = AutomationScheduleRecord(
            id=schedule_id,
            team_id=team_id,
            action_id="tests.action",
            target_name="target",
            cron_expression="0 2 * * *",
            enabled=not deleted,
            created_by="owner",
            created_at=_OLD,
            updated_at=_OLD,
            deleted_at=_OLD if deleted else None,
            deleted_by="owner" if deleted else None,
        )
        session.add(schedule)
        await session.commit()
    return schedule_id


async def _run(
    schedule_id: str,
    *,
    when: datetime = _OLD,
    outcome: str = "coalesced",
    assessment_id: str | None = None,
    task_id: str | None = None,
    team_id: str = "team-a",
) -> str:
    run_id = str(uuid.uuid4())
    async with async_session_scope() as session:
        session.add(
            AutomationRunRecord(
                id=run_id,
                schedule_id=schedule_id,
                team_id=team_id,
                schedule_revision=1,
                occurrence_at=when,
                started_at=when,
                finished_at=when,
                outcome=outcome,
                task_id=task_id,
                linked_assessment_id=assessment_id,
            )
        )
        await session.commit()
    return run_id


def _registry(*, purged: bool) -> AutomationRegistry:
    registry = AutomationRegistry()

    async def export_assessments(
        *, session: Any, team_id: str, assessment_ids: list[str]
    ) -> list[dict[str, Any]]:
        del session
        assert team_id == "team-a"
        return [
            {"assessment_id": assessment_id, "purged": purged}
            for assessment_id in assessment_ids
        ]

    registry.register_action(
        action_id="tests.action",
        handler_fn=lambda: None,
        description="test",
        module_id="tests",
        export_assessments=export_assessments,
    )
    return registry


@pytest.mark.usefixtures("test_db")
async def test_retention_preserves_live_schedule_and_audits_drained_tombstone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    live_id = await _schedule(deleted=False)
    expired_live_run = await _run(live_id)
    current_run = await _run(live_id, when=_NOW - timedelta(days=1))
    tombstone_id = await _schedule(deleted=True)
    expired_linked_run = await _run(
        tombstone_id,
        outcome="submitted",
        assessment_id="assessment-purged",
    )
    monkeypatch.setattr(
        "aila.platform.automation.retention.build_automation_registry",
        lambda: _registry(purged=True),
    )

    report = await automation_retention()

    assert report["occurrences_deleted"] == 2
    assert report["deferred_assessment_links"] == 0
    async with async_session_scope() as session:
        assert await session.get(AutomationScheduleRecord, live_id) is not None
        assert await session.get(AutomationRunRecord, expired_live_run) is None
        assert await session.get(AutomationRunRecord, current_run) is not None
        assert await session.get(AutomationRunRecord, expired_linked_run) is None
        assert await session.get(AutomationScheduleRecord, tombstone_id) is None
        audit = (
            await session.exec(
                select(AuditEventRecord).where(
                    AuditEventRecord.run_id == tombstone_id,
                    AuditEventRecord.action == "schedule_retention_purged",
                )
            )
        ).one()
        assert '"retention_days": 180' in audit.details_json


@pytest.mark.usefixtures("test_db")
async def test_retention_preserves_non_purged_assessment_link_and_tombstone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    schedule_id = await _schedule(deleted=True)
    run_id = await _run(
        schedule_id,
        outcome="submitted",
        assessment_id="assessment-live",
    )
    monkeypatch.setattr(
        "aila.platform.automation.retention.build_automation_registry",
        lambda: _registry(purged=False),
    )

    report = await automation_retention()

    assert report["deferred_assessment_links"] == 1
    async with async_session_scope() as session:
        assert await session.get(AutomationRunRecord, run_id) is not None
        assert await session.get(AutomationScheduleRecord, schedule_id) is not None


@pytest.mark.usefixtures("test_db")
async def test_retention_preserves_expired_occurrence_with_active_task(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    schedule_id = await _schedule(deleted=False)
    task_id = str(uuid.uuid4())
    run_id = await _run(schedule_id, outcome="submitted", task_id=task_id)
    async with async_session_scope() as session:
        session.add(
            TaskRecord(
                id=task_id,
                track="default",
                fn_path="tests.action",
                fn_module="tests",
                status="running",
                user_id="owner",
                group_id="owner",
                kwargs_json="{}",
            )
        )
        await session.commit()
    monkeypatch.setattr(
        "aila.platform.automation.retention.build_automation_registry",
        lambda: _registry(purged=True),
    )

    report = await automation_retention()

    assert report["occurrences_deleted"] == 0
    async with async_session_scope() as session:
        assert await session.get(AutomationRunRecord, run_id) is not None


@pytest.mark.usefixtures("test_db")
async def test_retention_occurrence_batch_is_bounded(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    schedule_id = await _schedule(deleted=False)
    first = await _run(schedule_id, when=_OLD)
    second = await _run(schedule_id, when=_OLD + timedelta(minutes=1))
    monkeypatch.setattr("aila.platform.automation.retention._OCCURRENCE_BATCH", 1)
    monkeypatch.setattr(
        "aila.platform.automation.retention.build_automation_registry",
        lambda: _registry(purged=True),
    )

    first_report = await automation_retention()
    second_report = await automation_retention()

    assert first_report["occurrences_deleted"] == 1
    assert second_report["occurrences_deleted"] == 1
    async with async_session_scope() as session:
        assert await session.get(AutomationRunRecord, first) is None
        assert await session.get(AutomationRunRecord, second) is None
