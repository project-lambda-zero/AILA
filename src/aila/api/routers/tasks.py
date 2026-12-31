"""Tasks router for AILA REST API.

Exposes the task queue lifecycle surface:
- GET  /tasks                    -- list tasks (scoped to user's group_id)
- GET  /tasks/{task_id}          -- get single task (scoped)
- POST /tasks/{task_id}/cancel   -- cancel a non-terminal task
- POST /tasks/{task_id}/resume   -- resume a PAUSED task (MOD-09/D-11)
- GET  /tasks/{task_id}/events   -- SSE stream from Redis Streams (TASK-08/09)
- GET  /tasks/{task_id}/result   -- durable JSON result of a task (404 until stored)
- GET  /tasks/{task_id}/artifact -- durable PDF artifact of a task (404 until stored)
- GET  /tasks/queue-depth        -- admin: task counts by status (OPS-04)
- POST /tasks/drain              -- admin: pause new submissions (OPS-05)
- POST /tasks/requeue-failed     -- admin: requeue recent failures (OPS-05)

All endpoints require authentication (Bearer JWT).
List/get queries are scoped by group_id unless the caller is admin (D-22/MOD-13).

SSE endpoint:
1. Verifies the caller has access to the task (same scoping as get endpoint)
2. If Redis is configured: replays all events from last_id param via catchup(),
   then streams new events via stream_events() (D-17/TASK-09 late-connect)
3. If Redis is not configured: returns a single informational SSE event and closes

Ownership: Platform API layer -- not module-specific.
"""

from __future__ import annotations

import json
import logging
from collections.abc import AsyncGenerator
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import FileResponse, StreamingResponse
from sqlmodel import select

from aila.api.auth import AuthContext, require_user_or_api_key
from aila.api.constants import (
    AUDIT_ACTION_TASK_CANCEL,
    AUDIT_ACTION_TASK_RESUME,
    AUDIT_STAGE_TASK,
    MEDIA_TYPE_SSE,
    MODULE_ID_PLATFORM,
    ROLE_ADMIN,
)
from aila.api.limiter import limiter
from aila.api.metrics import ACTIVE_SSE
from aila.api.schemas.envelope import DataEnvelope, PaginatedMeta
from aila.api.schemas.tasks import (
    DrainQueueResponse,
    TaskActionResponse,
    TaskResponse,
    TaskResumeRequest,
)
from aila.api.schemas.transitions import TransitionView
from aila.api.sse_authorization import authorized_sse_frames
from aila.config import get_settings
from aila.platform.contracts import JsonObject
from aila.platform.contracts.audit import AUDIT_STATUS_COMPLETED
from aila.platform.modules.protocol import TaskControlContext
from aila.platform.services.audit import record_audit_event
from aila.platform.services.redis_pool import pool_available
from aila.platform.services.runtime import run_blocking_io
from aila.platform.tasks.artifacts import (
    TASK_ARTIFACT_SCOPE,
    TASK_PDF_ARTIFACT_TYPE,
    TASK_RESULT_ARTIFACT_TYPE,
)
from aila.platform.tasks.models import TaskRecord, TaskStatus
from aila.platform.tasks.storage import TaskRepository
from aila.storage.database import async_session_scope
from aila.storage.db_models import (
    ArtifactRecord,
    ReportArtifactRecord,
    WorkflowStateCursor,
    WorkflowStateTransition,
)

__all__ = ["router"]

_log = logging.getLogger(__name__)
_TRANSITIONS_LIMIT = 500  # safety cap -- prevents unbounded reads on high-retry runs

router = APIRouter(
    prefix="/tasks",
    tags=["tasks"],
    dependencies=[Depends(require_user_or_api_key)],
)


def _available_pdf_task_ids(rows: list[tuple[str, str]]) -> set[str]:
    """Return only task ids whose PDF passes the same confinement check as download."""
    return {
        task_id
        for task_id, stored_path in rows
        if _confined_task_pdf_path(stored_path) is not None
    }


async def _task_output_availability(
    session: Any,
    task_ids: list[str],
) -> dict[str, tuple[bool, bool, bool]]:
    """Bulk-load checkpoint, durable result, and PDF availability for a task page."""
    if not task_ids:
        return {}
    checkpoint_ids = set(
        (
            await session.exec(
                select(WorkflowStateCursor.run_id).where(
                    WorkflowStateCursor.run_id.in_(task_ids)  # type: ignore[union-attr]
                )
            )
        ).all()
    )
    result_rows = (
        await session.exec(
            select(ArtifactRecord.run_id).where(
                ArtifactRecord.run_id.in_(task_ids),  # type: ignore[union-attr]
                ArtifactRecord.scope == TASK_ARTIFACT_SCOPE,
                ArtifactRecord.artifact_type == TASK_RESULT_ARTIFACT_TYPE,
            )
        )
    ).all()
    result_ids = {task_id for task_id in result_rows if task_id is not None}
    pdf_rows = [
        (task_id, stored_path)
        for task_id, stored_path in (
            await session.exec(
                select(ReportArtifactRecord.run_id, ReportArtifactRecord.path).where(
                    ReportArtifactRecord.run_id.in_(task_ids),  # type: ignore[union-attr]
                    ReportArtifactRecord.scope == TASK_ARTIFACT_SCOPE,
                    ReportArtifactRecord.artifact_type == TASK_PDF_ARTIFACT_TYPE,
                )
            )
        ).all()
    ]
    pdf_ids = (
        await run_blocking_io(_available_pdf_task_ids, pdf_rows)
        if pdf_rows
        else set()
    )
    return {
        task_id: (
            task_id in checkpoint_ids,
            task_id in result_ids,
            task_id in pdf_ids,
        )
        for task_id in task_ids
    }


def _record_to_response(
    record: TaskRecord,
    *,
    has_checkpoint: bool,
    has_result: bool,
    has_artifact: bool,
) -> TaskResponse:
    return TaskResponse(
        task_id=record.id,
        track=record.track,
        status=record.status,
        user_id=record.user_id,
        owner_user_id=record.owner_user_id,
        execution_user_id=record.execution_user_id,
        icuhub_grant_id=record.icuhub_grant_id,
        group_id=record.group_id,
        fn_path=record.fn_path,
        fn_module=record.fn_module,
        created_at=record.created_at,
        started_at=record.started_at,
        completed_at=record.completed_at,
        heartbeat_at=record.heartbeat_at,
        error=record.error,
        has_checkpoint=has_checkpoint,
        has_result=has_result,
        has_artifact=has_artifact,
    )


@router.get(
    "",
    response_model=DataEnvelope[list[TaskResponse]],
    summary="List tasks visible to the authenticated user",
)
async def list_tasks(
    track: str | None = Query(default=None, description="Filter by task track"),
    task_status: str | None = Query(default=None, alias="status", description="Filter by status"),
    limit: int = Query(
        default=TaskRepository.LIST_PAGE_SIZE,
        ge=1,
        le=TaskRepository.LIST_PAGE_MAX,
        description="Page size (#40-6: bounded to keep the API from full-table scans)",
    ),
    offset: int = Query(
        default=0,
        ge=0,
        description="Row offset for pagination",
    ),
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[list[TaskResponse]]:
    """Return one bounded page and the unpaginated matching-task total.

    Admin role sees all tasks. Other roles see only tasks in their group_id.
    Optional track and status query parameters narrow both queries identically.
    """

    async def _query() -> tuple[
        list[TaskRecord], int, dict[str, tuple[bool, bool, bool]]
    ]:
        async with async_session_scope() as session:
            records = await TaskRepository.list_for_user(
                session,
                auth,
                track=track,
                status=task_status,
                limit=limit,
                offset=offset,
            )
            total = await TaskRepository.count_for_user(
                session,
                auth,
                track=track,
                status=task_status,
            )
            availability = await _task_output_availability(
                session, [record.id for record in records]
            )
            return records, total, availability

    records, total, availability = await _query()
    page: list[TaskResponse] = []
    for record in records:
        has_checkpoint, has_result, has_artifact = availability[record.id]
        page.append(
            _record_to_response(
                record,
                has_checkpoint=has_checkpoint,
                has_result=has_result,
                has_artifact=has_artifact,
            )
        )
    meta = PaginatedMeta(total=total, offset=offset, limit=limit).model_dump()
    return DataEnvelope(data=page, meta=meta)


# ---- Admin queue management helpers (OPS-04/OPS-05) ----


async def _require_platform_admin(
    ctx: AuthContext = Depends(require_user_or_api_key),
) -> AuthContext:
    """#433: queue depth, drain, and requeue act on the task queue every team
    shares, so a permanent team admin is refused; explicit platform-admin
    identity may run them, matching admin_dead_letter."""
    if ctx.role != ROLE_ADMIN:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Requires '{ROLE_ADMIN}' role; current role: '{ctx.role}'",
        )
    if not ctx.is_platform_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Task queue administration requires a platform administrator without a team scope.",
        )
    return ctx


def _get_task_queue(request: Request):  # type: ignore[return]
    """Get the platform TaskQueue from app state.

    Used by admin queue management endpoints. Falls back to a minimal
    TaskQueue instance if the platform is not initialized.
    """
    from aila.platform.tasks.queue import TaskQueue

    platform = getattr(request.app.state, "platform", None)
    if platform is not None:
        tq = getattr(platform, "task_queue", None)
        if tq is not None:
            return tq
    # Fallback: create a lightweight TaskQueue for admin-only operations
    # (depth/drain/requeue don't need config_registry or module_id). We use
    # the canonical MODULE_ID_PLATFORM constant instead of the literal so
    # grep-based audits can trace every platform-scoped enqueue path (D-06 /
    # BE-G from Phase 176a). This helper does NOT create user-visible tasks;
    # those go through module-specific submit paths with real module_ids.
    return TaskQueue(config_registry=None, module_id=MODULE_ID_PLATFORM)  # type: ignore[arg-type]


@router.get(
    "/queue-depth",
    response_model=DataEnvelope[dict[str, int]],
    summary="Get queue depth by status",
)
@limiter.limit("10/minute")
async def get_queue_depth(
    request: Request,
    auth: AuthContext = Depends(_require_platform_admin),
) -> DataEnvelope[dict[str, int]]:
    """Return task counts grouped by status. God-tier admin only."""
    queue = _get_task_queue(request)
    depth = await queue.depth()
    return DataEnvelope(data=depth)


@router.post(
    "/drain",
    response_model=DataEnvelope[DrainQueueResponse],
    summary="Drain queue - stop new submissions",
)
@limiter.limit("5/minute")
async def drain_queue(
    request: Request,
    auth: AuthContext = Depends(_require_platform_admin),
) -> DataEnvelope[DrainQueueResponse]:
    """Reject new task submissions from every caller until undrained; return
    the queued task count. God-tier admin only."""
    queue = _get_task_queue(request)
    pending = await queue.drain()
    return DataEnvelope(data=DrainQueueResponse(pending=pending, draining=True))


@router.post(
    "/undrain",
    response_model=DataEnvelope[DrainQueueResponse],
    summary="Lift a drain - accept new submissions again",
)
@limiter.limit("5/minute")
async def undrain_queue(
    request: Request,
    auth: AuthContext = Depends(_require_platform_admin),
) -> DataEnvelope[DrainQueueResponse]:
    """Accept new task submissions again and return the queued task count. God-tier admin only."""
    queue = _get_task_queue(request)
    pending = await queue.undrain()
    return DataEnvelope(data=DrainQueueResponse(pending=pending, draining=False))


@router.post(
    "/requeue-failed",
    response_model=DataEnvelope[dict[str, int]],
    summary="Requeue recently failed tasks",
)
@limiter.limit("5/minute")
async def requeue_failed_tasks(
    request: Request,
    auth: AuthContext = Depends(_require_platform_admin),
    max_age_hours: int = Query(default=24, ge=1, le=168),
) -> DataEnvelope[dict[str, int]]:
    """Requeue tasks that failed within max_age_hours. God-tier admin only."""
    queue = _get_task_queue(request)
    count = await queue.requeue_failed(max_age_hours=max_age_hours)
    return DataEnvelope(data={"requeued": count})


# ---- Per-task endpoints (must be after static paths to avoid route conflicts) ----


def _task_kwargs(record: TaskRecord) -> JsonObject:
    """Decode task kwargs for module policies without exposing payload contents."""
    try:
        kwargs = json.loads(record.kwargs_json)
    except (TypeError, ValueError) as exc:
        _log.warning(
            "Ignoring malformed task kwargs during cancellation; task_id=%s error=%s",
            record.id,
            type(exc).__name__,
        )
        return {}
    if isinstance(kwargs, dict):
        return kwargs
    _log.warning(
        "Ignoring non-object task kwargs during cancellation; task_id=%s payload_type=%s",
        record.id,
        type(kwargs).__name__,
    )
    return {}


def _external_cancel_detail(request: Request, task_id: str, record: TaskRecord) -> str | None:
    """Return the operator detail when the task's module handles cancellation outside the generic path."""
    platform = getattr(request.app.state, "platform", None)
    if platform is None:
        return None
    policy = platform.runtime.module_registry.task_control_policy_for(record.fn_module)
    if policy is None:
        return None
    context = TaskControlContext(
        task_id=task_id,
        fn_path=record.fn_path,
        fn_module=record.fn_module,
        track=record.track,
        kwargs=_task_kwargs(record),
    )
    result = policy.resolve_cancellation(context)
    return None if result is None else result.detail


@router.get(
    "/{task_id}",
    response_model=DataEnvelope[TaskResponse],
    summary="Get a single task by ID",
)
async def get_task(
    task_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[TaskResponse]:
    """Return a single task visible to the authenticated user.

    Raises 404 if the task does not exist or is not accessible to the caller.
    """

    async def _fetch() -> tuple[TaskRecord | None, tuple[bool, bool, bool]]:
        async with async_session_scope() as session:
            record = await TaskRepository.get_for_user(session, task_id, auth)
            if record is None:
                return None, (False, False, False)
            availability = await _task_output_availability(session, [task_id])
            return record, availability[task_id]

    record, (has_checkpoint, has_result, has_artifact) = await _fetch()
    if record is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Task {task_id!r} not found or not accessible -- verify the task_id via GET /tasks",
        )
    return DataEnvelope(
        data=_record_to_response(
            record,
            has_checkpoint=has_checkpoint,
            has_result=has_result,
            has_artifact=has_artifact,
        )
    )


@router.post(
    "/{task_id}/cancel",
    response_model=DataEnvelope[TaskActionResponse],
    summary="Cancel a non-terminal task",
)
@limiter.limit("60/minute")
async def cancel_task(
    request: Request,
    task_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[TaskActionResponse]:
    """Mark a non-terminal task as CANCELLED.

    Returns 409 Conflict if the task is already in a terminal state
    (done, failed, cancelled) or 404 if not found / not accessible.
    """

    async def _fetch() -> TaskRecord | None:
        async with async_session_scope() as session:
            return await TaskRepository.get_for_user(session, task_id, auth)

    # A module may declare its tasks cancellable only through its own surface; the
    # registered policy decides. Tasks of unregistered modules keep default cancellation.
    record = await _fetch()
    if record is not None:
        external_detail = _external_cancel_detail(request, task_id, record)
        if external_detail is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=external_detail,
            )

    async def _cancel() -> bool:
        # #63: set_cancelled no longer commits its own session -- the caller
        # owns the transaction and commits atomically. The ARQ in-progress
        # key drop is deferred to finalize_cancel_side_effects, called after
        # commit so a rolled-back commit cannot orphan the worker slot.
        async with async_session_scope() as session:
            transitioned = await TaskRepository.set_cancelled(
                session, task_id, auth,
            )
            if transitioned:
                await session.commit()
            return transitioned

    updated = await _cancel()
    if updated:
        await TaskRepository.finalize_cancel_side_effects(task_id)
    if not updated:
        # Distinguish 404 (not found/accessible) from 409 (already terminal)
        async def _exists() -> bool:
            async with async_session_scope() as session:
                return await TaskRepository.get_for_user(session, task_id, auth) is not None

        exists = await _exists()
        if not exists:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Task {task_id!r} not found or not accessible -- verify the task_id via GET /tasks",
            )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Task {task_id!r} is already in a terminal state (done/failed/cancelled) -- only non-terminal tasks can be cancelled",
        )

    async def _audit_cancel() -> None:
        async with async_session_scope() as session:
            record_audit_event(
                session,
                run_id=task_id,
                stage=AUDIT_STAGE_TASK,
                action=AUDIT_ACTION_TASK_CANCEL,
                status=AUDIT_STATUS_COMPLETED,
                target=task_id,
                user_id=auth.user_id,
                team_id=auth.team_id,
            )
            await session.commit()

    await _audit_cancel()

    return DataEnvelope(
        data=TaskActionResponse(task_id=task_id, status=TaskStatus.CANCELLED)
    )


@router.post(
    "/{task_id}/resume",
    response_model=DataEnvelope[TaskActionResponse],
    summary="Resume a paused task (MOD-09)",
)
@limiter.limit("60/minute")
async def resume_task(
    request: Request,
    task_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
    body: TaskResumeRequest | None = None,
) -> DataEnvelope[TaskActionResponse]:
    """Transition a PAUSED task back to QUEUED (MOD-09/D-11).

    Returns 409 Conflict if the task is not in PAUSED state.
    Returns 404 if not found or not accessible.
    """

    async def _resume() -> bool:
        async with async_session_scope() as session:
            return await TaskRepository.set_queued_from_paused(
                session,
                task_id,
                auth,
                icuhub_grant_id=body.icuhub_grant_id if body is not None else None,
            )

    from aila.platform.services.icuhub import IcuHubPrincipalError

    try:
        updated = await _resume()
    except IcuHubPrincipalError as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                f"{type(exc).__name__}: personal resume requires the "
                "resumer's own active ICUHUB grant"
            ),
        ) from exc
    if not updated:
        async def _exists() -> bool:
            async with async_session_scope() as session:
                return await TaskRepository.get_for_user(session, task_id, auth) is not None

        exists = await _exists()
        if not exists:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Task {task_id!r} not found or not accessible -- verify the task_id via GET /tasks",
            )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Task {task_id!r} is not in PAUSED state -- only paused tasks can be resumed via POST /tasks/{{task_id}}/resume",
        )

    async def _audit_resume() -> None:
        async with async_session_scope() as session:
            record_audit_event(
                session,
                run_id=task_id,
                stage=AUDIT_STAGE_TASK,
                action=AUDIT_ACTION_TASK_RESUME,
                status=AUDIT_STATUS_COMPLETED,
                target=task_id,
                user_id=auth.user_id,
                team_id=auth.team_id,
            )
            await session.commit()

    await _audit_resume()

    return DataEnvelope(
        data=TaskActionResponse(task_id=task_id, status=TaskStatus.QUEUED)
    )


@router.get(
    "/{task_id}/transitions",
    response_model=DataEnvelope[list[TransitionView]],
    summary="List workflow state transitions for a task (Phase 181)",
)
@limiter.limit("60/minute")
async def list_task_transitions(
    request: Request,
    task_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[list[TransitionView]]:
    """Return all workflow state transition audit rows for a task.

    Verifies the caller has access to the task (same scoping as GET /tasks/{id}).
    Returns an empty list for non-workflow tasks -- never a 404.
    Results are ordered by seq ascending (oldest first).
    """
    del request  # required by rate-limiter signature
    async with async_session_scope() as session:
        record = await TaskRepository.get_for_user(session, task_id, auth)
        if record is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Task {task_id!r} not found or not accessible -- verify the task_id via GET /tasks",
            )
        rows = (
            await session.exec(
                select(WorkflowStateTransition)
                .where(WorkflowStateTransition.run_id == task_id)
                .order_by(WorkflowStateTransition.seq)
                .limit(_TRANSITIONS_LIMIT)
            )
        ).all()

    _log.info(
        "transitions.read task_id=%s user_id=%s rows=%d",
        task_id, auth.user_id, len(rows),
    )
    return DataEnvelope(data=[TransitionView.from_model(r) for r in rows])


def _confined_task_pdf_path(stored_path: str) -> Path | None:
    """Resolve an available task PDF, rejecting paths outside report_dir.

    Symlinks are resolved before the containment check, so a link that points
    outside the report directory is refused the same way as a traversal path.
    """
    try:
        root = get_settings().report_dir.resolve()
        candidate = Path(stored_path).resolve()
        available = candidate.parent == root and candidate.is_file()
    except (OSError, RuntimeError) as exc:
        _log.warning(
            "task PDF path rejected stored_path=%r error=%s: %s",
            stored_path,
            type(exc).__name__,
            exc,
        )
        return None
    return candidate if available else None


@router.get(
    "/{task_id}/result",
    response_model=DataEnvelope[dict[str, Any]],
    summary="Return the durable JSON result of a task",
)
@limiter.limit("60/minute")
async def get_task_result(
    request: Request,
    task_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[dict[str, Any]]:
    """Return the JSON result stored for a task.

    Authorization follows GET /tasks/{id}. Returns 404 when the task is not
    visible to the caller or no result has been stored for it.
    """
    del request  # required by rate-limiter signature
    async with async_session_scope() as session:
        record = await TaskRepository.get_for_user(session, task_id, auth)
        if record is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Task {task_id!r} not found or not accessible -- verify the task_id via GET /tasks",
            )
        artifact = (
            await session.exec(
                select(ArtifactRecord).where(
                    ArtifactRecord.run_id == task_id,
                    ArtifactRecord.scope == TASK_ARTIFACT_SCOPE,
                    ArtifactRecord.artifact_type == TASK_RESULT_ARTIFACT_TYPE,
                )
            )
        ).first()
    if artifact is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"No result has been stored for task {task_id!r}.",
        )
    return DataEnvelope(data=json.loads(artifact.body))


@router.get(
    "/{task_id}/artifact",
    response_class=FileResponse,
    summary="Download the durable PDF artifact of a task",
)
@limiter.limit("60/minute")
async def get_task_artifact(
    request: Request,
    task_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> FileResponse:
    """Stream the PDF stored for a task.

    Authorization follows GET /tasks/{id}. Returns 404 until both the artifact
    row and its file exist, and whenever the stored path is not confined to
    the configured report directory.
    """
    del request  # required by rate-limiter signature
    async with async_session_scope() as session:
        record = await TaskRepository.get_for_user(session, task_id, auth)
        if record is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Task {task_id!r} not found or not accessible -- verify the task_id via GET /tasks",
            )
        artifact = (
            await session.exec(
                select(ReportArtifactRecord).where(
                    ReportArtifactRecord.run_id == task_id,
                    ReportArtifactRecord.scope == TASK_ARTIFACT_SCOPE,
                    ReportArtifactRecord.artifact_type == TASK_PDF_ARTIFACT_TYPE,
                )
            )
        ).first()
    if artifact is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"No PDF artifact has been stored for task {task_id!r}.",
        )
    pdf_path = await run_blocking_io(_confined_task_pdf_path, artifact.path)
    if pdf_path is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Task artifact file is not available.",
        )
    return FileResponse(pdf_path, media_type="application/pdf")


@router.get(
    "/{task_id}/events",
    summary="Stream task progress events via SSE (TASK-08/09)",
    response_class=StreamingResponse,
    responses={
        200: {
            "description": "SSE event stream with task progress updates",
            "content": {
                "text/event-stream": {
                    "schema": {
                        "type": "string",
                        "description": (
                            "Server-Sent Events stream. Each `data:` line contains JSON "
                            "with keys: stage (str), message (str), percent (int|null), "
                            "timestamp (str ISO-8601). Progress frames also carry an "
                            "`id:` line with their Redis stream id; pass the last one "
                            "back as `last_id` to resume without duplicates."
                        ),
                    },
                },
            },
        },
    },
)
async def stream_task_events(
    task_id: str,
    request: Request,
    last_id: str | None = Query(
        default=None,
        description=(
            "Redis Stream ID to resume after. Overrides the Last-Event-ID header when given; "
            "omit both to replay all events ('0')."
        ),
    ),
    auth: AuthContext = Depends(require_user_or_api_key),
) -> StreamingResponse:
    """Stream task progress events using Server-Sent Events.

    Verifies the caller has access to the task, then:
    1. Replays all events after the resume cursor via catchup() (late-connect replay)
    2. Streams new events via stream_events() (blocking generator, 30s ping keepalive)

    The resume cursor is the ``last_id`` query argument when supplied, else the
    ``Last-Event-ID`` header, else ``'0'`` (see ``resolve_stream_cursor``).

    If Redis is not configured, returns a single informational SSE message.

    Returns text/event-stream response for use with EventSource API.
    """
    from aila.api.sse_cursor import resolve_stream_cursor
    from aila.api.sse_gate import enforce_sse_cap

    # #60 global SSE ceiling: refuse new streams when ACTIVE_SSE is at
    # or above the configured cap. Runs before the DB fetch so a runaway
    # reconnect burst does not pay any DB cost either.
    enforce_sse_cap()
    cursor = resolve_stream_cursor(last_id, request.headers.get("last-event-id"))

    async def _task_visible(current_auth: AuthContext) -> bool:
        async with async_session_scope() as session:
            return await TaskRepository.get_for_user(session, task_id, current_auth) is not None

    # Verify task exists and is accessible before opening the stream.
    if not await _task_visible(auth):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Task {task_id!r} not found or not accessible -- verify the task_id via GET /tasks",
        )

    if not pool_available():
        async def _no_redis_generator() -> AsyncGenerator[str, None]:
            msg = json.dumps({"message": "Redis not configured -- no progress stream available"})
            yield f"data: {msg}\n\n"

        return StreamingResponse(
            _no_redis_generator(),
            media_type=MEDIA_TYPE_SSE,
            headers={
                "Cache-Control": "no-cache",
                "X-Accel-Buffering": "no",
            },
        )

    _terminal_statuses = frozenset({TaskStatus.DONE, TaskStatus.FAILED, TaskStatus.CANCELLED})

    async def _check_terminal(tid: str) -> str | None:
        """Return the task status if terminal, else None."""
        async with async_session_scope() as session:
            task = (await session.exec(select(TaskRecord).where(TaskRecord.id == tid))).first()
            if task and task.status in _terminal_statuses:
                return task.status
        return None

    async def _sse_generator() -> AsyncGenerator[str, None]:
        from aila.platform.tasks.progress import ProgressStream

        # 60-6: ACTIVE_SSE gauge tracks live SSE connections. The try/finally
        # guarantees .dec() runs on every exit path including client
        # disconnect (StreamingResponse cancels the async generator, which
        # runs finally cleanup) and exceptions raised mid-stream.
        ACTIVE_SSE.inc()
        try:
            stream = ProgressStream()

            # Replay all events after last_id (late-connect catchup, D-17/TASK-09).
            # Each progress frame carries its Redis stream id on an ``id:``
            # line so a reconnecting client resumes with ``last_id`` and the
            # live read starts after the newest replayed id (no duplicates).
            resume_from = cursor
            try:
                catchup_events = await stream.catchup(task_id, cursor)
                for event_id, event in catchup_events:
                    yield f"id: {event_id}\ndata: {json.dumps(event)}\n\n"
                    resume_from = event_id
            except Exception as exc:
                _log.warning("SSE catchup failed for task %s: %s", task_id, exc)

            # Check if task already terminal after catchup
            terminal = await _check_terminal(task_id)
            if terminal:
                yield f"event: done\ndata: {json.dumps({'status': terminal})}\n\n"
                return

            # Stream live events via ProgressStream.stream_events() async API
            async for event_id, event in stream.stream_events(task_id, resume_from):
                # 60-4: end the generator promptly when the client hangs up
                # so the server does not hold a Redis connection + coroutine
                # per zombie client until the next XREAD tick (up to 30 s).
                if await request.is_disconnected():
                    return
                id_line = f"id: {event_id}\n" if event_id is not None else ""
                yield f"{id_line}data: {json.dumps(event)}\n\n"
                # After each ping, check for terminal state (OPS-02)
                if event.get("type") == "ping":
                    terminal = await _check_terminal(task_id)
                    if terminal:
                        yield f"event: done\ndata: {json.dumps({'status': terminal})}\n\n"
                        return
        finally:
            ACTIVE_SSE.dec()

    return StreamingResponse(
        authorized_sse_frames(
            _sse_generator(),
            request=request,
            auth=auth,
            resource_check=_task_visible,
        ),
        media_type=MEDIA_TYPE_SSE,
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )

