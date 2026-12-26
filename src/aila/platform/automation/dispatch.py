"""Worker-side fenced execution of scheduled automation actions."""
from __future__ import annotations

__all__ = [
    "AUTOMATION_TRACK",
    "AutomationActionUnavailableError",
    "run_automation_action",
]

import asyncio
import inspect
from datetime import UTC, datetime
from typing import Any

import sqlalchemy.exc
from sqlmodel import select

from aila.platform.automation.context import AutomationContext
from aila.platform.automation.grants import (
    permanent_grant_disable_reason,
    require_schedule_principal,
)
from aila.platform.automation.models import AutomationRunRecord, AutomationScheduleRecord
from aila.platform.automation.registration import build_automation_registry
from aila.platform.automation.registry import AutomationScheduleValidationError
from aila.platform.contracts import utc_now
from aila.platform.services.icuhub import IcuHubPrincipalError
from aila.platform.tasks.context import TaskContext
from aila.platform.tasks.template import platform_task
from aila.storage.database import async_session_scope

AUTOMATION_TRACK = "default"
_MODULE_DISPATCH_TIMEOUT_S = 60.0
_OUTCOME_WRITE_ERRORS = (
    sqlalchemy.exc.SQLAlchemyError,
    OSError,
    RuntimeError,
    TimeoutError,
)


class AutomationActionUnavailableError(RuntimeError):
    """Action discovery can succeed on a later worker after deployment catches up."""


def _parse_occurrence(value: str) -> datetime:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("occurrence_at must be timezone-aware UTC")
    return parsed.astimezone(UTC)


async def _update_run_outcome(
    run_id: str,
    *,
    outcome: str,
    detail: str | None = None,
    assessment_id: str | None = None,
) -> None:
    async with async_session_scope() as session:
        run = await session.get(AutomationRunRecord, run_id)
        if run is None:
            return
        run.outcome = outcome
        run.finished_at = utc_now()
        run.lease_expires_at = None
        if detail is not None:
            run.detail = detail
        if assessment_id is not None:
            run.linked_assessment_id = assessment_id
        session.add(run)
        await session.commit()


async def _record_outcome_guarded(
    run_id: str,
    *,
    outcome: str,
    error: BaseException | None = None,
    assessment_id: str | None = None,
    detail: str | None = None,
) -> None:
    """Mark ambiguous outcome persistence for bounded runner reconciliation."""
    try:
        await _update_run_outcome(
            run_id,
            outcome=outcome,
            detail=detail
            if detail is not None or error is None
            else type(error).__name__,
            assessment_id=assessment_id,
        )
    except _OUTCOME_WRITE_ERRORS as write_error:
        await _update_run_outcome(
            run_id,
            outcome="needs_reconciliation",
            detail=type(write_error).__name__,
        )


async def _record_discovery_failure(
    *, schedule_id: str, occurrence: datetime, task_id: str, revision: int, error: ImportError
) -> None:
    """Record an import failure only on the exact fenced occurrence row."""
    async with async_session_scope() as session:
        run = (
            await session.exec(
                select(AutomationRunRecord).where(
                    AutomationRunRecord.schedule_id == schedule_id,
                    AutomationRunRecord.occurrence_at == occurrence,
                    AutomationRunRecord.task_id == task_id,
                    AutomationRunRecord.schedule_revision == revision,
                )
            )
        ).first()
    if run is not None and run.id is not None:
        await _record_outcome_guarded(run.id, outcome="dispatch_failed", error=error)


async def _disable_fenced_schedule(
    *,
    schedule_id: str,
    revision: int,
    reason: str,
) -> None:
    async with async_session_scope() as session:
        schedule = await session.get(AutomationScheduleRecord, schedule_id)
        if (
            schedule is None
            or schedule.revision != revision
            or schedule.deleted_at is not None
        ):
            return
        schedule.enabled = False
        schedule.disable_reason = reason
        schedule.updated_at = utc_now()
        session.add(schedule)
        await session.commit()


@platform_task(
    track=AUTOMATION_TRACK,
    module_id="__platform__",
    max_tries=2,
    timeout_s=3600.0,
    require_task_record=True,
    retriable_on=(AutomationActionUnavailableError,),
)
async def run_automation_action(
    ctx: TaskContext,
    *,
    action_id: str,
    action_kwargs: dict[str, Any],
    schedule_id: str,
    occurrence_at: str,
    schedule_revision: int,
) -> dict[str, Any]:
    """Admit only the exact persisted task/schedule revision, then invoke its action."""
    occurrence = _parse_occurrence(occurrence_at)
    try:
        registry = build_automation_registry()
    except ImportError as exc:
        await _record_discovery_failure(
            schedule_id=schedule_id,
            occurrence=occurrence,
            task_id=ctx.task_id,
            revision=schedule_revision,
            error=exc,
        )
        raise
    try:
        action = registry.require_action(action_id)
    except KeyError as exc:
        raise AutomationActionUnavailableError(action_id) from exc

    async with async_session_scope() as session:
        schedule = (
            await session.exec(
                select(AutomationScheduleRecord).where(
                    AutomationScheduleRecord.id == schedule_id
                )
            )
        ).first()
        run = (
            await session.exec(
                select(AutomationRunRecord).where(
                    AutomationRunRecord.schedule_id == schedule_id,
                    AutomationRunRecord.occurrence_at == occurrence,
                )
            )
        ).first()
        if schedule is None or run is None:
            raise PermissionError("Automation occurrence or schedule is missing")
        if (
            run.id is None
            or run.task_id != ctx.task_id
            or run.schedule_revision != schedule_revision
            or schedule.action_id != action_id
            or schedule.team_id != ctx.team_id
        ):
            raise PermissionError("Automation occurrence identity fence failed")
        if (
            schedule.revision != schedule_revision
            or schedule.deleted_at is not None
            or not schedule.enabled
        ):
            await _update_run_outcome(
                run.id,
                outcome="skipped:revision_fenced",
                detail="Schedule is paused, deleted, or superseded",
            )
            return {
                "action_id": action_id,
                "result": {"occurrence_outcome": "skipped:revision_fenced"},
            }
        if (
            schedule.execution_user_id != ctx.execution_user_id
            or schedule.icuhub_grant_id != ctx.icuhub_grant_id
        ):
            raise PermissionError("Automation execution identity does not match schedule")
        run_id = run.id
        creator_user_id = schedule.created_by
        owner_user_id = schedule.owner_user_id
        execution_user_id = schedule.execution_user_id
        team_id = schedule.team_id
        grant_id = schedule.icuhub_grant_id
        target_name = schedule.target_name
        validation_error: BaseException | None = None
        try:
            if action.requires_icuhub_grant:
                if ctx.execution_user_id is None:
                    raise PermissionError("Human execution identity is required")
                await require_schedule_principal(
                    ctx.execution_user_id,
                    team_id=ctx.team_id,
                    grant_id=ctx.icuhub_grant_id,
                    session=session,
                )
            if action.target_kind != "managed_system" and action.validate_schedule is not None:
                module_kwargs = dict(action_kwargs)
                module_kwargs.pop("target_name", None)
                await action.validate_schedule(
                    session=session,
                    target_name=schedule.target_name,
                    action_kwargs=module_kwargs,
                    team_id=schedule.team_id,
                    owner_user_id=schedule.owner_user_id,
                    execution_user_id=schedule.execution_user_id,
                    icuhub_grant_id=schedule.icuhub_grant_id,
                    schedule=schedule,
                    enabling=True,
                )
        except (
            AutomationScheduleValidationError,
            IcuHubPrincipalError,
            PermissionError,
            LookupError,
            ValueError,
        ) as exc:
            validation_error = exc

    if validation_error is not None:
        if isinstance(validation_error, AutomationScheduleValidationError):
            reason = validation_error.reason
        elif isinstance(validation_error, IcuHubPrincipalError):
            reason = permanent_grant_disable_reason(validation_error)
        elif isinstance(validation_error, PermissionError):
            reason = "module_permission_denied"
        elif isinstance(validation_error, LookupError):
            reason = "target_unavailable"
        else:
            reason = "module_validation_failed"
        await _update_run_outcome(
            run_id, outcome=reason, detail=type(validation_error).__name__
        )
        await _disable_fenced_schedule(
            schedule_id=schedule_id, revision=schedule_revision, reason=reason
        )
        raise validation_error

    context = AutomationContext(
        schedule_id=schedule_id,
        occurrence_at=occurrence,
        schedule_revision=schedule_revision,
        run_id=run_id,
        task_id=ctx.task_id,
        creator_user_id=creator_user_id,
        owner_user_id=owner_user_id,
        execution_user_id=execution_user_id,
        team_id=team_id,
        icuhub_grant_id=grant_id,
    )
    try:
        result = action.handler_fn(
            context=context,
            target_name=target_name,
            action_kwargs=action_kwargs,
        )
        if inspect.isawaitable(result):
            if action.target_kind == "managed_system":
                result = await result
            else:
                result = await asyncio.wait_for(
                    result, timeout=_MODULE_DISPATCH_TIMEOUT_S
                )
    except AutomationScheduleValidationError as exc:
        await _update_run_outcome(run_id, outcome=exc.reason, detail=type(exc).__name__)
        await _disable_fenced_schedule(
            schedule_id=schedule_id, revision=schedule_revision, reason=exc.reason
        )
        raise
    except IcuHubPrincipalError as exc:
        reason = permanent_grant_disable_reason(exc)
        await _update_run_outcome(run_id, outcome=reason, detail=type(exc).__name__)
        await _disable_fenced_schedule(
            schedule_id=schedule_id, revision=schedule_revision, reason=reason
        )
        raise
    except ImportError as exc:
        await _record_outcome_guarded(run_id, outcome="dispatch_failed", error=exc)
        raise
    except TimeoutError as exc:
        # The module may have accepted remote work before the dispatch deadline.
        await _record_outcome_guarded(
            run_id, outcome="needs_reconciliation", error=exc
        )
        raise
    except asyncio.CancelledError as exc:
        await _record_outcome_guarded(
            run_id, outcome="needs_reconciliation", error=exc
        )
        raise
    except (KeyboardInterrupt, SystemExit):
        raise
    except BaseException as exc:
        # Module trust boundary: persist a truthful failure, then preserve the
        # original exception for the platform task wrapper and operator logs.
        await _record_outcome_guarded(run_id, outcome="action_failed", error=exc)
        raise

    occurrence_outcome = "submitted"
    assessment_id = None
    detail = None
    if isinstance(result, dict):
        candidate = result.get("occurrence_outcome")
        if isinstance(candidate, str) and candidate:
            occurrence_outcome = candidate
        candidate_assessment = result.get("assessment_id")
        if isinstance(candidate_assessment, str) and candidate_assessment:
            assessment_id = candidate_assessment
        candidate_detail = result.get("occurrence_detail")
        if isinstance(candidate_detail, str):
            detail = candidate_detail[:512]
    await _record_outcome_guarded(
        run_id,
        outcome=occurrence_outcome,
        assessment_id=assessment_id,
        detail=detail,
    )
    return {"action_id": action_id, "result": result}
