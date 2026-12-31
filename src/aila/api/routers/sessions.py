"""Conversation sessions, durable chat turns, attachments, and operations.

Message submission transactionally persists a user turn and hands opaque JSON
identity to the dedicated ARQ sessions worker. The authenticated event route
replays durable outbox state; disconnects never own or cancel execution.
Safe operation reads return truthful results; writes persist exact proposals.
Confirmation claims rows atomically before invoking through OperationService.
"""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import math
from collections.abc import AsyncGenerator, Mapping, Sequence
from typing import Any
from urllib.parse import quote
from uuid import uuid4

import sqlalchemy.exc
from fastapi import APIRouter, Body, Depends, File, Header, HTTPException, Query, Request, Response, UploadFile, status
from fastapi.responses import JSONResponse, StreamingResponse
from sqlmodel.ext.asyncio.session import AsyncSession

from aila.api.auth import AuthContext, require_user_or_api_key
from aila.api.constants import (
    AUDIT_ACTION_SESSION_CREATE,
    AUDIT_ACTION_SESSION_MESSAGE,
    AUDIT_STAGE_SESSION,
    MEDIA_TYPE_SSE,
)
from aila.api.events import emit_platform_event, notify_stream_revalidation
from aila.api.limiter import limiter
from aila.api.schemas.envelope import DataEnvelope
from aila.api.schemas.sessions import (
    OperationConfirmationRequest,
    OperationInvocationRequest,
    OperationInvocationResponse,
    SessionAttachmentChunkPageResponse,
    SessionAttachmentChunkResponse,
    SessionAttachmentExport,
    SessionAttachmentMetadata,
    SessionAttachmentRemoveResponse,
    SessionBranchSelectionResponse,
    SessionCreateRequest,
    SessionEventResponse,
    SessionExportResponse,
    SessionListResponse,
    SessionMessageRequest,
    SessionMessageResponse,
    SessionMessagesResponse,
    SessionOperationAction,
    SessionQuestionAnswerRequest,
    SessionQuestionDeclineRequest,
    SessionQuestionSettlementResponse,
    SessionQuestionState,
    SessionResponse,
    SessionSummary,
    SessionTurnAlternative,
    SessionTurnAlternativesResponse,
    SessionTurnCancelRequest,
    SessionTurnEditRequest,
    SessionTurnEventsResponse,
    SessionTurnState,
    SessionTurnStatusResponse,
    SessionTurnSubmissionResponse,
    SessionUpdateRequest,
)
from aila.api.sse_authorization import authorized_sse_frames
from aila.platform.contracts import utc_now
from aila.platform.contracts.audit import AUDIT_STATUS_COMPLETED
from aila.platform.events.replay import (
    InvalidEventCursorError,
    parse_last_event_id,
    stream_campaign_events,
)
from aila.platform.operations import build_operation_service
from aila.platform.operations.errors import EXPECTED_INVOCATION_ERRORS
from aila.platform.operations.models import (
    OperationContext,
    OperationError,
    OperationProposal,
    OperationResult,
)
from aila.platform.services.audit import record_audit_event
from aila.platform.services.icuhub import (
    IcuHubPrincipalError,
    bind_icuhub_principal,
    resolve_icuhub_principal,
)
from aila.platform.sessions.attachments import (
    AttachmentNotFoundError,
    AttachmentStateError,
    SessionAttachmentService,
    attachment_public_metadata,
    attachment_storage_root,
)
from aila.platform.sessions.documents import DocumentError, DocumentLimitError
from aila.platform.sessions.events import (
    append_session_record_event,
    read_session_events,
    session_event_stream_id,
)
from aila.platform.sessions.service import (
    ActiveTurnConflictError,
    IdempotencyConflictError,
    InvalidTurnStateError,
    QuestionNotFoundError,
    QuestionSettlementConflictError,
    SessionNotFoundError,
    StaleTurnAttemptError,
    TurnNotFoundError,
    TurnSnapshot,
    active_turn,
    bind_turn_task,
    get_turn,
    latest_turn,
    list_alternatives,
    request_cancellation,
    select_branch,
    session_cleanup_metadata,
    settle_question,
    submit_alternative,
    submit_turn,
    turn_ancestry_ids,
)
from aila.platform.tasks.chat import run_chat_turn
from aila.platform.tasks.queue import TaskQueue
from aila.storage.database import async_session_scope
from aila.storage.db_models import (
    SessionAttachmentChunkRecord,
    SessionAttachmentRecord,
    SessionMessageRecord,
    SessionOperationRecord,
    SessionQuestionRecord,
    SessionRecord,
    SessionTurnRecord,
)
from aila.storage.event_models import EventOutboxRecord, EventStreamRecord
from aila.storage.registry import ConfigRegistry

__all__ = ["router"]

_log = logging.getLogger(__name__)

SESSION_CHANGED = "session.changed"
SESSION_MESSAGE_CHANGED = "session.message_changed"


async def _emit_session_changed(
    auth: AuthContext,
    session_id: str,
    change: str,
) -> None:
    await emit_platform_event(
        auth.user_id,
        SESSION_CHANGED,
        {"session_id": session_id, "change": change},
        team_id=auth.team_id,
    )


async def _emit_session_message_changed(
    auth: AuthContext,
    session_id: str,
    message: SessionMessageRecord,
    change: str = "created",
) -> None:
    """Publish cache-change metadata only, never transcript or token content."""
    await emit_platform_event(
        auth.user_id,
        SESSION_MESSAGE_CHANGED,
        {
            "session_id": session_id,
            "message_id": message.id,
            "role": message.role,
            "change": change,
        },
        team_id=auth.team_id,
    )


router = APIRouter(
    prefix="/sessions",
    tags=["sessions"],
    dependencies=[Depends(require_user_or_api_key)],
)


def _session_to_response(record: SessionRecord) -> SessionResponse:
    return SessionResponse(
        session_id=record.id,
        user_id=record.user_id,
        title=record.title,
        created_at=record.created_at,
        archived_at=record.archived_at,
        active_turn_id=record.active_turn_id,
    )


def _session_matches_auth(record: SessionRecord | None, auth: AuthContext) -> bool:
    return (
        record is not None
        and record.user_id == auth.user_id
        and record.team_id == auth.team_id
    )


async def _owned_session(db: AsyncSession, session_id: str, auth: AuthContext) -> SessionRecord:
    record = await db.get(SessionRecord, session_id, populate_existing=True)
    if not _session_matches_auth(record, auth):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    if record is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    return record


def _operation_context(
    request: Request,
    auth: AuthContext,
    *,
    session_id: str,
    message_id: str,
    idempotency_key: str,
    icuhub_grant_id: str | None = None,
) -> OperationContext:
    """Build the non-persisted caller context for one interactive invocation."""
    auth_headers = {
        name: value
        for name in ("authorization", "cookie", "x-api-key", "x-csrf-token")
        if (value := request.headers.get(name)) is not None
    }
    return OperationContext(
        user_id=auth.user_id,
        team_id=auth.team_id,
        role=auth.role,
        auth_type=auth.auth_type,
        is_platform_admin=auth.is_platform_admin,
        asgi_app=request.app,
        auth_headers=auth_headers,
        session_id=session_id,
        message_id=message_id,
        idempotency_key=idempotency_key,
        icuhub_grant_id=icuhub_grant_id,
    )


def _action_to_response(record: SessionOperationRecord) -> SessionOperationAction:
    result = (
        OperationResult.model_validate(record.result)
        if isinstance(record.result, Mapping)
        else None
    )
    error = (
        OperationError.model_validate(record.error)
        if isinstance(record.error, Mapping)
        else None
    )
    return SessionOperationAction(
        id=record.id,
        operation_id=record.operation_id,
        label=record.label,
        summary=record.summary,
        arguments=dict(record.arguments),
        risk=record.risk,  # type: ignore[arg-type]
        delivery=record.delivery,  # type: ignore[arg-type]
        fingerprint=record.fingerprint,
        idempotency_key=record.idempotency_key,
        status=record.status,  # type: ignore[arg-type]
        result=result,
        error=error,
        created_at=record.created_at,
        updated_at=record.updated_at,
        confirmed_at=record.confirmed_at,
        completed_at=record.completed_at,
    )


def _message_to_response(
    record: SessionMessageRecord,
    actions: Sequence[SessionOperationRecord] = (),
    attachments: Sequence[SessionAttachmentRecord] = (),
) -> SessionMessageResponse:
    return SessionMessageResponse(
        message_id=record.id,
        turn_id=record.turn_id,
        role=record.role,  # type: ignore[arg-type]
        content=record.content,
        parts=[dict(part) for part in record.parts_json],
        attachments=[
            SessionAttachmentMetadata.model_validate(attachment_public_metadata(attachment))
            for attachment in attachments
        ],
        run_id=record.run_id,
        created_at=record.created_at,
        actions=[_action_to_response(action) for action in actions],
    )


async def _attachments_for_messages(
    db: AsyncSession,
    messages: Sequence[SessionMessageRecord],
) -> dict[str, list[SessionAttachmentRecord]]:
    """Resolve direct and inherited attachment references within one owned session."""
    if not messages:
        return {}
    from sqlalchemy import or_
    from sqlmodel import col, select

    session_ids = {message.session_id for message in messages}
    if len(session_ids) != 1:
        raise ValueError("Attachment projection requires one session.")
    message_ids = [message.id for message in messages]
    attachment_ids = {
        part.get("attachment_id")
        for message in messages
        for part in message.parts_json
        if part.get("type") == "attachment" and isinstance(part.get("attachment_id"), str)
    }
    conditions = [col(SessionAttachmentRecord.message_id).in_(message_ids)]
    if attachment_ids:
        conditions.append(col(SessionAttachmentRecord.id).in_(attachment_ids))
    records = list((await db.exec(
        select(SessionAttachmentRecord)
        .where(SessionAttachmentRecord.session_id == session_ids.pop())
        .where(or_(*conditions))
    )).all())
    by_id = {record.id: record for record in records}
    result: dict[str, list[SessionAttachmentRecord]] = {}
    for message in messages:
        values: list[SessionAttachmentRecord] = []
        seen: set[str] = set()
        for part in message.parts_json:
            attachment_id = part.get("attachment_id")
            if isinstance(attachment_id, str) and attachment_id in by_id and attachment_id not in seen:
                values.append(by_id[attachment_id])
                seen.add(attachment_id)
        for record in records:
            if record.message_id == message.id and record.id not in seen:
                values.append(record)
                seen.add(record.id)
        result[message.id] = values
    return result


def _turn_to_state(record: TurnSnapshot | SessionTurnRecord) -> SessionTurnState:
    return SessionTurnState(
        turn_id=record.id,
        session_id=record.session_id,
        user_message_id=record.user_message_id,
        assistant_message_id=record.assistant_message_id,
        parent_turn_id=record.parent_turn_id,
        branch_kind=record.branch_kind,  # type: ignore[arg-type]
        task_id=record.task_id,
        idempotency_key=record.idempotency_key,
        status=record.status,  # type: ignore[arg-type]
        attempt=record.attempt,
        error=record.error,
        created_at=record.created_at,
        updated_at=record.updated_at,
        started_at=record.started_at,
        completed_at=record.completed_at,
    )


def _question_to_state(record: SessionQuestionRecord) -> SessionQuestionState:
    return SessionQuestionState(
        question_id=record.id,
        turn_id=record.turn_id,
        provider_tool_call_id=record.provider_tool_call_id,
        prompt=record.prompt,
        options=[dict(option) for option in record.options],
        allow_freeform=record.allow_freeform,
        multi_select=record.multi_select,
        dismissible=record.dismissible,
        status=record.status,  # type: ignore[arg-type]
        response=dict(record.response) if record.response is not None else None,
        created_at=record.created_at,
        updated_at=record.updated_at,
        settled_at=record.settled_at,
    )


def _event_to_response(record: Any) -> SessionEventResponse:
    return SessionEventResponse(
        event_id=record.event_id,
        sequence=record.sequence,
        event_type=record.event_type,
        payload=dict(record.payload),
        created_at=record.created_at,
    )


def _attachment_service() -> SessionAttachmentService:
    return SessionAttachmentService(attachment_storage_root())


async def _latest_cursor(db: AsyncSession, session_id: str, auth: AuthContext) -> int:
    from sqlmodel import func, select

    await _owned_session(db, session_id, auth)
    value = (
        await db.exec(
            select(func.max(EventOutboxRecord.sequence)).where(
                EventOutboxRecord.stream_id == session_event_stream_id(session_id)
            )
        )
    ).one()
    return int(value or 0)


async def _pending_question(
    db: AsyncSession,
    turn_id: str,
) -> SessionQuestionRecord | None:
    from sqlmodel import select

    return (
        await db.exec(
            select(SessionQuestionRecord).where(
                SessionQuestionRecord.turn_id == turn_id,
                SessionQuestionRecord.status == "pending",
            )
        )
    ).one_or_none()


async def _turn_status_response(
    db: AsyncSession,
    turn: TurnSnapshot,
    auth: AuthContext,
) -> SessionTurnStatusResponse:
    pending = await _pending_question(db, turn.id)
    return SessionTurnStatusResponse(
        turn=_turn_to_state(turn),
        pending_question=_question_to_state(pending) if pending is not None else None,
        cursor=await _latest_cursor(db, turn.session_id, auth),
    )


def _operation_updated_payload(record: SessionOperationRecord) -> dict[str, Any]:
    payload = _action_to_response(record).model_dump(mode="json")
    payload.update({
        "action_id": record.id,
        "turn_id": record.turn_id,
        "message_id": record.message_id,
    })
    return payload


def _canonical_operation_arguments(arguments: Mapping[str, object]) -> str:
    return json.dumps(
        arguments,
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )


def _operation_idempotency_key(
    *,
    user_id: str,
    session_id: str,
    execution_id: str,
    proposal: OperationProposal,
    canonical_arguments: str | None = None,
) -> str:
    canonical = (
        canonical_arguments
        if canonical_arguments is not None
        else _canonical_operation_arguments(proposal.arguments)
    )
    identity = (
        f"{user_id}:{session_id}:{execution_id}:"
        f"{proposal.descriptor.operation_id}:{proposal.fingerprint}:{canonical}"
    )
    return f"session-operation:{hashlib.sha256(identity.encode('utf-8')).hexdigest()}"


def _operation_result_text(result: OperationResult) -> str:
    """Render a truthful transcript message without equating handoff with success."""
    proposal = result.proposal
    subject = proposal.descriptor.summary if proposal is not None else result.operation_id
    lines = [f"{subject}\n\nOperation status: {result.status}."]
    if proposal is not None:
        lines.append("The exact proposal is durable and has not been confirmed or executed.")
    if result.status == "requires_ui":
        lines.append("Operator UI delivery is still required; no transfer completion is recorded.")
    if result.status == "unknown":
        lines.append("The outcome is unknown; do not replay it blindly.")
    if result.error is not None:
        lines.append(result.error.message)
    if result.data is not None:
        encoded = json.dumps(result.data, sort_keys=True, default=str)
        if len(encoded) > 16 * 1024:
            encoded = encoded[:16 * 1024] + "…"
        lines.append(encoded)
    return "\n\n".join(lines)


async def _persist_assistant_turn(
    *,
    session_id: str,
    execution_id: str,
    auth: AuthContext,
    content: str,
    proposals: Sequence[OperationProposal] = (),
    request_id: str | None = None,
    expected_idempotency_key: str | None = None,
    operation_result: OperationResult | None = None,
) -> tuple[SessionMessageRecord, list[SessionOperationRecord]]:
    """Persist one assistant turn and its exact server proposals atomically."""
    from aila.platform.contracts._common import utc_now

    async with async_session_scope() as db:
        session_record = await _owned_session(db, session_id, auth)
        assistant = SessionMessageRecord(
            session_id=session_id,
            role="assistant",
            content=content,
            run_id=None,
        )
        db.add(assistant)
        await db.flush()
        records: list[SessionOperationRecord] = []
        seen_keys: set[str] = set()
        for proposal in proposals:
            idempotency_key = expected_idempotency_key or _operation_idempotency_key(
                user_id=auth.user_id,
                session_id=session_id,
                execution_id=execution_id,
                proposal=proposal,
            )
            if idempotency_key in seen_keys:
                continue
            seen_keys.add(idempotency_key)
            descriptor = proposal.descriptor
            now = utc_now()
            record = SessionOperationRecord(
                session_id=session_id,
                message_id=assistant.id,
                request_id=(
                    hashlib.sha256(request_id.encode("utf-8")).hexdigest()
                    if request_id is not None
                    else None
                ),
                user_id=auth.user_id,
                team_id=auth.team_id,
                role=auth.role,
                auth_type=auth.auth_type,
                icuhub_grant_id=(
                    descriptor.provider_state.get("grant_id")
                    if isinstance(descriptor.provider_state.get("grant_id"), str)
                    else None
                ),
                operation_id=descriptor.operation_id,
                label=descriptor.summary.strip() or descriptor.operation_id,
                summary=descriptor.description.strip() or descriptor.summary,
                arguments=dict(proposal.arguments),
                risk=descriptor.risk,
                delivery=descriptor.delivery,
                fingerprint=proposal.fingerprint,
                idempotency_key=idempotency_key,
                status="pending",
                created_at=now,
                updated_at=now,
            )
            db.add(record)
            records.append(record)
        await db.flush()
        if records:
            for operation in records:
                await append_session_record_event(
                    db,
                    session_record,
                    event_type="operation.updated",
                    payload=_operation_updated_payload(operation),
                )
        elif operation_result is not None:
            await append_session_record_event(
                db,
                session_record,
                event_type="operation.updated",
                payload={
                    "action_id": None,
                    "turn_id": None,
                    "message_id": assistant.id,
                    "operation_id": operation_result.operation_id,
                    "status": operation_result.status,
                    "result": operation_result.model_dump(mode="json"),
                    "error": operation_result.error.model_dump(mode="json") if operation_result.error else None,
                },
            )
        record_audit_event(
            db,
            run_id=session_id,
            stage=AUDIT_STAGE_SESSION,
            action=AUDIT_ACTION_SESSION_MESSAGE,
            status=AUDIT_STATUS_COMPLETED,
            target=session_id,
            user_id=auth.user_id,
            team_id=auth.team_id,
            details={
                "message_id": assistant.id,
                "operation_count": len(records),
            },
        )
        await db.commit()

    await _emit_session_message_changed(auth, session_id, assistant)
    return assistant, records


def _current_action_result(record: SessionOperationRecord) -> OperationResult:
    if isinstance(record.result, Mapping):
        return OperationResult.model_validate(record.result)
    if record.status == "expired":
        return OperationResult(
            status="conflict",
            operation_id=record.operation_id,
            error=OperationError(
                kind="expired",
                message="Historical action expired; request a fresh operation proposal.",
                retryable=False,
            ),
        )
    status_map = {
        "pending": "pending",
        "running": "running",
        "ready": "ready",
        "requires_ui": "requires_ui",
        "completed": "completed",
        "accepted": "accepted",
        "pending_approval": "pending_approval",
        "failed": "failed",
        "denied": "denied",
        "cancelled": "cancelled",
        "conflict": "conflict",
        "unknown": "unknown",
    }
    return OperationResult(
        status=status_map.get(record.status, "unknown"),  # type: ignore[arg-type]
        operation_id=record.operation_id,
        error=(
            OperationError.model_validate(record.error)
            if isinstance(record.error, Mapping)
            else None
        ),
    )


def _invocation_http_response(
    payload: OperationInvocationResponse,
) -> DataEnvelope[OperationInvocationResponse] | JSONResponse:
    envelope = DataEnvelope(data=payload)
    if payload.result.status != "conflict":
        return envelope
    return JSONResponse(
        status_code=status.HTTP_409_CONFLICT,
        content=envelope.model_dump(mode="json"),
    )


async def _invoke_operation(
    request: Request,
    context: OperationContext,
    operation_id: str,
    arguments: dict[str, object],
    *,
    confirmed: bool,
    expected_fingerprint: str | None = None,
    secrets: dict[str, str] | None = None,
) -> OperationResult:
    """Invoke through the personal-principal-bound generic operation service."""
    principal = None
    if context.user_id and context.user_id != "system":
        try:
            principal = await resolve_icuhub_principal(
                context.user_id,
                team_id=context.team_id,
                grant_id=context.icuhub_grant_id,
            )
        except IcuHubPrincipalError:
            principal = None
    service = build_operation_service(request.app.state.platform, request.app)
    async with bind_icuhub_principal(principal):
        return await service.invoke(
            operation_id,
            arguments,
            context=context,
            confirmed=confirmed,
            expected_fingerprint=expected_fingerprint,
            secrets=secrets,
        )


async def _personal_grant_id(auth: AuthContext) -> str | None:
    if auth.auth_type != "user":
        return None
    try:
        principal = await resolve_icuhub_principal(auth.user_id, team_id=auth.team_id)
    except IcuHubPrincipalError:
        return None
    return principal.grant_id


def _continuation_task_kwargs(turn: TurnSnapshot) -> dict[str, Any]:
    return {
        "turn_id": turn.id,
        "session_id": turn.session_id,
        "user_id": turn.user_id,
        "team_id": turn.team_id,
        "attempt": turn.attempt,
        "request_hash": turn.request_hash,
    }


async def _enqueue_turn(
    turn: TurnSnapshot,
    task_kwargs: dict[str, Any],
    auth: AuthContext,
) -> TurnSnapshot:
    if turn.task_id is not None or turn.status != "queued":
        return turn
    queue = TaskQueue(config_registry=ConfigRegistry(), module_id="__platform__")
    handle = await queue.submit(
        "sessions",
        run_chat_turn,
        kwargs=task_kwargs,
        user_id=auth.user_id,
        group_id=auth.role,
        team_id=auth.team_id,
        owner_user_id=auth.user_id if auth.auth_type == "user" else None,
        execution_user_id=auth.user_id if auth.auth_type == "user" else None,
        icuhub_grant_id=(
            turn.auth_snapshot.get("icuhub_grant_id")
            if isinstance(turn.auth_snapshot.get("icuhub_grant_id"), str)
            else None
        ),
        # ChatTurnService owns logical idempotency. A resumed/requeued turn
        # needs a fresh ARQ task even when its JSON kwargs match an old task.
        bypass_dedup=True,
    )
    try:
        async with async_session_scope() as db:
            return await bind_turn_task(
                db,
                turn_id=turn.id,
                user_id=auth.user_id,
                team_id=auth.team_id,
                task_id=handle.task_id,
                expected_attempt=turn.attempt,
            )
    except (InvalidTurnStateError, StaleTurnAttemptError):
        # A fast worker or concurrent same-key request won the fence. Return
        # authoritative state; the losing worker will reject its stale task.
        async with async_session_scope() as db:
            return await get_turn(
                db,
                turn_id=turn.id,
                user_id=auth.user_id,
                team_id=auth.team_id,
            )


@router.get(
    "",
    response_model=DataEnvelope[SessionListResponse],
    summary="List caller's conversation sessions",
)
async def list_sessions(
    auth: AuthContext = Depends(require_user_or_api_key),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=250),
    archived: bool = Query(default=False),
) -> DataEnvelope[SessionListResponse]:
    """Return the caller's sessions, newest first, with last-message previews.

    Scoped by user_id (D-25). Readers can list their own sessions (D-23).
    """
    from sqlmodel import col, func, select

    async def _query() -> tuple[int, list[SessionSummary]]:
        async with async_session_scope() as db:
            # Fetch all sessions for this user, newest first.
            sess_stmt = (
                select(SessionRecord)
                .where(SessionRecord.user_id == auth.user_id)
                .where(SessionRecord.team_id == auth.team_id)
                .where(col(SessionRecord.archived_at).is_not(None) if archived else col(SessionRecord.archived_at).is_(None))
                .order_by(SessionRecord.created_at.desc())  # type: ignore[attr-defined]
            )
            sess_rows = list((await db.exec(sess_stmt)).all())
            total = len(sess_rows)

            offset = (page - 1) * page_size
            page_rows = sess_rows[offset : offset + page_size]

            # Pull last message + count for each session in the page. Use a
            # single grouped query over the page session_ids to avoid N+1.
            session_ids = [s.id for s in page_rows]
            last_at: dict[str, object] = {}
            count_by: dict[str, int] = {}
            preview_by: dict[str, str] = {}
            active_by: dict[str, SessionTurnRecord] = {}
            latest_by: dict[str, SessionTurnRecord] = {}
            if session_ids:
                # Aggregate count + max(created_at)
                agg_stmt = (
                    select(
                        SessionMessageRecord.session_id,
                        func.count(SessionMessageRecord.id),  # type: ignore[arg-type]
                        func.max(SessionMessageRecord.created_at),  # type: ignore[arg-type]
                    )
                    .where(SessionMessageRecord.session_id.in_(session_ids))  # type: ignore[attr-defined]
                    .group_by(SessionMessageRecord.session_id)  # type: ignore[arg-type]
                )
                for sid, cnt, mx in (await db.exec(agg_stmt)).all():
                    count_by[sid] = int(cnt)
                    last_at[sid] = mx

                # Latest message per session for preview -- fetch all messages
                # belonging to these sessions and keep the newest content per session.
                msg_stmt = (
                    select(SessionMessageRecord)
                    .where(SessionMessageRecord.session_id.in_(session_ids))  # type: ignore[attr-defined]
                    .order_by(SessionMessageRecord.created_at.desc())  # type: ignore[attr-defined]
                )
                for row in (await db.exec(msg_stmt)).all():
                    if row.session_id not in preview_by:
                        snippet = (row.content or "").strip().replace("\n", " ")
                        if len(snippet) > 140:
                            snippet = snippet[:137] + "…"
                        preview_by[row.session_id] = snippet

                turn_stmt = (
                    select(SessionTurnRecord)
                    .where(SessionTurnRecord.session_id.in_(session_ids))  # type: ignore[attr-defined]
                    .order_by(col(SessionTurnRecord.created_at), col(SessionTurnRecord.id))  # type: ignore[arg-type]
                )
                for row in (await db.exec(turn_stmt)).all():
                    latest_by[row.session_id] = row
                    if row.status in {"queued", "running", "waiting_for_user", "cancelling"}:
                        active_by[row.session_id] = row

            summaries = [
                SessionSummary(
                    session_id=s.id,
                    user_id=s.user_id,
                    title=s.title,
                    created_at=s.created_at,
                    archived_at=s.archived_at,
                    last_message_at=last_at.get(s.id),  # type: ignore[arg-type]
                    last_message_preview=preview_by.get(s.id),
                    message_count=count_by.get(s.id, 0),
                    active_turn_id=active_by[s.id].id if s.id in active_by else None,
                    active_turn_status=active_by[s.id].status if s.id in active_by else None,  # type: ignore[arg-type]
                    latest_turn_id=latest_by[s.id].id if s.id in latest_by else None,
                    latest_turn_status=latest_by[s.id].status if s.id in latest_by else None,  # type: ignore[arg-type]
                )
                for s in page_rows
            ]
            return total, summaries

    total, items = await _query()
    return DataEnvelope(data=SessionListResponse(total=total, items=items))


@router.post("", response_model=DataEnvelope[SessionResponse], status_code=status.HTTP_201_CREATED,
             summary="Create conversation session")
@limiter.limit("30/minute")
async def create_session(
    request: Request,
    req: SessionCreateRequest,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionResponse]:
    """Create a new conversation session for the authenticated user (TASK-02).

    Sessions are scoped by user_id (D-25). Readers can chat (D-23).
    """
    async def _create() -> SessionRecord:
        async with async_session_scope() as db:
            record = SessionRecord(
                user_id=auth.user_id,
                team_id=auth.team_id,
                title=req.title or "Untitled",
            )
            db.add(record)
            await db.commit()
            await db.refresh(record)
            record_audit_event(
                db,
                run_id=record.id,
                stage=AUDIT_STAGE_SESSION,
                action=AUDIT_ACTION_SESSION_CREATE,
                status=AUDIT_STATUS_COMPLETED,
                target=record.id,
                user_id=auth.user_id,
                team_id=auth.team_id,
                details={"title": record.title},
            )
            await db.commit()
            await db.refresh(record)
            return record

    record = await _create()
    await _emit_session_changed(auth, record.id, "created")
    return DataEnvelope(data=_session_to_response(record))


@router.get(
    "/{session_id}",
    response_model=DataEnvelope[SessionResponse],
    summary="Get an owned conversation session",
)
async def get_session(
    session_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionResponse]:
    async with async_session_scope() as db:
        record = await _owned_session(db, session_id, auth)
        return DataEnvelope(data=_session_to_response(record))


@router.patch("/{session_id}", response_model=DataEnvelope[SessionResponse], summary="Rename or archive a conversation session")
async def update_session(
    session_id: str,
    req: SessionUpdateRequest,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionResponse]:
    async with async_session_scope() as db:
        record = await _owned_session(db, session_id, auth)
        if req.title is not None:
            record.title = req.title
        if req.archived is not None:
            record.archived_at = utc_now() if req.archived else None
        db.add(record)
        record_audit_event(
            db, run_id=record.id, stage=AUDIT_STAGE_SESSION, action="session.update",
            status=AUDIT_STATUS_COMPLETED, target=record.id, user_id=auth.user_id,
            team_id=auth.team_id, details={"archived": record.archived_at is not None},
        )
        await db.commit()
        await db.refresh(record)
        change = "updated"
        if req.archived is not None:
            change = "archived" if req.archived else "unarchived"
        await _emit_session_changed(auth, session_id, change)
        return DataEnvelope(data=_session_to_response(record))


@router.get("/{session_id}/export", response_model=DataEnvelope[SessionExportResponse], summary="Export a conversation transcript")
async def export_session(
    session_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionExportResponse]:
    from sqlmodel import col, select

    service = _attachment_service()
    async with async_session_scope() as db:
        record = await _owned_session(db, session_id, auth)
        messages = list((await db.exec(
            select(SessionMessageRecord)
            .where(SessionMessageRecord.session_id == session_id)
            .order_by(col(SessionMessageRecord.created_at), col(SessionMessageRecord.id))
        )).all())
        actions = list((await db.exec(
            select(SessionOperationRecord)
            .where(SessionOperationRecord.session_id == session_id)
            .order_by(col(SessionOperationRecord.created_at), col(SessionOperationRecord.id))
        )).all())
        turns = list((await db.exec(
            select(SessionTurnRecord)
            .where(SessionTurnRecord.session_id == session_id)
            .order_by(col(SessionTurnRecord.created_at), col(SessionTurnRecord.id))
        )).all())
        questions = list((await db.exec(
            select(SessionQuestionRecord)
            .where(SessionQuestionRecord.session_id == session_id)
            .order_by(col(SessionQuestionRecord.created_at), col(SessionQuestionRecord.id))
        )).all())
        attachments = list((await db.exec(
            select(SessionAttachmentRecord)
            .where(SessionAttachmentRecord.session_id == session_id)
            .order_by(col(SessionAttachmentRecord.created_at), col(SessionAttachmentRecord.id))
        )).all())
        actions_by_message: dict[str, list[SessionOperationRecord]] = {}
        assistant_by_turn = {
            message.turn_id: message.id
            for message in messages
            if message.turn_id is not None and message.role == "assistant"
        }
        for action in actions:
            message_id = action.message_id or assistant_by_turn.get(action.turn_id or "")
            if message_id is not None:
                actions_by_message.setdefault(message_id, []).append(action)
        attachments_by_message = await _attachments_for_messages(db, messages)
        exported_attachments: list[SessionAttachmentExport] = []
        for attachment in attachments:
            chunks: list[SessionAttachmentChunkResponse] = []
            raw_content = b""
            if attachment.status == "ready":
                after = 0
                while True:
                    page = await service.read_chunks(
                        db,
                        attachment_id=attachment.id,
                        user_id=auth.user_id,
                        team_id=auth.team_id,
                        after_sequence=after,
                        limit=16,
                    )
                    chunks.extend(
                        SessionAttachmentChunkResponse(
                            sequence=chunk.sequence,
                            content=chunk.content,
                            source_locator=dict(chunk.source_locator),
                        )
                        for chunk in page.chunks
                    )
                    if not page.has_more:
                        break
                    after = page.next_sequence
                raw = await service.download_raw(
                    db,
                    attachment_id=attachment.id,
                    user_id=auth.user_id,
                    team_id=auth.team_id,
                )
                raw_content = raw.content
            exported_attachments.append(SessionAttachmentExport(
                attachment=SessionAttachmentMetadata.model_validate(
                    attachment_public_metadata(attachment)
                ),
                chunks=chunks,
                content_base64=base64.b64encode(raw_content).decode("ascii"),
            ))
        events = []
        after = 0
        while True:
            page = await read_session_events(
                db,
                session_id=session_id,
                user_id=auth.user_id,
                team_id=auth.team_id,
                after_sequence=after,
                limit=500,
            )
            events.extend(_event_to_response(event) for event in page)
            if len(page) < 500:
                break
            after = page[-1].sequence
        return DataEnvelope(data=SessionExportResponse(
            session=_session_to_response(record),
            messages=[
                _message_to_response(
                    message,
                    actions_by_message.get(message.id, ()),
                    attachments_by_message.get(message.id, ()),
                )
                for message in messages
            ],
            turns=[_turn_to_state(turn) for turn in turns],
            questions=[_question_to_state(question) for question in questions],
            attachments=exported_attachments,
            events=events,
        ))


@router.delete("/{session_id}", response_model=DataEnvelope[dict[str, str]], summary="Delete a conversation session")
async def delete_session(
    session_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[dict[str, str]]:
    from sqlalchemy import delete as delete_rows
    from sqlmodel import col

    service = _attachment_service()
    storage_keys: list[str] = []
    async with async_session_scope() as db:
        record = await _owned_session(db, session_id, auth)
        metadata = await session_cleanup_metadata(
            db,
            session_id=session_id,
            user_id=auth.user_id,
            team_id=auth.team_id,
        )
        storage_keys = list(metadata["storage_keys"])
        attachment_ids = list(metadata["attachment_ids"])
        # Raw deletion is part of the retryable deletion contract. Never report
        # a deleted conversation while a known raw object still exists.
        for storage_key in storage_keys:
            try:
                await service.delete_raw(storage_key)
            except (OSError, ValueError) as exc:
                await db.rollback()
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="Raw attachment deletion failed; retry session deletion.",
                ) from exc
        if attachment_ids:
            await db.execute(delete_rows(SessionAttachmentChunkRecord).where(
                col(SessionAttachmentChunkRecord.attachment_id).in_(attachment_ids)
            ))
        await db.execute(delete_rows(SessionAttachmentRecord).where(col(SessionAttachmentRecord.session_id) == session_id))
        await db.execute(delete_rows(SessionQuestionRecord).where(col(SessionQuestionRecord.session_id) == session_id))
        await db.execute(delete_rows(SessionOperationRecord).where(col(SessionOperationRecord.session_id) == session_id))
        await db.execute(delete_rows(SessionMessageRecord).where(col(SessionMessageRecord.session_id) == session_id))
        await db.execute(delete_rows(SessionTurnRecord).where(col(SessionTurnRecord.session_id) == session_id))
        stream_id = metadata["event_stream_id"]
        await db.execute(delete_rows(EventOutboxRecord).where(col(EventOutboxRecord.stream_id) == stream_id))
        await db.execute(delete_rows(EventStreamRecord).where(col(EventStreamRecord.id) == stream_id))
        await db.delete(record)
        record_audit_event(
            db, run_id=record.id, stage=AUDIT_STAGE_SESSION, action="session.delete",
            status=AUDIT_STATUS_COMPLETED, target=record.id, user_id=auth.user_id, team_id=auth.team_id,
        )
        await db.commit()
    await _emit_session_changed(auth, session_id, "deleted")
    notify_stream_revalidation(auth.user_id, team_id=auth.team_id, reason="session_deleted")
    return DataEnvelope(data={"deleted": session_id})


@router.post(
    "/{session_id}/messages",
    response_model=DataEnvelope[SessionTurnSubmissionResponse],
    status_code=status.HTTP_202_ACCEPTED,
    summary="Durably submit a conversation turn for ARQ execution",
)
@limiter.limit("60/minute")
async def post_message(
    session_id: str,
    req: SessionMessageRequest,
    request: Request,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionTurnSubmissionResponse]:
    """Persist exactly one user message and return its fenced 202 turn state.

    Accept headers no longer select a second execution path. Clients consume
    assistant/tool/question progress from the read-only session event stream.
    """
    idempotency_key = request.headers.get("idempotency-key", "").strip() or str(uuid4())
    grant_id = await _personal_grant_id(auth)
    try:
        async with async_session_scope() as db:
            submission = await submit_turn(
                db,
                session_id=session_id,
                user_id=auth.user_id,
                team_id=auth.team_id,
                role=auth.role,
                auth_type=auth.auth_type,
                content=req.content,
                attachment_ids=list(req.attachment_ids),
                idempotency_key=idempotency_key,
                home_team_id=auth.home_team_id,
                icuhub_grant_id=grant_id,
            )
    except SessionNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found") from exc
    except IdempotencyConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except ActiveTurnConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except (AttachmentNotFoundError, AttachmentStateError, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

    turn = submission.turn
    if submission.enqueue_required:
        turn = await _enqueue_turn(turn, submission.task_kwargs, auth)
    async with async_session_scope() as db:
        session_record = await _owned_session(db, session_id, auth)
        message = await db.get(SessionMessageRecord, turn.user_message_id)
        if message is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Turn message not found")

        attachments = (await _attachments_for_messages(db, [message])).get(message.id, [])
        payload = SessionTurnSubmissionResponse(
            turn=_turn_to_state(turn),
            message=_message_to_response(message, attachments=attachments),
            cursor=await _latest_cursor(db, session_id, auth),
            created=submission.created,
            active_turn_id=session_record.active_turn_id,
        )
    await _emit_session_message_changed(auth, session_id, message)
    async with async_session_scope() as db:
        record_audit_event(
            db,
            run_id=session_id,
            stage=AUDIT_STAGE_SESSION,
            action=AUDIT_ACTION_SESSION_MESSAGE,
            status=AUDIT_STATUS_COMPLETED,
            target=turn.id,
            user_id=auth.user_id,
            team_id=auth.team_id,
            details={"turn_id": turn.id, "created": submission.created, "async": True},
        )
        await db.commit()
    return DataEnvelope(data=payload)








async def _submit_alternative_response(
    *,
    session_id: str,
    source_turn_id: str,
    branch_kind: str,
    idempotency_key: str,
    content: str | None,
    attachment_ids: list[str] | None,
    auth: AuthContext,
) -> SessionTurnSubmissionResponse:
    grant_id = await _personal_grant_id(auth)
    try:
        async with async_session_scope() as db:
            submission = await submit_alternative(
                db,
                session_id=session_id,
                source_turn_id=source_turn_id,
                user_id=auth.user_id,
                team_id=auth.team_id,
                role=auth.role,
                auth_type=auth.auth_type,
                branch_kind=branch_kind,
                idempotency_key=idempotency_key,
                content=content,
                attachment_ids=attachment_ids,
                home_team_id=auth.home_team_id,
                icuhub_grant_id=grant_id,
            )
    except SessionNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found") from exc
    except TurnNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Turn not found") from exc
    except (IdempotencyConflictError, ActiveTurnConflictError) as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except (AttachmentNotFoundError, AttachmentStateError, InvalidTurnStateError, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

    turn = submission.turn
    if submission.enqueue_required:
        turn = await _enqueue_turn(turn, submission.task_kwargs, auth)
    async with async_session_scope() as db:
        session_record = await _owned_session(db, session_id, auth)
        message = await db.get(SessionMessageRecord, turn.user_message_id)
        if message is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Turn message not found")
        attachments = (await _attachments_for_messages(db, [message])).get(message.id, [])
        payload = SessionTurnSubmissionResponse(
            turn=_turn_to_state(turn),
            message=_message_to_response(message, attachments=attachments),
            cursor=await _latest_cursor(db, session_id, auth),
            created=submission.created,
            active_turn_id=session_record.active_turn_id,
        )
    await _emit_session_message_changed(auth, session_id, message)
    async with async_session_scope() as db:
        record_audit_event(
            db,
            run_id=session_id,
            stage=AUDIT_STAGE_SESSION,
            action=AUDIT_ACTION_SESSION_MESSAGE,
            status=AUDIT_STATUS_COMPLETED,
            target=turn.id,
            user_id=auth.user_id,
            team_id=auth.team_id,
            details={
                "turn_id": turn.id,
                "source_turn_id": source_turn_id,
                "branch_kind": branch_kind,
                "created": submission.created,
                "async": True,
            },
        )
        await db.commit()
    return payload


@router.post(
    "/{session_id}/turns/{turn_id}/edit",
    response_model=DataEnvelope[SessionTurnSubmissionResponse],
    status_code=status.HTTP_202_ACCEPTED,
    summary="Create and select a durable edited-prompt alternative",
)
@limiter.limit("60/minute")
async def edit_session_turn(
    session_id: str,
    turn_id: str,
    req: SessionTurnEditRequest,
    request: Request,
    idempotency_key: str = Header(alias="Idempotency-Key", min_length=1, max_length=255),
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionTurnSubmissionResponse]:
    del request
    return DataEnvelope(data=await _submit_alternative_response(
        session_id=session_id,
        source_turn_id=turn_id,
        branch_kind="edit",
        idempotency_key=idempotency_key.strip(),
        content=req.content,
        attachment_ids=req.attachment_ids,
        auth=auth,
    ))


@router.post(
    "/{session_id}/turns/{turn_id}/regenerate",
    response_model=DataEnvelope[SessionTurnSubmissionResponse],
    status_code=status.HTTP_202_ACCEPTED,
    summary="Create and select a durable assistant regeneration alternative",
)
@limiter.limit("60/minute")
async def regenerate_session_turn(
    session_id: str,
    turn_id: str,
    request: Request,
    idempotency_key: str = Header(alias="Idempotency-Key", min_length=1, max_length=255),
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionTurnSubmissionResponse]:
    del request
    return DataEnvelope(data=await _submit_alternative_response(
        session_id=session_id,
        source_turn_id=turn_id,
        branch_kind="regenerate",
        idempotency_key=idempotency_key.strip(),
        content=None,
        attachment_ids=None,
        auth=auth,
    ))


@router.get(
    "/{session_id}/turns/{turn_id}/alternatives",
    response_model=DataEnvelope[SessionTurnAlternativesResponse],
    summary="List durable sibling prompt and response alternatives",
)
async def get_session_turn_alternatives(
    session_id: str,
    turn_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionTurnAlternativesResponse]:
    from sqlmodel import col, select

    try:
        async with async_session_scope() as db:
            await _owned_session(db, session_id, auth)
            alternatives = await list_alternatives(
                db,
                session_id=session_id,
                source_turn_id=turn_id,
                user_id=auth.user_id,
                team_id=auth.team_id,
            )
            messages = [
                message
                for item in alternatives.items
                for message in (item.user_message, item.assistant_message)
                if message is not None
            ]
            attachments = await _attachments_for_messages(db, messages)
            message_ids = [message.id for message in messages]
            actions_by_message: dict[str, list[SessionOperationRecord]] = {}
            if message_ids:
                for action in (await db.exec(
                    select(SessionOperationRecord).where(
                        SessionOperationRecord.session_id == session_id,
                        col(SessionOperationRecord.message_id).in_(message_ids),
                    )
                )).all():
                    if action.message_id is not None:
                        actions_by_message.setdefault(action.message_id, []).append(action)
            count = len(alternatives.items)
            return DataEnvelope(data=SessionTurnAlternativesResponse(
                session_id=session_id,
                source_turn_id=turn_id,
                parent_turn_id=alternatives.source.parent_turn_id,
                active_turn_id=alternatives.active_turn_id,
                selected_turn_id=alternatives.selected_turn_id,
                items=[
                    SessionTurnAlternative(
                        turn=_turn_to_state(item.turn),
                        user_message=_message_to_response(
                            item.user_message,
                            attachments=attachments.get(item.user_message.id, ()),
                        ),
                        assistant_message=(
                            _message_to_response(
                                item.assistant_message,
                                actions_by_message.get(item.assistant_message.id, ()),
                                attachments.get(item.assistant_message.id, ()),
                            )
                            if item.assistant_message is not None else None
                        ),
                        alternative_index=index,
                        alternative_count=count,
                        selected=item.selected,
                    )
                    for index, item in enumerate(alternatives.items, start=1)
                ],
            ))
    except SessionNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found") from exc
    except TurnNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Turn not found") from exc


@router.post(
    "/{session_id}/branches/{turn_id}/select",
    response_model=DataEnvelope[SessionBranchSelectionResponse],
    summary="Durably select one turn as the active conversation leaf",
)
@limiter.limit("60/minute")
async def select_session_branch(
    session_id: str,
    turn_id: str,
    request: Request,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionBranchSelectionResponse]:
    del request
    try:
        async with async_session_scope() as db:
            selection = await select_branch(
                db,
                session_id=session_id,
                turn_id=turn_id,
                user_id=auth.user_id,
                team_id=auth.team_id,
            )
        async with async_session_scope() as db:
            cursor = await _latest_cursor(db, session_id, auth)
    except (SessionNotFoundError, TurnNotFoundError) as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Turn not found") from exc
    except (ActiveTurnConflictError, InvalidTurnStateError) as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    if selection.changed:
        async with async_session_scope() as db:
            record_audit_event(
                db,
                run_id=session_id,
                stage=AUDIT_STAGE_SESSION,
                action="session.branch_select",
                status=AUDIT_STATUS_COMPLETED,
                target=turn_id,
                user_id=auth.user_id,
                team_id=auth.team_id,
                details={"turn_id": turn_id},
            )
            await db.commit()
        await _emit_session_changed(auth, session_id, "branch_selected")
    return DataEnvelope(data=SessionBranchSelectionResponse(
        session_id=session_id,
        active_turn_id=selection.turn.id,
        cursor=cursor,
        changed=selection.changed,
    ))


@router.get(
    "/{session_id}/turns/{turn_id}",
    response_model=DataEnvelope[SessionTurnStatusResponse],
    summary="Get authoritative durable turn state",
)
async def get_session_turn(
    session_id: str,
    turn_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionTurnStatusResponse]:
    try:
        async with async_session_scope() as db:
            await _owned_session(db, session_id, auth)
            turn = await get_turn(
                db, turn_id=turn_id, user_id=auth.user_id, team_id=auth.team_id
            )
            if turn.session_id != session_id:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Turn not found")
            return DataEnvelope(data=await _turn_status_response(db, turn, auth))
    except TurnNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Turn not found") from exc


@router.get(
    "/{session_id}/turns",
    response_model=DataEnvelope[dict[str, SessionTurnState | None]],
    summary="Get active and latest session turns",
)
async def get_session_turns(
    session_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[dict[str, SessionTurnState | None]]:
    try:
        async with async_session_scope() as db:
            active = await active_turn(
                db, session_id=session_id, user_id=auth.user_id, team_id=auth.team_id
            )
            latest = await latest_turn(
                db, session_id=session_id, user_id=auth.user_id, team_id=auth.team_id
            )
            return DataEnvelope(data={
                "active": _turn_to_state(active) if active is not None else None,
                "latest": _turn_to_state(latest) if latest is not None else None,
            })
    except SessionNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found") from exc


@router.post(
    "/{session_id}/turns/{turn_id}/cancel",
    response_model=DataEnvelope[SessionTurnStatusResponse],
    summary="Authoritatively cancel a durable turn",
)
@limiter.limit("60/minute")
async def cancel_session_turn(
    session_id: str,
    turn_id: str,
    request: Request,
    req: SessionTurnCancelRequest | None = Body(default=None),
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionTurnStatusResponse]:
    del request
    try:
        async with async_session_scope() as db:
            await _owned_session(db, session_id, auth)
            turn = await get_turn(
                db, turn_id=turn_id, user_id=auth.user_id, team_id=auth.team_id
            )
            if turn.session_id != session_id:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Turn not found")
            expected_attempt = req.expected_attempt if req and req.expected_attempt is not None else turn.attempt
            if expected_attempt != turn.attempt:
                raise StaleTurnAttemptError(
                    f"Stale turn attempt {expected_attempt}; current attempt is {turn.attempt}."
                )
            if turn.status != "cancelled":
                turn = await request_cancellation(
                    db,
                    turn_id=turn.id,
                    user_id=auth.user_id,
                    team_id=auth.team_id,
                    expected_attempt=expected_attempt,
                )
            return DataEnvelope(data=await _turn_status_response(db, turn, auth))
    except TurnNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Turn not found") from exc
    except (InvalidTurnStateError, StaleTurnAttemptError) as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


async def _load_question(
    db: AsyncSession,
    session_id: str,
    turn_id: str,
    question_id: str,
    auth: AuthContext,
) -> tuple[SessionQuestionRecord, TurnSnapshot]:
    from sqlmodel import select

    await _owned_session(db, session_id, auth)
    turn = await get_turn(db, turn_id=turn_id, user_id=auth.user_id, team_id=auth.team_id)
    if turn.session_id != session_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Turn not found")
    question = (
        await db.exec(
            select(SessionQuestionRecord).where(
                SessionQuestionRecord.id == question_id,
                SessionQuestionRecord.turn_id == turn_id,
                SessionQuestionRecord.session_id == session_id,
                SessionQuestionRecord.user_id == auth.user_id,
            )
        )
    ).one_or_none()
    if question is None or question.team_id != auth.team_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Question not found")
    return question, turn


@router.get(
    "/{session_id}/turns/{turn_id}/questions/{question_id}",
    response_model=DataEnvelope[SessionQuestionState],
    summary="Get one durable operator question",
)
async def get_session_question(
    session_id: str,
    turn_id: str,
    question_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionQuestionState]:
    async with async_session_scope() as db:
        question, _ = await _load_question(db, session_id, turn_id, question_id, auth)
        return DataEnvelope(data=_question_to_state(question))


async def _settle_session_question(
    session_id: str,
    turn_id: str,
    question_id: str,
    response: dict[str, Any],
    auth: AuthContext,
) -> SessionQuestionSettlementResponse:
    try:
        async with async_session_scope() as db:
            question, turn = await _load_question(db, session_id, turn_id, question_id, auth)
            if question.status != "pending":
                if question.response == response:
                    continued = await _enqueue_turn(
                        turn, _continuation_task_kwargs(turn), auth
                    )
                    return SessionQuestionSettlementResponse(
                        question=_question_to_state(question), turn=_turn_to_state(continued)
                    )
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Question was already settled with a different response",
                )
            settlement = await settle_question(
                db,
                question_id=question.id,
                user_id=auth.user_id,
                team_id=auth.team_id,
                expected_attempt=turn.attempt,
                response=response,
            )
    except (QuestionNotFoundError, TurnNotFoundError) as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Question not found") from exc
    except QuestionSettlementConflictError as exc:
        # Resolve concurrent identical submissions as the same continuation.
        async with async_session_scope() as db:
            question, turn = await _load_question(db, session_id, turn_id, question_id, auth)
            if question.response == response:
                continued = await _enqueue_turn(turn, _continuation_task_kwargs(turn), auth)
                return SessionQuestionSettlementResponse(
                    question=_question_to_state(question), turn=_turn_to_state(continued)
                )
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except (InvalidTurnStateError, StaleTurnAttemptError) as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    continued = await _enqueue_turn(settlement.turn, settlement.task_kwargs, auth)
    return SessionQuestionSettlementResponse(
        question=_question_to_state(settlement.question), turn=_turn_to_state(continued)
    )


@router.post(
    "/{session_id}/turns/{turn_id}/questions/{question_id}/answer",
    response_model=DataEnvelope[SessionQuestionSettlementResponse],
    summary="Answer and resume the same fenced chat turn",
)
@limiter.limit("60/minute")
async def answer_session_question(
    session_id: str,
    turn_id: str,
    question_id: str,
    req: SessionQuestionAnswerRequest,
    request: Request,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionQuestionSettlementResponse]:
    del request
    return DataEnvelope(data=await _settle_session_question(
        session_id,
        turn_id,
        question_id,
        {
            "selected_option_ids": list(req.selected_option_ids),
            "freeform_text": req.freeform_text,
            "decline": req.decline,
            "cancel": req.cancel,
        },
        auth,
    ))


@router.post(
    "/{session_id}/turns/{turn_id}/questions/{question_id}/decline",
    response_model=DataEnvelope[SessionQuestionSettlementResponse],
    summary="Decline and resume the same fenced chat turn",
)
@limiter.limit("60/minute")
async def decline_session_question(
    session_id: str,
    turn_id: str,
    question_id: str,
    req: SessionQuestionDeclineRequest,
    request: Request,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionQuestionSettlementResponse]:
    del request, req
    return DataEnvelope(data=await _settle_session_question(
        session_id,
        turn_id,
        question_id,
        {
            "selected_option_ids": [],
            "freeform_text": None,
            "decline": True,
            "cancel": False,
        },
        auth,
    ))


@router.post(
    "/{session_id}/turns/{turn_id}/questions/{question_id}/cancel",
    response_model=DataEnvelope[SessionQuestionSettlementResponse],
    summary="Cancel the turn owning an operator question",
)
@limiter.limit("60/minute")
async def cancel_session_question(
    session_id: str,
    turn_id: str,
    question_id: str,
    request: Request,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionQuestionSettlementResponse]:
    del request
    return DataEnvelope(data=await _settle_session_question(
        session_id,
        turn_id,
        question_id,
        {
            "selected_option_ids": [],
            "freeform_text": None,
            "decline": False,
            "cancel": True,
        },
        auth,
    ))


@router.get(
    "/{session_id}/events",
    response_model=DataEnvelope[SessionTurnEventsResponse],
    summary="Replay or follow the read-only session event stream",
    responses={
        200: {
            "description": "A JSON event page, or an SSE stream when Accept includes text/event-stream",
            "content": {
                "text/event-stream": {
                    "schema": {
                        "type": "string",
                        "description": "Server-Sent Events frames containing session event JSON payloads",
                    },
                },
            },
        },
    },
)
async def session_events(
    session_id: str,
    request: Request,
    after: int | None = Query(default=None, ge=0),
    limit: int = Query(default=500, ge=1, le=500),
    auth: AuthContext = Depends(require_user_or_api_key),
) -> StreamingResponse | DataEnvelope[SessionTurnEventsResponse]:
    async with async_session_scope() as db:
        await _owned_session(db, session_id, auth)
    try:
        header_cursor = parse_last_event_id(request.headers.get("last-event-id"))
    except InvalidEventCursorError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    if after is not None and request.headers.get("last-event-id") is not None and after != header_cursor:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="after and Last-Event-ID must identify the same cursor",
        )
    cursor = after if after is not None else header_cursor
    if MEDIA_TYPE_SSE in request.headers.get("accept", ""):
        from aila.api.metrics import ACTIVE_SSE
        from aila.api.sse_gate import enforce_sse_cap

        enforce_sse_cap()

        async def _session_visible(current_auth: AuthContext) -> bool:
            async with async_session_scope() as db:
                await _owned_session(db, session_id, current_auth)
            return True

        async def _frames() -> AsyncGenerator[str, None]:
            ACTIVE_SSE.inc()
            try:
                replay = stream_campaign_events(
                    stream_id=session_event_stream_id(session_id),
                    after_sequence=cursor,
                )
                async for frame in authorized_sse_frames(
                    replay,
                    request=request,
                    auth=auth,
                    resource_check=_session_visible,
                ):
                    yield frame
            finally:
                ACTIVE_SSE.dec()

        return StreamingResponse(
            _frames(),
            media_type=MEDIA_TYPE_SSE,
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )
    async with async_session_scope() as db:
        records = await read_session_events(
            db,
            session_id=session_id,
            user_id=auth.user_id,
            team_id=auth.team_id,
            after_sequence=cursor,
            limit=limit,
        )
    return DataEnvelope(data=SessionTurnEventsResponse(
        session_id=session_id,
        events=[_event_to_response(record) for record in records],
        next_sequence=records[-1].sequence if records else cursor,
        has_more=len(records) == limit,
    ))


@router.post(
    "/attachments",
    response_model=DataEnvelope[SessionAttachmentMetadata],
    status_code=status.HTTP_201_CREATED,
    summary="Stage an unbound conversation attachment",
)
@limiter.limit("30/minute")
async def upload_session_attachment(
    request: Request,
    file: UploadFile = File(...),
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionAttachmentMetadata]:
    del request
    from aila.api.uploads import read_upload_bounded

    service = _attachment_service()
    content = await read_upload_bounded(file, max_bytes=service.limits.max_file_bytes)
    try:
        async with async_session_scope() as db:
            record = await service.stage(
                db,
                user_id=auth.user_id,
                team_id=auth.team_id,
                filename=file.filename or "attachment",
                media_type=file.content_type,
                content=content,
            )
        return DataEnvelope(data=SessionAttachmentMetadata.model_validate(
            attachment_public_metadata(record)
        ))
    except DocumentLimitError as exc:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail=exc.message) from exc
    except DocumentError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=exc.message) from exc


@router.get(
    "/attachments/{attachment_id}",
    response_model=DataEnvelope[SessionAttachmentMetadata],
    summary="Get caller-owned attachment status",
)
async def get_session_attachment(
    attachment_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionAttachmentMetadata]:
    try:
        async with async_session_scope() as db:
            record = await _attachment_service().get(
                db, attachment_id=attachment_id, user_id=auth.user_id, team_id=auth.team_id
            )
        return DataEnvelope(data=SessionAttachmentMetadata.model_validate(
            attachment_public_metadata(record)
        ))
    except AttachmentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attachment not found") from exc


@router.delete(
    "/attachments/{attachment_id}",
    response_model=DataEnvelope[SessionAttachmentRemoveResponse],
    summary="Remove an unbound caller-owned attachment",
)
async def remove_session_attachment(
    attachment_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionAttachmentRemoveResponse]:
    service = _attachment_service()
    try:
        async with async_session_scope() as db:
            removed = await service.remove_unbound(
                db, attachment_id=attachment_id, user_id=auth.user_id, team_id=auth.team_id
            )
        return DataEnvelope(data=SessionAttachmentRemoveResponse(
            attachment_id=attachment_id, removed=removed
        ))
    except AttachmentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attachment not found") from exc
    except AttachmentStateError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


@router.get(
    "/attachments/{attachment_id}/chunks",
    response_model=DataEnvelope[SessionAttachmentChunkPageResponse],
    summary="Read bounded extracted attachment text",
)
async def read_session_attachment_chunks(
    attachment_id: str,
    after_sequence: int = Query(default=0, ge=0),
    limit: int = Query(default=4, ge=1, le=16),
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionAttachmentChunkPageResponse]:
    try:
        async with async_session_scope() as db:
            page = await _attachment_service().read_chunks(
                db,
                attachment_id=attachment_id,
                user_id=auth.user_id,
                team_id=auth.team_id,
                after_sequence=after_sequence,
                limit=limit,
            )
        return DataEnvelope(data=SessionAttachmentChunkPageResponse(
            attachment_id=page.attachment_id,
            chunks=[SessionAttachmentChunkResponse(
                sequence=chunk.sequence,
                content=chunk.content,
                source_locator=dict(chunk.source_locator),
            ) for chunk in page.chunks],
            next_sequence=page.next_sequence,
            has_more=page.has_more,
        ))
    except AttachmentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attachment not found") from exc
    except AttachmentStateError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


@router.get(
    "/attachments/{attachment_id}/download",
    summary="Download verified raw attachment bytes",
    response_class=Response,
    responses={
        200: {
            "description": "Verified raw attachment bytes with the attachment's stored media type",
            "content": {
                "application/octet-stream": {
                    "schema": {"type": "string", "format": "binary"},
                },
            },
        },
    },
)
async def download_session_attachment(
    attachment_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> Response:
    try:
        async with async_session_scope() as db:
            download = await _attachment_service().download_raw(
                db, attachment_id=attachment_id, user_id=auth.user_id, team_id=auth.team_id
            )
        return Response(
            content=download.content,
            media_type=download.media_type,
            headers={
                "Content-Disposition": f"attachment; filename*=UTF-8''{quote(download.filename)}",
                "X-Content-Type-Options": "nosniff",
                "ETag": f'"{download.sha256}"',
            },
        )
    except AttachmentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attachment not found") from exc
    except AttachmentStateError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


@router.get("/{session_id}/messages", response_model=DataEnvelope[SessionMessagesResponse],
            summary="Get session message history")
async def get_messages(
    session_id: str,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=250),
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionMessagesResponse]:
    """Return full message history for a session, ordered by created_at asc (TASK-05).

    Returns 404 if session not found or belongs to another user (D-25).
    """
    from sqlmodel import col, func, select

    async def _query() -> tuple[
        bool,
        int,
        list[SessionMessageRecord],
        dict[str, list[SessionOperationRecord]],
        dict[str, list[SessionAttachmentRecord]],
    ]:
        async with async_session_scope() as db:
            sess_record = await db.get(SessionRecord, session_id)
            if not _session_matches_auth(sess_record, auth):
                return False, 0, [], {}, {}
            count_stmt = select(func.count(col(SessionMessageRecord.id))).where(
                SessionMessageRecord.session_id == session_id,
            )
            stmt = (
                select(SessionMessageRecord)
                .where(SessionMessageRecord.session_id == session_id)
            )
            if sess_record is not None and sess_record.active_turn_id is not None:
                selected_turn_ids = await turn_ancestry_ids(
                    db,
                    session_id=session_id,
                    turn_id=sess_record.active_turn_id,
                    user_id=auth.user_id,
                    team_id=auth.team_id,
                )
                selected_messages = (
                    col(SessionMessageRecord.turn_id).is_(None)
                    | col(SessionMessageRecord.turn_id).in_(selected_turn_ids)
                )
                count_stmt = count_stmt.where(selected_messages)
                stmt = stmt.where(selected_messages)
            total = int((await db.exec(count_stmt)).one())
            stmt = (
                stmt
                .order_by(col(SessionMessageRecord.created_at), col(SessionMessageRecord.id))  # type: ignore[arg-type]
                .offset((page - 1) * page_size)
                .limit(page_size)
            )
            rows = list((await db.exec(stmt)).all())
            actions_by_message: dict[str, list[SessionOperationRecord]] = {}
            attachments_by_message: dict[str, list[SessionAttachmentRecord]] = {}
            message_ids = [row.id for row in rows]
            if message_ids:
                action_stmt = (
                    select(SessionOperationRecord)
                    .where(SessionOperationRecord.session_id == session_id)
                    .order_by(col(SessionOperationRecord.created_at), col(SessionOperationRecord.id))  # type: ignore[arg-type]
                )
                assistant_by_turn = {
                    row.turn_id: row.id for row in rows
                    if row.turn_id is not None and row.role == "assistant"
                }
                for action in (await db.exec(action_stmt)).all():
                    message_id = action.message_id or assistant_by_turn.get(action.turn_id or "")
                    if message_id in message_ids:
                        actions_by_message.setdefault(message_id, []).append(action)
            attachments_by_message = await _attachments_for_messages(db, rows)
            return True, total, rows, actions_by_message, attachments_by_message

    found, total, rows, actions_by_message, attachments_by_message = await _query()
    if not found:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Session '{session_id}' not found or belongs to another user -- verify the session_id via POST /sessions",
        )

    messages = SessionMessagesResponse(
        total=total,
        page=page,
        page_size=page_size,
        pages=math.ceil(total / page_size) if total > 0 else 0,
        items=[
            _message_to_response(
                row,
                actions_by_message.get(row.id, ()),
                attachments_by_message.get(row.id, ()),
            )
            for row in rows
        ],
    )
    return DataEnvelope(data=messages)


async def _require_owned_session(session_id: str, auth: AuthContext) -> None:
    async with async_session_scope() as db:
        record = await db.get(SessionRecord, session_id)
    if not _session_matches_auth(record, auth):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Session '{session_id}' not found or belongs to another user",
        )


async def _operation_replay_response(
    *,
    session_id: str,
    execution_id: str,
    auth: AuthContext,
    expected_idempotency_key: str | None,
    proposal_result: OperationResult,
) -> OperationInvocationResponse | None:
    """Return an existing exact request, or conflict on reused-key drift."""
    from sqlmodel import col, select

    async with async_session_scope() as db:
        stmt = (
            select(SessionOperationRecord)
            .where(
                SessionOperationRecord.session_id == session_id,
                SessionOperationRecord.user_id == auth.user_id,
                SessionOperationRecord.team_id == auth.team_id,
                SessionOperationRecord.request_id == hashlib.sha256(
                    execution_id.encode("utf-8")
                ).hexdigest(),
            )
            .order_by(col(SessionOperationRecord.created_at), col(SessionOperationRecord.id))  # type: ignore[arg-type]
        )
        record = (await db.exec(stmt)).first()
        if record is None:
            return None
        if (
            expected_idempotency_key is None
            or record.idempotency_key != expected_idempotency_key
        ):
            result = OperationResult(
                status="conflict",
                operation_id=record.operation_id,
                error=OperationError(
                    kind="idempotency_conflict",
                    message=(
                        "This Idempotency-Key already identifies a different operation "
                        "or payload; use a new key for a fresh proposal."
                    ),
                    retryable=False,
                ),
            )
            return OperationInvocationResponse(
                action=_action_to_response(record),
                result=result,
                message=None,
            )
        if record.result is None and record.confirmed_at is None:
            result = proposal_result
            message_record = (
                await db.get(SessionMessageRecord, record.message_id)
                if record.message_id is not None
                else None
            )
            message = (
                _message_to_response(message_record, [record])
                if message_record is not None
                else None
            )
        else:
            result = _current_action_result(record)
            message = None
        return OperationInvocationResponse(
            action=_action_to_response(record),
            result=result,
            message=message,
        )


@router.post(
    "/{session_id}/operations/{operation_id}/invoke",
    response_model=DataEnvelope[OperationInvocationResponse],
    summary="Invoke a generic operation from an owned chat session",
)
@limiter.limit("60/minute")
async def invoke_session_operation(
    session_id: str,
    operation_id: str,
    req: OperationInvocationRequest,
    request: Request,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[OperationInvocationResponse] | JSONResponse:
    """Execute safe reads or persist the exact proposal for operator approval."""
    await _require_owned_session(session_id, auth)
    if request.app.state.platform is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Platform not initialized",
        )
    supplied_key = request.headers.get("idempotency-key", "").strip()
    execution_id = supplied_key or str(uuid4())
    context = _operation_context(
        request,
        auth,
        session_id=session_id,
        message_id=execution_id,
        idempotency_key=f"operator:{session_id}:{execution_id}",
    )
    # Secure proposal sealing uses fresh randomness; request identity must not.
    canonical_arguments = _canonical_operation_arguments(req.arguments)
    result = await _invoke_operation(
        request,
        context,
        operation_id,
        dict(req.arguments),
        confirmed=False,
    )
    proposal = result.proposal
    expected_idempotency_key = (
        _operation_idempotency_key(
            user_id=auth.user_id,
            session_id=session_id,
            execution_id=execution_id,
            proposal=proposal,
            canonical_arguments=canonical_arguments,
        )
        if proposal is not None
        else None
    )
    if supplied_key:
        replay = await _operation_replay_response(
            session_id=session_id,
            execution_id=execution_id,
            auth=auth,
            expected_idempotency_key=expected_idempotency_key,
            proposal_result=result,
        )
        if replay is not None:
            return _invocation_http_response(replay)
    proposals = [proposal] if proposal is not None else []
    try:
        assistant, action_records = await _persist_assistant_turn(
            session_id=session_id,
            execution_id=execution_id,
            auth=auth,
            content=_operation_result_text(result),
            proposals=proposals,
            request_id=execution_id if supplied_key else None,
            expected_idempotency_key=expected_idempotency_key,
            operation_result=result,
        )
    except sqlalchemy.exc.IntegrityError:
        # A concurrent identical retry may win the unique idempotency insert.
        # Its transaction contains the assistant row, so this path adds nothing.
        if not supplied_key or proposal is None:
            raise
        replay = await _operation_replay_response(
            session_id=session_id,
            execution_id=execution_id,
            auth=auth,
            expected_idempotency_key=expected_idempotency_key,
            proposal_result=result,
        )
        if replay is None:
            raise
        return _invocation_http_response(replay)
    action = action_records[0] if action_records else None
    message = _message_to_response(assistant, action_records)
    return _invocation_http_response(OperationInvocationResponse(
        action=_action_to_response(action) if action is not None else None,
        result=result,
        message=message,
    ))


def _check_action_principal(record: SessionOperationRecord, auth: AuthContext) -> None:
    if record.user_id != auth.user_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Action not found")
    if (
        record.team_id != auth.team_id
        or record.role != auth.role
        or record.auth_type != auth.auth_type
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Caller role, team, or authentication type changed; request a fresh proposal",
        )


async def _load_owned_action(
    session_id: str,
    action_id: str,
    auth: AuthContext,
    *,
    for_update: bool = False,
) -> SessionOperationRecord:
    from sqlmodel import select

    async with async_session_scope() as db:
        await _owned_session(db, session_id, auth)
        stmt = select(SessionOperationRecord).where(
            SessionOperationRecord.id == action_id,
            SessionOperationRecord.session_id == session_id,
        )
        if for_update:
            stmt = stmt.with_for_update()
        record = (await db.exec(stmt)).first()
        if record is None or record.user_id != auth.user_id or record.team_id != auth.team_id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Action not found")
        return record


@router.get(
    "/{session_id}/actions/{action_id}",
    response_model=DataEnvelope[SessionOperationAction],
    summary="Get durable chat operation state",
)
async def get_session_action(
    session_id: str,
    action_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionOperationAction]:
    record = await _load_owned_action(session_id, action_id, auth)
    return DataEnvelope(data=_action_to_response(record))


@router.post(
    "/{session_id}/actions/{action_id}/reject",
    response_model=DataEnvelope[OperationInvocationResponse],
    summary="Reject a pending chat operation",
)
@limiter.limit("60/minute")
async def reject_session_action(
    session_id: str,
    action_id: str,
    request: Request,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[OperationInvocationResponse]:
    """Cancel an unclaimed proposal atomically; never cancel an executing call."""
    from sqlmodel import select

    from aila.platform.contracts._common import utc_now

    async with async_session_scope() as db:
        session_record = await _owned_session(db, session_id, auth)
        stmt = (
            select(SessionOperationRecord)
            .where(
                SessionOperationRecord.id == action_id,
                SessionOperationRecord.session_id == session_id,
            )
            .with_for_update()
        )
        record = (await db.exec(stmt)).first()
        if record is None or record.user_id != auth.user_id or record.team_id != auth.team_id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Action not found")
        _check_action_principal(record, auth)
        if record.status == "cancelled":
            result = _current_action_result(record)
            return DataEnvelope(data=OperationInvocationResponse(
                action=_action_to_response(record),
                result=result,
                message=None,
            ))
        if record.confirmed_at is not None or record.status not in ("pending", "pending_approval"):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Only an unconfirmed pending proposal can be rejected",
            )
        now = utc_now()
        result = OperationResult(status="cancelled", operation_id=record.operation_id)
        record.status = "cancelled"
        record.result = result.model_dump(mode="json")
        record.error = None
        record.updated_at = now
        record.completed_at = now
        db.add(record)
        assistant = SessionMessageRecord(
            session_id=session_id,
            role="assistant",
            content=_operation_result_text(result),
            run_id=None,
        )
        db.add(assistant)
        await db.flush()
        record_audit_event(
            db,
            run_id=session_id,
            stage=AUDIT_STAGE_SESSION,
            action=AUDIT_ACTION_SESSION_MESSAGE,
            status=AUDIT_STATUS_COMPLETED,
            target=action_id,
            user_id=auth.user_id,
            team_id=auth.team_id,
            details={"action_id": action_id, "status": "cancelled", "message_id": assistant.id},
        )
        await append_session_record_event(
            db,
            session_record,
            event_type="operation.updated",
            payload=_operation_updated_payload(record),
        )
        await db.commit()
        await _emit_session_message_changed(
            auth, session_id, assistant, change="completed"
        )
        return DataEnvelope(data=OperationInvocationResponse(
            action=_action_to_response(record),
            result=result,
            message=_message_to_response(assistant),
        ))


@router.post(
    "/{session_id}/actions/{action_id}/confirm",
    response_model=DataEnvelope[OperationInvocationResponse],
    summary="Confirm and execute the exact stored chat operation",
)
@limiter.limit("60/minute")
async def confirm_session_action(
    session_id: str,
    action_id: str,
    request: Request,
    req: OperationConfirmationRequest | None = None,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[OperationInvocationResponse] | JSONResponse:
    """Claim once, close the DB transaction, then invoke the stored proposal."""
    from sqlmodel import select

    from aila.platform.contracts._common import utc_now

    # The row lock and running claim commit before any nested ASGI/MCP call.
    # A concurrent or retried confirmation observes running/terminal state and
    # returns without replaying the provider.
    async with async_session_scope() as db:
        session_record = await _owned_session(db, session_id, auth)
        stmt = (
            select(SessionOperationRecord)
            .where(
                SessionOperationRecord.id == action_id,
                SessionOperationRecord.session_id == session_id,
            )
            .with_for_update()
        )
        record = (await db.exec(stmt)).first()
        if record is None or record.user_id != auth.user_id or record.team_id != auth.team_id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Action not found")
        _check_action_principal(record, auth)
        if request.app.state.platform is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Platform not initialized",
            )
        claimed = (
            record.confirmed_at is None
            and record.status in ("pending", "pending_approval")
        )
        if claimed:
            now = utc_now()
            record.status = "running"
            record.confirmed_at = now
            record.updated_at = now
            db.add(record)
            await append_session_record_event(
                db,
                session_record,
                event_type="operation.updated",
                payload=_operation_updated_payload(record),
            )
            await db.commit()

    if not claimed:
        result = _current_action_result(record)
        return _invocation_http_response(OperationInvocationResponse(
            action=_action_to_response(record),
            result=result,
            message=None,
        ))

    context = _operation_context(
        request,
        auth,
        session_id=session_id,
        message_id=record.message_id or record.id,
        idempotency_key=record.idempotency_key,
        icuhub_grant_id=record.icuhub_grant_id,
    )
    try:
        result = await _invoke_operation(
            request,
            context,
            record.operation_id,
            dict(record.arguments),
            confirmed=True,
            expected_fingerprint=record.fingerprint,
            secrets={
                pointer: secret.get_secret_value()
                for pointer, secret in (req.secrets if req is not None else {}).items()
            },
        )
    except EXPECTED_INVOCATION_ERRORS as exc:
        # Invocation may have reached an external side effect. Persist unknown,
        # never failure-by-assumption, and never replay on a later confirmation.
        _log.exception(
            "session operation %s had an unknown outcome after its durable claim",
            action_id,
        )
        result = OperationResult(
            status="unknown",
            operation_id=record.operation_id,
            error=OperationError(
                kind="outcome_unknown",
                message=(
                    "The operation outcome is unknown after invocation. "
                    "Inspect the operation or external state before requesting another action."
                ),
                retryable=False,
                details={"exception_type": type(exc).__name__},
            ),
        )

    # Confirmation never returns a fresh proposal. requires_ui carries only the
    # trusted handoff data and is not recorded as backend transfer completion.
    result = result.model_copy(update={"proposal": None})
    now = utc_now()
    action_status = {
        "awaiting_confirmation": "pending",
        "queued": "pending",
    }.get(result.status, result.status)
    terminal_states = {
        "ready",
        "completed",
        "accepted",
        "failed",
        "denied",
        "cancelled",
        "conflict",
        "unknown",
    }

    # Fresh session: no action row lock/transaction was held during invocation.
    # If this persistence fails, the durable row remains running and subsequent
    # confirmations return it without replay, leaving a reconcilable outcome.
    async with async_session_scope() as db:
        session_record = await _owned_session(db, session_id, auth)
        current = await db.get(SessionOperationRecord, action_id)
        if current is None or current.session_id != session_id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Action not found")
        if current.status != "running" or current.confirmed_at != record.confirmed_at:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Action state changed during execution; inspect it before retrying",
            )
        current.status = action_status
        current.result = result.model_dump(mode="json")
        current.error = result.error.model_dump(mode="json") if result.error else None
        current.updated_at = now
        current.completed_at = now if result.status in terminal_states else None
        db.add(current)
        assistant = SessionMessageRecord(
            session_id=session_id,
            role="assistant",
            content=_operation_result_text(result),
            run_id=None,
        )
        db.add(assistant)
        await db.flush()
        record_audit_event(
            db,
            run_id=session_id,
            stage=AUDIT_STAGE_SESSION,
            action=AUDIT_ACTION_SESSION_MESSAGE,
            status=AUDIT_STATUS_COMPLETED,
            target=action_id,
            user_id=auth.user_id,
            team_id=auth.team_id,
            details={
                "action_id": action_id,
                "status": result.status,
                "message_id": assistant.id,
            },
        )
        await append_session_record_event(
            db,
            session_record,
            event_type="operation.updated",
            payload=_operation_updated_payload(current),
        )
        await db.commit()

    await _emit_session_message_changed(auth, session_id, assistant, change="completed")
    return _invocation_http_response(OperationInvocationResponse(
        action=_action_to_response(current),
        result=result,
        message=_message_to_response(assistant),
    ))
