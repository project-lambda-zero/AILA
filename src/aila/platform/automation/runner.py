"""Cron evaluation and durable, fenced dispatch of automation occurrences."""
from __future__ import annotations

__all__ = ["AutomationRunner"]

import asyncio
import json
import logging
import os
import socket
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import sqlalchemy.exc
from croniter import CroniterError, croniter
from redis import asyncio as aioredis
from redis.exceptions import RedisError
from sqlmodel import select
from sqlmodel.sql.expression import SelectOfScalar

from aila.platform.automation.dispatch import AUTOMATION_TRACK, run_automation_action
from aila.platform.automation.grants import (
    permanent_grant_disable_reason,
    require_schedule_principal,
)
from aila.platform.automation.lock import (
    AutomationOccurrenceLock,
    LockBackendUnavailableError,
    acquire_occurrence_lock,
    release_occurrence_lock,
)
from aila.platform.automation.models import (
    ICUHUB_GRANT_REQUIRED_DISABLE_REASON,
    AutomationRunRecord,
    AutomationScheduleRecord,
)
from aila.platform.automation.registry import (
    AutomationAction,
    AutomationRegistry,
    AutomationScheduleValidationError,
)
from aila.platform.events._dispatch import ISOLATION_ERRORS
from aila.platform.services.icuhub import IcuHubError, IcuHubPrincipalError
from aila.platform.tasks.models import TaskRecord, TaskStatus
from aila.platform.tasks.queue import (
    AmbiguousTaskSubmissionError,
    TaskQueue,
)
from aila.storage.database import async_session_scope

_DEFAULT_TIMEZONE_NAME = "UTC"
_UTC_ZONE = ZoneInfo(_DEFAULT_TIMEZONE_NAME)
_DISABLE_REASON_MAX = 512
_CLAIM_LEASE = timedelta(minutes=5)
_MAX_COALESCED_PER_TICK = 1000
_SCHEDULE_PARSE_ERRORS: tuple[type[BaseException], ...] = (
    CroniterError,
    ZoneInfoNotFoundError,
    ValueError,
    KeyError,
)
_SCHEDULE_ISOLATION_ERRORS: tuple[type[BaseException], ...] = (
    *ISOLATION_ERRORS,
    sqlalchemy.exc.SQLAlchemyError,
)
_CLAIMABLE_OUTCOMES = ("claimed", "dispatching", "needs_reconciliation")

_log = logging.getLogger(__name__)


class AutomationRunner:
    """Evaluate schedules with latest-only coalescing and exact occurrence identity."""

    def __init__(self, registry: AutomationRegistry, task_queue: TaskQueue) -> None:
        self._registry = registry
        self._queue = task_queue
        self._tick_lock: asyncio.Lock | None = None
        self._runner_id = (
            f"{socket.gethostname()}:{os.getpid()}:{uuid.uuid4().hex[:8]}"
        )

    async def tick(self) -> int:
        if self._tick_lock is None:
            self._tick_lock = asyncio.Lock()
        if self._tick_lock.locked():
            return 0
        async with self._tick_lock:
            return await self._tick_locked()

    async def _tick_locked(self) -> int:
        now = datetime.now(UTC)
        await self.recover_orphaned_occurrences(now)
        async with async_session_scope() as session:
            schedules = (await session.exec(self._due_schedules_stmt())).all()

        submitted = 0
        for schedule in schedules:
            disable_reason = self._classify_parse_failure(schedule)
            if disable_reason is not None:
                try:
                    await self._disable_schedule(
                        schedule.id, disable_reason, now, expected_revision=schedule.revision
                    )
                except sqlalchemy.exc.SQLAlchemyError:
                    _log.exception("Failed to disable malformed schedule %s", schedule.id)
                continue

            action = self._registry.get_action(schedule.action_id)
            if action is None:
                _log.warning("Schedule %s references unknown action %r", schedule.id, schedule.action_id)
                continue
            if not self._is_due(schedule, now):
                continue

            if action.requires_icuhub_grant:
                if schedule.icuhub_grant_id is None or schedule.execution_user_id is None:
                    try:
                        await self._disable_schedule(
                            schedule.id,
                            ICUHUB_GRANT_REQUIRED_DISABLE_REASON,
                            now,
                            expected_revision=schedule.revision,
                        )
                    except sqlalchemy.exc.SQLAlchemyError:
                        _log.exception("Failed to disable grantless schedule %s", schedule.id)
                    continue
                try:
                    await require_schedule_principal(
                        schedule.execution_user_id,
                        team_id=schedule.team_id,
                        grant_id=schedule.icuhub_grant_id,
                    )
                except IcuHubPrincipalError as exc:
                    try:
                        await self._disable_schedule(
                            schedule.id,
                            permanent_grant_disable_reason(exc),
                            now,
                            expected_revision=schedule.revision,
                        )
                    except sqlalchemy.exc.SQLAlchemyError:
                        _log.exception("Failed to disable revoked schedule %s", schedule.id)
                    continue
                except (IcuHubError, sqlalchemy.exc.SQLAlchemyError, OSError, TimeoutError):
                    continue

            occurrence_at = self._occurrence_bucket(schedule, now)
            lock_handle: AutomationOccurrenceLock | None = None
            lock_backend_up = True
            try:
                lock_handle = await acquire_occurrence_lock(schedule.id, occurrence_at)
            except LockBackendUnavailableError:
                lock_backend_up = False
            if lock_backend_up and lock_handle is None:
                continue

            try:
                run_record_id = await self._start_run_record(
                    schedule.id, occurrence_at, now
                )
            except sqlalchemy.exc.IntegrityError:
                if lock_handle is not None:
                    await release_occurrence_lock(lock_handle)
                continue
            except sqlalchemy.exc.SQLAlchemyError:
                if lock_handle is not None:
                    await release_occurrence_lock(lock_handle)
                continue

            try:
                await self._record_coalesced_occurrences(
                    schedule, occurrence_at, now, run_record_id
                )
                kwargs = self._task_kwargs_from_schedule(schedule, occurrence_at)
                task_id = self._task_id(schedule.id, occurrence_at)
                valid = await self._validate_and_claim_current_revision(
                    schedule=schedule,
                    action=action,
                    action_kwargs=kwargs["action_kwargs"],
                    occurrence_at=occurrence_at,
                    run_record_id=run_record_id,
                    now=now,
                )
                if not valid:
                    continue

                try:
                    handle = await self._queue.submit(
                        track=AUTOMATION_TRACK,
                        fn=run_automation_action,
                        kwargs=kwargs,
                        user_id=schedule.execution_user_id or schedule.created_by,
                        team_id=schedule.team_id,
                        owner_user_id=schedule.owner_user_id,
                        execution_user_id=schedule.execution_user_id,
                        icuhub_grant_id=schedule.icuhub_grant_id,
                        task_id=task_id,
                        preserve_on_ambiguous=True,
                    )
                except AmbiguousTaskSubmissionError as exc:
                    await self._finish_run_record(
                        run_record_id,
                        outcome="needs_reconciliation",
                        task_id=exc.task_id,
                        detail="Redis acceptance is ambiguous; exact job reconciliation required",
                        expected_outcomes=("claimed", "dispatching"),
                        reconcile=True,
                    )
                    await self._write_latest_result(
                        schedule.id,
                        schedule.revision,
                        occurrence_at,
                        "needs_reconciliation",
                        now,
                    )
                    continue

                await self._write_schedule_state(
                    schedule.id,
                    last_run_at=occurrence_at,
                    last_run_result=f"submitted:{handle.task_id}",
                    updated_at=now,
                    expected_revision=schedule.revision,
                )
                await self._finish_run_record(
                    run_record_id,
                    outcome=f"submitted:{handle.task_id}",
                    task_id=handle.task_id,
                    expected_outcomes=("claimed", "dispatching"),
                )
                submitted += 1
            except AutomationScheduleValidationError as exc:
                await self._finish_run_record(
                    run_record_id,
                    outcome=exc.reason,
                    task_id=self._task_id(schedule.id, occurrence_at),
                    detail=type(exc).__name__,
                )
                await self._disable_schedule(
                    schedule.id, exc.reason, now, expected_revision=schedule.revision
                )
            except PermissionError as exc:
                await self._finish_run_record(
                    run_record_id,
                    outcome="module_permission_denied",
                    task_id=self._task_id(schedule.id, occurrence_at),
                    detail=type(exc).__name__,
                )
                await self._disable_schedule(
                    schedule.id,
                    "module_permission_denied",
                    now,
                    expected_revision=schedule.revision,
                )
            except LookupError as exc:
                await self._finish_run_record(
                    run_record_id,
                    outcome="target_unavailable",
                    task_id=self._task_id(schedule.id, occurrence_at),
                    detail=type(exc).__name__,
                )
                await self._disable_schedule(
                    schedule.id,
                    "target_unavailable",
                    now,
                    expected_revision=schedule.revision,
                )
            except ValueError as exc:
                await self._finish_run_record(
                    run_record_id,
                    outcome="module_validation_failed",
                    task_id=self._task_id(schedule.id, occurrence_at),
                    detail=type(exc).__name__,
                )
                await self._disable_schedule(
                    schedule.id,
                    "module_validation_failed",
                    now,
                    expected_revision=schedule.revision,
                )
            except _SCHEDULE_ISOLATION_ERRORS as exc:
                _log.exception("Failed to submit automation schedule %s", schedule.id)
                await self._finish_run_record(
                    run_record_id,
                    outcome="dispatch_failed",
                    task_id=self._task_id(schedule.id, occurrence_at),
                    detail=type(exc).__name__,
                )
                await self._write_latest_result(
                    schedule.id, schedule.revision, occurrence_at, "dispatch_failed", now
                )
                if isinstance(exc, IcuHubPrincipalError):
                    await self._disable_schedule(
                        schedule.id,
                        permanent_grant_disable_reason(exc),
                        now,
                        expected_revision=schedule.revision,
                    )
            finally:
                if lock_handle is not None:
                    await release_occurrence_lock(lock_handle)
        return submitted

    @staticmethod
    def _task_id(schedule_id: str, occurrence_at: datetime) -> str:
        normalized = occurrence_at.astimezone(UTC).isoformat().replace("+00:00", "Z")
        return str(uuid.uuid5(uuid.NAMESPACE_URL, f"aila:automation:{schedule_id}:{normalized}"))

    def _task_kwargs_from_schedule(
        self, schedule: AutomationScheduleRecord, occurrence_at: datetime
    ) -> dict[str, Any]:
        action_kwargs = json.loads(schedule.action_kwargs_json or "{}")
        if not isinstance(action_kwargs, dict):
            raise ValueError("action_kwargs_json must contain an object")
        action_kwargs["target_name"] = schedule.target_name
        return {
            "action_id": schedule.action_id,
            "action_kwargs": action_kwargs,
            "schedule_id": schedule.id,
            "occurrence_at": occurrence_at.astimezone(UTC).isoformat().replace("+00:00", "Z"),
            "schedule_revision": schedule.revision,
        }

    async def _validate_and_claim_current_revision(
        self,
        *,
        schedule: AutomationScheduleRecord,
        action: AutomationAction,
        action_kwargs: dict[str, Any],
        occurrence_at: datetime,
        run_record_id: str,
        now: datetime,
    ) -> bool:
        async with async_session_scope() as session:
            current = (
                await session.exec(
                    select(AutomationScheduleRecord)
                    .where(AutomationScheduleRecord.id == schedule.id)
                    .with_for_update()
                )
            ).one()
            if (
                current.deleted_at is not None
                or not current.enabled
                or current.revision != schedule.revision
            ):
                run = await session.get(AutomationRunRecord, run_record_id)
                if run is not None:
                    run.outcome = "skipped:revision_fenced"
                    run.finished_at = now
                    run.lease_expires_at = None
                    session.add(run)
                    await session.commit()
                return False
            if action.target_kind != "managed_system" and action.validate_schedule is not None:
                module_kwargs = dict(action_kwargs)
                module_kwargs.pop("target_name", None)
                await action.validate_schedule(
                    session=session,
                    target_name=current.target_name,
                    action_kwargs=module_kwargs,
                    team_id=current.team_id,
                    owner_user_id=current.owner_user_id,
                    execution_user_id=current.execution_user_id,
                    icuhub_grant_id=current.icuhub_grant_id,
                    schedule=current,
                    enabling=True,
                )
            current.last_run_at = occurrence_at
            current.cron_cursor_at = occurrence_at
            current.last_run_result = "dispatching"
            current.updated_at = now
            run = await session.get(AutomationRunRecord, run_record_id)
            if run is None or run.schedule_revision != current.revision:
                return False
            run.outcome = "dispatching"
            session.add_all([current, run])
            await session.commit()
            return True

    async def _record_coalesced_occurrences(
        self,
        schedule: AutomationScheduleRecord,
        latest: datetime,
        now: datetime,
        latest_run_id: str,
    ) -> None:
        if self._cron_reference(schedule) is None:
            return
        missed = self._missed_occurrences(schedule, latest)
        for occurrence in missed:
            record = AutomationRunRecord(
                schedule_id=schedule.id,
                team_id=schedule.team_id,
                schedule_revision=schedule.revision,
                occurrence_at=occurrence,
                started_at=now,
                finished_at=now,
                outcome="coalesced",
                detail=f"Latest-occurrence-only policy selected {latest.isoformat()}",
                coalesced_into_run_id=latest_run_id,
                runner_id=self._runner_id,
            )
            try:
                async with async_session_scope() as session:
                    session.add(record)
                    await session.commit()
            except sqlalchemy.exc.IntegrityError:
                continue

    def _missed_occurrences(
        self, schedule: AutomationScheduleRecord, latest: datetime
    ) -> list[datetime]:
        reference = self._cron_reference(schedule)
        if reference is None:
            return []
        tz = self._resolve_timezone(schedule.cron_timezone)
        cursor = reference.astimezone(tz)
        cron = croniter(schedule.cron_expression, cursor)
        missed: list[datetime] = []
        while len(missed) < _MAX_COALESCED_PER_TICK:
            occurrence = cron.get_next(datetime)
            if occurrence.tzinfo is None:
                occurrence = occurrence.replace(tzinfo=tz)
            occurrence = occurrence.astimezone(UTC)
            if occurrence >= latest:
                break
            missed.append(occurrence)
        return missed

    async def recover_orphaned_occurrences(self, now: datetime | None = None) -> int:
        """Finalize definite orphans and fence ambiguous accepted work without replay."""
        now = now or datetime.now(UTC)
        async with async_session_scope() as session:
            rows = (
                await session.exec(
                    select(AutomationRunRecord)
                    .where(AutomationRunRecord.outcome.in_(_CLAIMABLE_OUTCOMES))  # type: ignore[union-attr]
                    .where(AutomationRunRecord.lease_expires_at.is_not(None))  # type: ignore[union-attr]
                    .where(AutomationRunRecord.lease_expires_at <= now)  # type: ignore[operator]
                    .limit(200)
                )
            ).all()
        recovered = 0
        for run in rows:
            task = None
            if run.task_id:
                async with async_session_scope() as session:
                    task = await session.get(TaskRecord, run.task_id)
            if task is not None:
                if task.status == TaskStatus.QUEUED:
                    redis_state = await self._redis_job_state(task.id)
                    if redis_state == "absent":
                        async with async_session_scope() as session:
                            orphan = await session.get(TaskRecord, task.id)
                            if orphan is not None and orphan.status == TaskStatus.QUEUED:
                                orphan.status = TaskStatus.FAILED
                                orphan.error = "automation_dispatch_orphan"
                                orphan.completed_at = now
                                orphan.updated_at = now
                                session.add(orphan)
                                await session.commit()
                        await self._finish_run_record(
                            run.id,
                            outcome="dispatch_failed",
                            task_id=task.id,
                            detail="TaskRecord exists but no Redis job/result exists",
                        )
                    elif redis_state == "present":
                        await self._finish_run_record(
                            run.id,
                            outcome=f"submitted:{task.id}",
                            task_id=task.id,
                            detail=run.detail,
                        )
                    else:
                        await self._finish_run_record(
                            run.id,
                            outcome="needs_reconciliation",
                            task_id=task.id,
                            detail="Redis state is unknown; no resubmit performed",
                            reconcile=True,
                        )
                    recovered += 1
                elif task.status in (TaskStatus.RUNNING, TaskStatus.WAITING):
                    await self._finish_run_record(
                        run.id,
                        outcome=f"submitted:{task.id}",
                        task_id=task.id,
                        detail=run.detail,
                    )
                    recovered += 1
                elif task.status in (
                    TaskStatus.DONE,
                    TaskStatus.FAILED,
                    TaskStatus.CANCELLED,
                    TaskStatus.DEAD_LETTER,
                ):
                    await self._finish_run_record(
                        run.id,
                        outcome="needs_reconciliation",
                        task_id=task.id,
                        detail="Task terminal state requires occurrence/result reconciliation",
                    )
                    recovered += 1
                continue

            redis_state = await self._redis_job_state(run.task_id)
            outcome = (
                "dispatch_failed"
                if redis_state == "absent"
                else "needs_reconciliation"
            )
            await self._finish_run_record(
                run.id,
                outcome=outcome,
                task_id=run.task_id,
                detail=(
                    "No TaskRecord or Redis job/result exists"
                    if redis_state == "absent"
                    else "Broker state requires exact-job reconciliation; no resubmit performed"
                ),
                reconcile=redis_state != "absent",
            )
            recovered += 1
        return recovered

    async def _redis_job_state(self, task_id: str | None) -> str:
        if not task_id:
            return "absent"
        getter = getattr(self._queue, "_get_redis_url", None)
        redis_url = getter() if getter is not None else os.environ.get("AILA_PLATFORM_REDIS_URL")
        if not redis_url:
            return "unknown"
        client = aioredis.Redis.from_url(redis_url, socket_connect_timeout=1.0)
        try:
            present = await client.exists(
                f"arq:job:{task_id}",
                f"arq:result:{task_id}",
                f"arq:in-progress:{task_id}",
            )
            queued = await client.zscore(f"arq:queue:{AUTOMATION_TRACK}", task_id)
            return "present" if present or queued is not None else "absent"
        except (OSError, TimeoutError, RuntimeError, RedisError, ValueError):
            return "unknown"
        finally:
            try:
                await client.aclose()
            except (OSError, RuntimeError):
                pass

    async def _write_latest_result(
        self,
        schedule_id: str,
        revision: int,
        occurrence_at: datetime,
        result: str,
        now: datetime,
    ) -> None:
        await self._write_schedule_state(
            schedule_id,
            last_run_at=occurrence_at,
            last_run_result=result,
            updated_at=now,
            expected_revision=revision,
        )

    @staticmethod
    async def _write_schedule_state(
        schedule_id: str,
        *,
        last_run_at: datetime,
        last_run_result: str,
        updated_at: datetime,
        expected_revision: int | None = None,
    ) -> None:
        async with async_session_scope() as session:
            rec = (
                await session.exec(
                    select(AutomationScheduleRecord).where(
                        AutomationScheduleRecord.id == schedule_id
                    )
                )
            ).one()
            if expected_revision is not None and rec.revision != expected_revision:
                return
            if rec.deleted_at is not None:
                return
            current_cursor = rec.cron_cursor_at or rec.last_run_at
            if current_cursor is not None and current_cursor > last_run_at:
                return
            rec.last_run_at = last_run_at
            rec.cron_cursor_at = last_run_at
            rec.last_run_result = last_run_result
            rec.updated_at = updated_at
            session.add(rec)
            await session.commit()

    async def _start_run_record(
        self,
        schedule_id: str,
        occurrence_at: datetime,
        started_at: datetime,
    ) -> str:
        async with async_session_scope() as session:
            schedule = await session.get(AutomationScheduleRecord, schedule_id)
            if schedule is None:
                raise ValueError("schedule disappeared before occurrence claim")
            record = AutomationRunRecord(
                schedule_id=schedule_id,
                team_id=schedule.team_id,
                schedule_revision=schedule.revision,
                occurrence_at=occurrence_at,
                started_at=started_at,
                lease_expires_at=started_at + _CLAIM_LEASE,
                outcome="claimed",
                task_id=self._task_id(schedule_id, occurrence_at),
                runner_id=self._runner_id,
            )
            session.add(record)
            await session.commit()
            return record.id

    @staticmethod
    async def _finish_run_record(
        run_record_id: str,
        *,
        outcome: str,
        task_id: str | None,
        detail: str | None = None,
        expected_outcomes: tuple[str, ...] | None = None,
        reconcile: bool = False,
    ) -> None:
        async with async_session_scope() as session:
            rec = await session.get(AutomationRunRecord, run_record_id)
            if rec is None:
                return
            if expected_outcomes is not None and rec.outcome not in expected_outcomes:
                return
            rec.finished_at = datetime.now(UTC)
            rec.outcome = outcome
            rec.task_id = task_id
            rec.lease_expires_at = (
                datetime.now(UTC) + _CLAIM_LEASE if reconcile else None
            )
            if detail is not None:
                rec.detail = detail
            session.add(rec)
            await session.commit()

    @staticmethod
    def _occurrence_bucket(
        schedule: AutomationScheduleRecord, now: datetime
    ) -> datetime:
        tz = AutomationRunner._resolve_timezone(schedule.cron_timezone)
        now_local = now.astimezone(tz)
        try:
            prev_fire = croniter(schedule.cron_expression, now_local).get_prev(datetime)
        except _SCHEDULE_PARSE_ERRORS:
            return now.astimezone(UTC)
        if prev_fire.tzinfo is None:
            prev_fire = prev_fire.replace(tzinfo=tz)
        return prev_fire.astimezone(UTC)

    @staticmethod
    def _due_schedules_stmt() -> SelectOfScalar[AutomationScheduleRecord]:
        return (
            select(AutomationScheduleRecord)
            .where(AutomationScheduleRecord.enabled == True)
            .where(AutomationScheduleRecord.deleted_at.is_(None))  # type: ignore[union-attr]
            .with_for_update(skip_locked=True)
        )

    @staticmethod
    def _resolve_timezone(name: str | None) -> ZoneInfo:
        if not name:
            return _UTC_ZONE
        try:
            return ZoneInfo(name)
        except (ZoneInfoNotFoundError, ValueError):
            return _UTC_ZONE

    @staticmethod
    def _classify_parse_failure(schedule: AutomationScheduleRecord) -> str | None:
        tz_name = schedule.cron_timezone
        if tz_name:
            try:
                tz = ZoneInfo(tz_name)
            except _SCHEDULE_PARSE_ERRORS as exc:
                return AutomationRunner._short_reason(
                    f"invalid cron_timezone {tz_name!r}: {exc}"
                )
        else:
            tz = _UTC_ZONE
        reference = schedule.last_run_at or schedule.cron_cursor_at or datetime.now(tz)
        if reference.tzinfo is None:
            reference = reference.replace(tzinfo=tz)
        else:
            reference = reference.astimezone(tz)
        try:
            croniter(schedule.cron_expression, reference)
        except _SCHEDULE_PARSE_ERRORS as exc:
            return AutomationRunner._short_reason(
                f"invalid cron_expression {schedule.cron_expression!r}: {exc}"
            )
        return None

    @staticmethod
    def _short_reason(text: str) -> str:
        if len(text) <= _DISABLE_REASON_MAX:
            return text
        return text[: _DISABLE_REASON_MAX - 3] + "..."

    @staticmethod
    async def _disable_schedule(
        schedule_id: str,
        reason: str,
        now: datetime,
        expected_revision: int | None = None,
    ) -> None:
        async with async_session_scope() as session:
            rec = await session.get(AutomationScheduleRecord, schedule_id)
            if rec is None or rec.deleted_at is not None:
                return
            if expected_revision is not None and rec.revision != expected_revision:
                return
            rec.enabled = False
            rec.disable_reason = reason
            rec.updated_at = now
            session.add(rec)
            await session.commit()

    @staticmethod
    def _cron_reference(schedule: AutomationScheduleRecord) -> datetime | None:
        return schedule.last_run_at or schedule.cron_cursor_at

    @staticmethod
    def _is_due(schedule: AutomationScheduleRecord, now: datetime) -> bool:
        reference = AutomationRunner._cron_reference(schedule)
        if reference is None:
            return True
        tz = AutomationRunner._resolve_timezone(schedule.cron_timezone)
        last_run_local = reference.astimezone(tz)
        next_fire = croniter(schedule.cron_expression, last_run_local).get_next(datetime)
        if next_fire.tzinfo is None:
            next_fire = next_fire.replace(tzinfo=tz)
        return next_fire <= now.astimezone(tz)
