"""Team-scoped automation schedule governance, history, and export routes."""
from __future__ import annotations

import json
import logging
from datetime import datetime
from typing import Annotated, Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import ValidationError
from sqlalchemy import func
from sqlmodel import select

from aila.api.auth import AuthContext, require_user_or_api_key
from aila.api.limiter import limiter
from aila.api.schemas.automation import (
    AutomationActionResponse,
    AutomationExportAssessmentResponse,
    AutomationExportResponse,
    AutomationExportScheduleResponse,
    AutomationModuleGovernanceExport,
    AutomationRunResponse,
    AutomationScheduleCreate,
    AutomationScheduleResponse,
    AutomationScheduleUpdate,
)
from aila.api.schemas.envelope import DataEnvelope, PaginatedMeta
from aila.platform.automation import is_valid_cron_expression
from aila.platform.automation.grants import require_schedule_principal
from aila.platform.automation.models import (
    ICUHUB_GRANT_REQUIRED_DISABLE_REASON,
    AutomationRunRecord,
    AutomationScheduleRecord,
)
from aila.platform.automation.registry import AutomationAction, AutomationRegistry
from aila.platform.contracts import utc_now
from aila.platform.services.audit import record_audit_event
from aila.platform.services.icuhub import IcuHubPrincipalError
from aila.platform.tasks.queue import set_transaction_local_identity
from aila.storage.database import async_session_scope

__all__ = ["router"]

_log = logging.getLogger(__name__)
router = APIRouter(
    prefix="/automation",
    tags=["automation"],
    dependencies=[Depends(require_user_or_api_key)],
)


def _get_registry(request: Request) -> AutomationRegistry:
    registry = getattr(request.app.state, "automation_registry", None)
    if registry is None:
        raise HTTPException(status_code=503, detail="Automation registry is unavailable")
    return registry


def _validate_cron(expression: str) -> None:
    if not is_valid_cron_expression(expression):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Invalid cron expression: '{expression}'. Example: '0 9 * * MON'",
        )


def _validate_timezone(name: str) -> None:
    try:
        ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=422, detail="Invalid IANA cron_timezone") from exc


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value is not None else None


def _record_to_response(record: AutomationScheduleRecord) -> AutomationScheduleResponse:
    return AutomationScheduleResponse(
        id=record.id,
        action_id=record.action_id,
        target_name=record.target_name,
        cron_expression=record.cron_expression,
        cron_timezone=record.cron_timezone or "UTC",
        action_kwargs=json.loads(record.action_kwargs_json or "{}"),
        enabled=record.enabled,
        disable_reason=record.disable_reason,
        team_id=record.team_id,
        created_by=record.created_by,
        owner_user_id=record.owner_user_id,
        execution_user_id=record.execution_user_id,
        modified_by=record.modified_by,
        revision=record.revision,
        icuhub_grant_id=record.icuhub_grant_id,
        created_at=record.created_at.isoformat(),
        updated_at=record.updated_at.isoformat(),
        last_run_at=_iso(record.last_run_at),
        last_run_result=record.last_run_result,
        deleted_by=record.deleted_by,
        deleted_at=_iso(record.deleted_at),
        deleted_reason=record.deleted_reason,
    )


def _run_to_response(record: AutomationRunRecord) -> AutomationRunResponse:
    return AutomationRunResponse(
        id=record.id,
        schedule_id=record.schedule_id,
        team_id=record.team_id,
        schedule_revision=record.schedule_revision,
        occurrence_at=record.occurrence_at.isoformat(),
        started_at=record.started_at.isoformat(),
        finished_at=_iso(record.finished_at),
        outcome=record.outcome,
        detail=record.detail,
        task_id=record.task_id,
        linked_assessment_id=record.linked_assessment_id,
        coalesced_into_run_id=record.coalesced_into_run_id,
    )


def _schedule_query(schedule_id: str, auth: AuthContext):
    stmt = select(AutomationScheduleRecord).where(
        AutomationScheduleRecord.id == schedule_id
    )
    if auth.team_id is not None:
        stmt = stmt.where(AutomationScheduleRecord.team_id == auth.team_id)
    return stmt


def _require_schedule_manager(record: AutomationScheduleRecord, auth: AuthContext) -> None:
    if auth.role == "admin":
        return
    if auth.auth_type != "user" or auth.user_id not in {
        record.created_by,
        record.owner_user_id,
    }:
        raise HTTPException(status_code=403, detail="Only the schedule owner or a team admin may modify it")


def _require_human_security_mutation(action: AutomationAction, auth: AuthContext) -> None:
    if not action.requires_icuhub_grant:
        return
    if auth.auth_type != "user":
        raise HTTPException(
            status_code=403,
            detail="Security assessment schedules require interactive human authentication",
        )
    if auth.role not in {"operator", "admin"}:
        raise HTTPException(status_code=403, detail="Operator role is required")


async def _validated_schedule_grant(
    session,
    *,
    action: AutomationAction,
    auth: AuthContext,
    grant_id: str | None,
    creator_id: str,
    team_id: str | None,
    allow_admin: bool = False,
) -> str | None:
    if not action.requires_icuhub_grant:
        if grant_id is not None:
            raise HTTPException(status_code=422, detail="This action does not use an ICUHUB grant")
        return None
    if grant_id is None:
        return None
    if auth.auth_type != "user" or (
        auth.user_id != creator_id and not (allow_admin and auth.role == "admin")
    ):
        raise HTTPException(status_code=403, detail="The exact human owner grant must be selected")
    try:
        principal = await require_schedule_principal(
            creator_id,
            team_id=team_id,
            grant_id=grant_id,
            session=session,
        )
    except IcuHubPrincipalError as exc:
        raise HTTPException(status_code=403, detail="Schedule grant is not active and owner-linked") from exc
    return principal.grant_id


async def _validate_action_target(
    session,
    *,
    action: AutomationAction,
    target_name: str,
    action_kwargs: dict[str, Any],
    auth: AuthContext,
    owner_user_id: str | None,
    execution_user_id: str | None,
    grant_id: str | None,
    schedule: AutomationScheduleRecord | None,
    enabling: bool,
) -> None:
    if action.target_kind == "managed_system":
        from aila.storage.db_models import ManagedSystemRecord

        stmt = select(ManagedSystemRecord).where(ManagedSystemRecord.name == target_name)
        if auth.team_id is not None:
            stmt = stmt.where(ManagedSystemRecord.team_id == auth.team_id)
        if (await session.exec(stmt)).first() is None:
            raise HTTPException(status_code=403, detail="System not found or not owned by your team")
        return
    if action.validate_schedule is None:
        raise HTTPException(status_code=422, detail="Module action has no schedule validator")
    try:
        await action.validate_schedule(
            session=session,
            target_name=target_name,
            action_kwargs=action_kwargs,
            team_id=auth.team_id if schedule is None else schedule.team_id,
            owner_user_id=owner_user_id,
            execution_user_id=execution_user_id,
            icuhub_grant_id=grant_id,
            schedule=schedule,
            enabling=enabling,
        )
    except LookupError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc


@router.get("/schedules", response_model=DataEnvelope[list[AutomationScheduleResponse]])
@limiter.limit("60/minute")
async def list_schedules(
    request: Request,
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[list[AutomationScheduleResponse]]:
    async with async_session_scope() as session:
        count_stmt = select(func.count()).select_from(AutomationScheduleRecord)
        rows_stmt = select(AutomationScheduleRecord).order_by(
            AutomationScheduleRecord.created_at.desc()  # type: ignore[attr-defined]
        ).offset(offset).limit(limit)
        if auth.team_id is not None:
            count_stmt = count_stmt.where(AutomationScheduleRecord.team_id == auth.team_id)
            rows_stmt = rows_stmt.where(AutomationScheduleRecord.team_id == auth.team_id)
        total = int((await session.execute(count_stmt)).scalar_one() or 0)
        rows = (await session.exec(rows_stmt)).all()
    return DataEnvelope(
        data=[_record_to_response(row) for row in rows],
        meta=PaginatedMeta(total=total, offset=offset, limit=limit).model_dump(),
    )


@router.post(
    "/schedules",
    response_model=DataEnvelope[AutomationScheduleResponse],
    status_code=status.HTTP_201_CREATED,
)
@limiter.limit("30/minute")
async def create_schedule(
    request: Request,
    body: AutomationScheduleCreate,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[AutomationScheduleResponse]:
    action = _get_registry(request).get_action(body.action_id)
    if action is None:
        raise HTTPException(status_code=422, detail=f"Unknown automation action: {body.action_id!r}")
    _validate_cron(body.cron_expression)
    _validate_timezone(body.cron_timezone)
    _require_human_security_mutation(action, auth)
    kwargs = body.action_kwargs
    try:
        kwargs_json = json.dumps(kwargs, sort_keys=True)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=422, detail="action_kwargs must be JSON-serializable") from exc

    now = utc_now()
    async with async_session_scope() as session:
        await set_transaction_local_identity(
            session,
            user_id=auth.user_id if auth.auth_type == "user" else None,
            team_id=auth.team_id,
        )
        owner_id = auth.user_id if auth.auth_type == "user" else None
        grant_id = await _validated_schedule_grant(
            session,
            action=action,
            auth=auth,
            grant_id=body.icuhub_grant_id,
            creator_id=auth.user_id,
            team_id=auth.team_id,
        )
        await _validate_action_target(
            session,
            action=action,
            target_name=body.target_name,
            action_kwargs=kwargs,
            auth=auth,
            owner_user_id=owner_id,
            execution_user_id=owner_id,
            grant_id=grant_id,
            schedule=None,
            enabling=body.enabled,
        )
        enabled = body.enabled if action.target_kind == "managed_system" else False
        disable_reason = None if enabled else "enable_required"
        if action.requires_icuhub_grant and grant_id is None:
            enabled = False
            disable_reason = ICUHUB_GRANT_REQUIRED_DISABLE_REASON
        record = AutomationScheduleRecord(
            action_id=body.action_id,
            target_name=body.target_name,
            cron_expression=body.cron_expression,
            cron_timezone=body.cron_timezone,
            action_kwargs_json=kwargs_json,
            enabled=enabled,
            disable_reason=disable_reason,
            created_by=auth.user_id,
            owner_user_id=owner_id,
            execution_user_id=owner_id,
            modified_by=owner_id,
            icuhub_grant_id=grant_id,
            # Cursor initialization prevents creation dispatch; last_run stays null.
            cron_cursor_at=now,
        )
        record.team_id = auth.team_id  # type: ignore[attr-defined]
        session.add(record)
        record_audit_event(
            session,
            run_id=record.id,
            stage="automation",
            action="schedule_created",
            target=record.target_name,
            user_id=auth.user_id,
            team_id=record.team_id,
            details={
                "action_id": record.action_id,
                "revision": record.revision,
                "enabled": record.enabled,
            },
        )
        await session.commit()
        await session.refresh(record)
    return DataEnvelope(data=_record_to_response(record))


@router.patch(
    "/schedules/{schedule_id}",
    response_model=DataEnvelope[AutomationScheduleResponse],
)
@limiter.limit("30/minute")
async def update_schedule(
    request: Request,
    schedule_id: str,
    body: AutomationScheduleUpdate,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[AutomationScheduleResponse]:
    if body.cron_expression is not None:
        _validate_cron(body.cron_expression)
    if body.cron_timezone is not None:
        _validate_timezone(body.cron_timezone)
    async with async_session_scope() as session:
        await set_transaction_local_identity(
            session,
            user_id=auth.user_id if auth.auth_type == "user" else None,
            team_id=auth.team_id,
        )
        record = (await session.exec(_schedule_query(schedule_id, auth))).first()
        if record is None or record.deleted_at is not None:
            raise HTTPException(status_code=404, detail=f"Schedule '{schedule_id}' not found")
        _require_schedule_manager(record, auth)
        action = _get_registry(request).get_action(record.action_id)
        if action is None:
            raise HTTPException(status_code=422, detail=f"Unknown action: {record.action_id!r}")
        _require_human_security_mutation(action, auth)

        if body.owner_user_id is not None:
            if auth.auth_type != "user" or auth.role != "admin":
                raise HTTPException(status_code=403, detail="Ownership transfer requires a team admin")
            if action.requires_icuhub_grant and body.icuhub_grant_id is None:
                raise HTTPException(status_code=422, detail="New owner grant is required for ownership transfer")
            record.owner_user_id = body.owner_user_id
            record.execution_user_id = body.owner_user_id

        if body.icuhub_grant_id is not None:
            record.icuhub_grant_id = await _validated_schedule_grant(
                session,
                action=action,
                auth=auth,
                grant_id=body.icuhub_grant_id,
                creator_id=record.execution_user_id or record.created_by,
                team_id=record.team_id,
                allow_admin=body.owner_user_id is not None,
            )
        kwargs = (
            body.action_kwargs
            if body.action_kwargs is not None
            else json.loads(record.action_kwargs_json or "{}")
        )
        try:
            kwargs_json = json.dumps(kwargs, sort_keys=True)
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=422, detail="action_kwargs must be JSON-serializable") from exc
        enabling = body.enabled is True or (record.enabled and body.enabled is None)
        await _validate_action_target(
            session,
            action=action,
            target_name=record.target_name,
            action_kwargs=kwargs,
            auth=auth,
            owner_user_id=record.owner_user_id,
            execution_user_id=record.execution_user_id,
            grant_id=record.icuhub_grant_id,
            schedule=record,
            enabling=enabling,
        )
        if body.cron_expression is not None:
            record.cron_expression = body.cron_expression
        if body.cron_timezone is not None:
            record.cron_timezone = body.cron_timezone
        if body.action_kwargs is not None:
            record.action_kwargs_json = kwargs_json
        if body.enabled is not None:
            record.enabled = body.enabled
        if action.requires_icuhub_grant and record.icuhub_grant_id is None and record.enabled:
            record.enabled = False
            record.disable_reason = ICUHUB_GRANT_REQUIRED_DISABLE_REASON
        elif record.enabled:
            record.disable_reason = None
        elif body.enabled is False:
            record.disable_reason = "operator_paused"
        record.revision += 1
        record.modified_by = auth.user_id
        record.updated_at = utc_now()
        session.add(record)
        record_audit_event(
            session,
            run_id=record.id,
            stage="automation",
            action="schedule_updated",
            target=record.target_name,
            user_id=auth.user_id,
            team_id=record.team_id,
            details={
                "revision": record.revision,
                "enabled": record.enabled,
                "owner_user_id": record.owner_user_id,
                "changed_fields": sorted(body.model_fields_set),
            },
        )
        await session.commit()
        await session.refresh(record)
    return DataEnvelope(data=_record_to_response(record))


@router.delete("/schedules/{schedule_id}", status_code=status.HTTP_204_NO_CONTENT)
@limiter.limit("30/minute")
async def delete_schedule(
    request: Request,
    schedule_id: str,
    reason: Annotated[str, Query(min_length=1, max_length=512)] = "operator_delete",
    auth: AuthContext = Depends(require_user_or_api_key),
) -> None:
    async with async_session_scope() as session:
        await set_transaction_local_identity(
            session,
            user_id=auth.user_id if auth.auth_type == "user" else None,
            team_id=auth.team_id,
        )
        record = (await session.exec(_schedule_query(schedule_id, auth))).first()
        if record is None:
            raise HTTPException(status_code=404, detail=f"Schedule '{schedule_id}' not found")
        action = _get_registry(request).get_action(record.action_id)
        if action is None:
            raise HTTPException(status_code=422, detail="Unknown automation action")
        _require_human_security_mutation(action, auth)
        _require_schedule_manager(record, auth)
        if record.deleted_at is None:
            now = utc_now()
            record.enabled = False
            record.disable_reason = "deleted"
            record.deleted_at = now
            record.deleted_by = auth.user_id
            record.deleted_reason = reason
            record.modified_by = auth.user_id
            record.revision += 1
            record.updated_at = now
            session.add(record)
            record_audit_event(
                session,
                run_id=record.id,
                stage="automation",
                action="schedule_tombstoned",
                target=record.target_name,
                user_id=auth.user_id,
                team_id=record.team_id,
                details={"revision": record.revision, "reason": reason},
            )
            await session.commit()


@router.get(
    "/schedules/{schedule_id}/runs",
    response_model=DataEnvelope[list[AutomationRunResponse]],
)
@limiter.limit("60/minute")
async def list_schedule_runs(
    request: Request,
    schedule_id: str,
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[list[AutomationRunResponse]]:
    async with async_session_scope() as session:
        schedule = (await session.exec(_schedule_query(schedule_id, auth))).first()
        if schedule is None:
            raise HTTPException(status_code=404, detail=f"Schedule '{schedule_id}' not found")
        stmt = (
            select(AutomationRunRecord)
            .where(AutomationRunRecord.schedule_id == schedule_id)
            .where(AutomationRunRecord.team_id == schedule.team_id)
            .order_by(AutomationRunRecord.occurrence_at.desc())  # type: ignore[attr-defined]
            .offset(offset)
            .limit(limit)
        )
        rows = (await session.exec(stmt)).all()
        count = int(
            (await session.exec(
                select(func.count()).select_from(AutomationRunRecord).where(
                    AutomationRunRecord.schedule_id == schedule_id,
                    AutomationRunRecord.team_id == schedule.team_id,
                )
            )).one()
        )
    return DataEnvelope(
        data=[_run_to_response(row) for row in rows],
        meta=PaginatedMeta(total=count, offset=offset, limit=limit).model_dump(),
    )


@router.get("/export", response_model=DataEnvelope[AutomationExportResponse])
@limiter.limit("10/minute")
async def export_automation(
    request: Request,
    team_id: str | None = Query(default=None),
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[AutomationExportResponse]:
    if auth.auth_type != "user" or auth.role != "admin":
        raise HTTPException(status_code=403, detail="Team-admin human authentication is required")
    effective_team = auth.team_id or team_id
    if effective_team is None:
        raise HTTPException(status_code=422, detail="team_id is required for platform-admin export")
    if auth.team_id is not None and team_id not in (None, auth.team_id):
        raise HTTPException(status_code=403, detail="Cross-team export is denied")
    async with async_session_scope() as session:
        schedules = (
            await session.exec(
                select(AutomationScheduleRecord)
                .where(AutomationScheduleRecord.team_id == effective_team)
                .order_by(AutomationScheduleRecord.created_at)  # type: ignore[arg-type]
            )
        ).all()
        runs = (
            await session.exec(
                select(AutomationRunRecord)
                .where(AutomationRunRecord.team_id == effective_team)
                .order_by(AutomationRunRecord.occurrence_at)  # type: ignore[arg-type]
            )
        ).all()
        exported_at = utc_now()
        schedule_actions = {schedule.id: schedule.action_id for schedule in schedules}
        ids_by_action: dict[str, set[str]] = {}
        for run in runs:
            if run.linked_assessment_id:
                ids_by_action.setdefault(schedule_actions[run.schedule_id], set()).add(
                    run.linked_assessment_id
                )
        assessments: list[AutomationExportAssessmentResponse] = []
        registry = _get_registry(request)
        for action_id, assessment_ids in sorted(ids_by_action.items()):
            exporter = registry.require_action(action_id).export_assessments
            if exporter is None:
                raise HTTPException(
                    status_code=503,
                    detail=f"Assessment provenance exporter is unavailable for {action_id}",
                )
            entries = await exporter(
                session=session,
                team_id=effective_team,
                assessment_ids=sorted(assessment_ids),
            )
            parsed = [AutomationExportAssessmentResponse.model_validate(entry) for entry in entries]
            if {entry.assessment_id for entry in parsed} != assessment_ids:
                raise HTTPException(
                    status_code=503,
                    detail="Assessment provenance exporter did not cover every exact link",
                )
            assessments.extend(parsed)
        assessments.sort(key=lambda entry: entry.assessment_id)
        module_governance: dict[str, AutomationModuleGovernanceExport] = {}
        for action in registry.list_actions():
            if action.export_governance is None:
                continue
            entries = await action.export_governance(
                session=session,
                team_id=effective_team,
            )
            try:
                module_governance[action.action_id] = (
                    AutomationModuleGovernanceExport.model_validate(entries)
                )
            except (ValidationError, TypeError, ValueError) as exc:
                raise HTTPException(
                    status_code=503,
                    detail="Module governance exporter returned an invalid payload",
                ) from exc
        record_audit_event(
            session,
            run_id=effective_team,
            stage="automation",
            action="control_plane_exported",
            user_id=auth.user_id,
            team_id=effective_team,
            details={
                "schema_version": "aila.automation.export.v1",
                "schedule_count": len(schedules),
                "run_count": len(runs),
                "assessment_count": len(assessments),
                "governance_action_count": len(module_governance),
            },
        )
        await session.commit()
    payload = AutomationExportResponse(
        team_id=effective_team,
        exported_at=exported_at.isoformat(),
        schedules=[
            AutomationExportScheduleResponse(
                **_record_to_response(row).model_dump(exclude={"action_kwargs"})
            )
            for row in schedules
        ],
        runs=[_run_to_response(row) for row in runs],
        assessments=assessments,
        module_governance=module_governance,
    )
    return DataEnvelope(data=payload)


@router.get("/actions", response_model=DataEnvelope[list[AutomationActionResponse]])
@limiter.limit("60/minute")
async def list_actions(
    request: Request,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[list[AutomationActionResponse]]:
    """Project the live registered action descriptors into the public catalog."""
    del auth
    actions = _get_registry(request).list_actions()
    return DataEnvelope(
        data=[
            AutomationActionResponse(
                action_id=action.action_id,
                description=action.description,
                module_id=action.module_id,
                target_kind=action.target_kind,
                param_schema=action.param_schema,
                requires_icuhub_grant=action.requires_icuhub_grant,
            )
            for action in actions
        ]
    )
