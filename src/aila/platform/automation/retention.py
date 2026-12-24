"""Bounded retention for tombstoned schedules and historical occurrences."""
from __future__ import annotations

__all__ = ["automation_retention", "AutomationRetentionReport"]

from collections import defaultdict
from datetime import UTC, datetime, timedelta
from typing import TypedDict

from sqlalchemy import delete
from sqlmodel import col, select

from aila.platform.automation.models import AutomationRunRecord, AutomationScheduleRecord
from aila.platform.automation.registration import build_automation_registry
from aila.platform.services.audit import record_audit_event
from aila.platform.tasks.models import TaskRecord
from aila.storage.database import async_session_scope

_RETENTION_DAYS = 180
_OCCURRENCE_BATCH = 500
_SCHEDULE_BATCH = 100
_ACTIVE_TASK_STATUSES = {"queued", "running", "waiting", "paused"}


class AutomationRetentionReport(TypedDict):
    occurrences_deleted: int
    schedules_deleted: int
    deferred_assessment_links: int


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


async def automation_retention(**kwargs: object) -> AutomationRetentionReport:
    """Delete expired history without discarding live or unresolved work.

    Only occurrences older than 180 days are candidates. Active task records,
    needs-reconciliation rows, and non-purged linked assessments are retained.
    A tombstoned schedule is removed only after its complete occurrence history
    is eligible, and its final purge is audit-recorded in the same transaction.
    """
    del kwargs
    cutoff = datetime.now(UTC) - timedelta(days=_RETENTION_DAYS)
    registry = build_automation_registry()
    deleted_occurrences = 0
    deleted_schedules = 0
    deferred_links = 0
    async with async_session_scope() as session:
        rows = (
            await session.exec(
                select(AutomationRunRecord, AutomationScheduleRecord.action_id)
                .join(
                    AutomationScheduleRecord,
                    AutomationScheduleRecord.id == AutomationRunRecord.schedule_id,
                )
                .where(AutomationRunRecord.occurrence_at <= cutoff)
                .order_by(AutomationRunRecord.occurrence_at)
                .limit(_OCCURRENCE_BATCH)
            )
        ).all()
        task_ids = [run.task_id for run, _ in rows if run.task_id is not None]
        task_statuses: dict[str, str] = {}
        if task_ids:
            task_statuses = dict(
                (
                    await session.exec(
                        select(TaskRecord.id, TaskRecord.status).where(
                            col(TaskRecord.id).in_(task_ids)
                        )
                    )
                ).all()
            )

        eligible: list[AutomationRunRecord] = []
        assessment_groups: dict[tuple[str, str], list[AutomationRunRecord]] = defaultdict(list)
        for run, _action_id in rows:
            if run.outcome == "needs_reconciliation" or run.finished_at is None:
                continue
            status = task_statuses.get(run.task_id) if run.task_id else None
            if status in _ACTIVE_TASK_STATUSES:
                continue
            if run.linked_assessment_id:
                if run.team_id is None:
                    deferred_links += 1
                    continue
                assessment_groups[(_action_id, run.team_id)].append(run)
                continue
            if run.outcome.startswith("submitted") and status is None:
                # An absent task and unresolved submitted outcome cannot prove
                # that the remote action completed.
                continue
            eligible.append(run)

        for (action_id, team_id), linked_runs in assessment_groups.items():
            action = registry.get_action(action_id)
            exporter = action.export_assessments if action is not None else None
            if exporter is None:
                deferred_links += len(linked_runs)
                continue
            assessment_ids = sorted(
                {run.linked_assessment_id for run in linked_runs if run.linked_assessment_id}
            )
            try:
                entries = await exporter(
                    session=session,
                    team_id=team_id,
                    assessment_ids=assessment_ids,
                )
                confirmed = {
                    str(entry["assessment_id"])
                    for entry in entries
                    if entry.get("purged") is True
                }
            except (KeyError, TypeError, ValueError):
                deferred_links += len(linked_runs)
                continue
            for run in linked_runs:
                if run.linked_assessment_id in confirmed:
                    eligible.append(run)
                else:
                    deferred_links += 1

        occurrence_ids = [run.id for run in eligible]
        if occurrence_ids:
            result = await session.execute(
                delete(AutomationRunRecord).where(
                    col(AutomationRunRecord.id).in_(occurrence_ids)
                )
            )
            deleted_occurrences = int(result.rowcount or 0)  # type: ignore[attr-defined]

        tombstones = (
            await session.exec(
                select(AutomationScheduleRecord)
                .where(col(AutomationScheduleRecord.deleted_at) <= cutoff)
                .order_by(AutomationScheduleRecord.deleted_at)
                .limit(_SCHEDULE_BATCH)
            )
        ).all()
        for schedule in tombstones:
            remaining = (
                await session.exec(
                    select(AutomationRunRecord.id)
                    .where(AutomationRunRecord.schedule_id == schedule.id)
                    .limit(1)
                )
            ).first()
            if remaining is not None:
                continue
            record_audit_event(
                session,
                run_id=schedule.id,
                stage="automation",
                action="schedule_retention_purged",
                target=schedule.target_name,
                user_id="system",
                team_id=schedule.team_id,
                details={
                    "retention_days": _RETENTION_DAYS,
                    "deleted_at": _utc(schedule.deleted_at).isoformat()
                    if schedule.deleted_at is not None
                    else None,
                },
            )
            await session.delete(schedule)
            deleted_schedules += 1
        await session.commit()
    return {
        "occurrences_deleted": deleted_occurrences,
        "schedules_deleted": deleted_schedules,
        "deferred_assessment_links": deferred_links,
    }
