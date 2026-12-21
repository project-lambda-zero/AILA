"""Conversation sessions and durable generic-operation actions.

Message turns run Dante with the caller's request-scoped OperationContext.
Safe reads return truthful results; writes and UI deliveries persist exact
server proposals. Confirmation claims those rows atomically before invoking
through OperationService, never through browser-directed module dispatch.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
from collections.abc import AsyncGenerator, Mapping, Sequence
from typing import Any
from uuid import uuid4

import sqlalchemy.exc
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import JSONResponse, StreamingResponse
from sqlmodel.ext.asyncio.session import AsyncSession

from aila.api.auth import AuthContext, require_user_or_api_key
from aila.api.constants import (
    AUDIT_ACTION_SESSION_CREATE,
    AUDIT_ACTION_SESSION_MESSAGE,
    AUDIT_STAGE_SESSION,
    MEDIA_TYPE_SSE,
)
from aila.api.events import emit_platform_event
from aila.api.limiter import limiter
from aila.api.schemas.envelope import DataEnvelope
from aila.api.schemas.sessions import (
    OperationConfirmationRequest,
    OperationInvocationRequest,
    OperationInvocationResponse,
    SessionCreateRequest,
    SessionExportResponse,
    SessionListResponse,
    SessionMessageRequest,
    SessionMessageResponse,
    SessionMessagesResponse,
    SessionOperationAction,
    SessionResponse,
    SessionSummary,
    SessionUpdateRequest,
)
from aila.platform.contracts import utc_now
from aila.platform.contracts.audit import AUDIT_STATUS_COMPLETED
from aila.platform.llm.errors import LLMError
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
from aila.storage.database import async_session_scope
from aila.storage.db_models import (
    SessionMessageRecord,
    SessionOperationRecord,
    SessionRecord,
)

__all__ = ["router"]

_log = logging.getLogger(__name__)

# Defensive fallback for the rare case where PlatformResponse.message resolves
# empty. The real reply text lives in PlatformResponse.message (there is no
# `.summary` attribute); the old handler read `.summary`, which never existed,
# so getattr always returned "" and the reply either echoed the user's input
# (`or req.content`) or rendered blank. This constant only fires if a genuine
# response carries no message.
EMPTY_RESPONSE_TEXT = (
    "The model returned an empty response. Try again, or rephrase the request."
)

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
    )


def _session_matches_auth(record: SessionRecord | None, auth: AuthContext) -> bool:
    return (
        record is not None
        and record.user_id == auth.user_id
        and record.team_id == auth.team_id
    )


async def _owned_session(db: AsyncSession, session_id: str, auth: AuthContext) -> SessionRecord:
    record = await db.get(SessionRecord, session_id)
    if not _session_matches_auth(record, auth):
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
) -> SessionMessageResponse:
    return SessionMessageResponse(
        message_id=record.id,
        role=record.role,  # type: ignore[arg-type]
        content=record.content,
        run_id=record.run_id,
        created_at=record.created_at,
        actions=[_action_to_response(action) for action in actions],
    )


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
) -> tuple[SessionMessageRecord, list[SessionOperationRecord]]:
    """Persist one assistant turn and its exact server proposals atomically."""
    from aila.platform.contracts._common import utc_now

    async with async_session_scope() as db:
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
    from sqlmodel import func, select

    async def _query() -> tuple[int, list[SessionSummary]]:
        async with async_session_scope() as db:
            # Fetch all sessions for this user, newest first.
            sess_stmt = (
                select(SessionRecord)
                .where(SessionRecord.user_id == auth.user_id)
                .where(SessionRecord.team_id == auth.team_id)
                .where(SessionRecord.archived_at.is_not(None) if archived else SessionRecord.archived_at.is_(None))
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
    from sqlmodel import select

    async with async_session_scope() as db:
        record = await _owned_session(db, session_id, auth)
        messages = list((await db.exec(
            select(SessionMessageRecord)
            .where(SessionMessageRecord.session_id == session_id)
            .order_by(SessionMessageRecord.created_at, SessionMessageRecord.id)
        )).all())
        actions = list((await db.exec(
            select(SessionOperationRecord)
            .where(SessionOperationRecord.session_id == session_id)
            .order_by(SessionOperationRecord.created_at, SessionOperationRecord.id)
        )).all())
        actions_by_message: dict[str, list[SessionOperationRecord]] = {}
        for action in actions:
            if action.message_id is not None:
                actions_by_message.setdefault(action.message_id, []).append(action)
        return DataEnvelope(data=SessionExportResponse(
            session=_session_to_response(record),
            messages=[_message_to_response(message, actions_by_message.get(message.id, ())) for message in messages],
        ))


@router.delete("/{session_id}", response_model=DataEnvelope[dict[str, str]], summary="Delete a conversation session")
async def delete_session(
    session_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[dict[str, str]]:
    from sqlalchemy import delete as delete_rows

    async with async_session_scope() as db:
        record = await _owned_session(db, session_id, auth)
        await db.execute(delete_rows(SessionOperationRecord).where(SessionOperationRecord.session_id == session_id))
        await db.execute(delete_rows(SessionMessageRecord).where(SessionMessageRecord.session_id == session_id))
        await db.delete(record)
        record_audit_event(
            db, run_id=record.id, stage=AUDIT_STAGE_SESSION, action="session.delete",
            status=AUDIT_STATUS_COMPLETED, target=record.id, user_id=auth.user_id, team_id=auth.team_id,
        )
        await db.commit()
        await _emit_session_changed(auth, session_id, "deleted")
        return DataEnvelope(data={"deleted": session_id})


@router.post(
    "/{session_id}/messages",
    response_model=DataEnvelope[SessionMessageResponse],
    summary="Send message and get response (streaming if Accept: text/event-stream)",
    responses={
        200: {
            "description": "Assistant response (JSON envelope or SSE depending on Accept header)",
            "content": {
                "application/json": {
                    "schema": {"$ref": "#/components/schemas/DataEnvelope_SessionMessageResponse_"},
                },
                "text/event-stream": {
                    "schema": {
                        "type": "string",
                        "description": (
                            "SSE stream. Each `data:` line is a JSON object. A token "
                            "event has keys token (str) and type='token'; the final "
                            "event has type='done' and run_id (str|null)."
                        ),
                    },
                },
            },
        },
    },
)
@limiter.limit("60/minute")
async def post_message(
    session_id: str,
    req: SessionMessageRequest,
    request: Request,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[SessionMessageResponse] | StreamingResponse:
    """Add a user message to a session and return the assistant response (TASK-03/TASK-04).

    If the client sends Accept: text/event-stream, Dante's provider deltas are
    forwarded as `token` events while the turn is running, followed by a `done`
    event carrying the durable assistant message. The assistant message is
    persisted after the complete reply resolves (D-07).

    If Accept header is not text/event-stream, awaits the same handle and
    returns a DataEnvelope containing SessionMessageResponse.

    Returns 404 if session not found or belongs to another user (D-25).
    Returns 503 if platform not initialized.
    """
    accept = request.headers.get("accept", "")
    # One execution identity is allocated at the route boundary. The durable
    # user-message id supersedes this fallback as soon as its row is inserted.
    execution_id = str(uuid4())
    if MEDIA_TYPE_SSE in accept:
        return await _stream_message(session_id, req, request, auth, execution_id=execution_id)
    message = await _sync_message(session_id, req, request, auth, execution_id=execution_id)
    return DataEnvelope(data=message)


async def _sync_message(
    session_id: str,
    req: SessionMessageRequest,
    request: Request,
    auth: AuthContext,
    execution_id: str,
) -> SessionMessageResponse:
    """Handle non-streaming POST /sessions/{id}/messages (TASK-03, Phase 55 behaviour)."""
    platform = request.app.state.platform

    if platform is None:
        # Verify session exists + belongs to user before returning 503
        async def _check_session() -> bool:
            async with async_session_scope() as db:
                rec = await db.get(SessionRecord, session_id)
                return _session_matches_auth(rec, auth)

        exists = await _check_session()
        if not exists:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Session '{session_id}' not found or belongs to another user -- verify the session_id via POST /sessions")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Platform not initialized -- check server logs for startup errors and restart the API server",
        )

    async def _handle() -> tuple[SessionMessageRecord, list[SessionOperationRecord]]:
        nonlocal execution_id
        from sqlmodel import select

        async with async_session_scope() as db:
            sess_record = await db.get(SessionRecord, session_id)
            if not _session_matches_auth(sess_record, auth):
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Session '{session_id}' not found or belongs to another user -- verify the session_id via POST /sessions",
                )
            prior_stmt = (
                select(SessionMessageRecord)
                .where(SessionMessageRecord.session_id == session_id)
                .order_by(SessionMessageRecord.created_at)  # type: ignore[attr-defined]
            )
            prior_rows = list((await db.exec(prior_stmt)).all())
            history = [
                {"role": row.role, "content": row.content}
                for row in prior_rows
                if row.role in ("user", "assistant") and row.content
            ]
            user_msg = SessionMessageRecord(
                session_id=session_id,
                role="user",
                content=req.content,
                run_id=None,
            )
            db.add(user_msg)
            await db.flush()
            execution_id = user_msg.id or execution_id
            await db.commit()

        await _emit_session_message_changed(auth, session_id, user_msg)
        proposals: list[OperationProposal] = []
        try:
            reply = await platform.console_reply(
                query=req.content,
                history=history,
                session_id=session_id,
                execution_id=execution_id,
                operation_context=_operation_context(
                    request,
                    auth,
                    session_id=session_id,
                    message_id=execution_id,
                    idempotency_key=f"dante:{session_id}:{execution_id}",
                ),
            )
            response_text = (reply.text or "").strip()
            proposals = list(reply.actions)
            if not response_text:
                response_text = EMPTY_RESPONSE_TEXT
        except (LLMError, RuntimeError, ValueError, TypeError, KeyError, OSError) as exc:
            _log.exception("dante console_reply failed for session %s: %s", session_id, exc)
            response_text = "I encountered an error processing your request."
            proposals = []

        return await _persist_assistant_turn(
            session_id=session_id,
            execution_id=execution_id,
            auth=auth,
            content=response_text,
            proposals=proposals,
        )

    asst_msg, action_records = await _handle()
    return _message_to_response(asst_msg, action_records)


async def _stream_message(
    session_id: str,
    req: SessionMessageRequest,
    request: Request,
    auth: AuthContext,
    execution_id: str,
) -> StreamingResponse:
    """Stream assistant response tokens via SSE (TASK-04, D-06 through D-14)."""
    from aila.api.metrics import ACTIVE_SSE
    from aila.api.sse_gate import enforce_sse_cap

    platform = request.app.state.platform

    async def _check_session() -> bool:
        async with async_session_scope() as db:
            rec = await db.get(SessionRecord, session_id)
            return _session_matches_auth(rec, auth)

    exists = await _check_session()
    if not exists:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Session '{session_id}' not found or belongs to another user -- verify the session_id via POST /sessions")

    if platform is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Platform not initialized -- check server logs for startup errors and restart the API server",
        )

    # #60 global SSE ceiling applies only after session authorization and
    # platform availability have been established.
    enforce_sse_cap()

    async def _add_user_msg() -> str:
        async with async_session_scope() as db:
            user_msg = SessionMessageRecord(
                session_id=session_id,
                role="user",
                content=req.content,
                run_id=None,
            )
            db.add(user_msg)
            # #52-3.2: stage the audit row inside the SAME transaction as
            # the message insert. Previously the message committed first
            # and the audit row was written in a second transaction, so a
            # crash between the two lost the audit trail for the streaming
            # user turn.
            record_audit_event(
                db,
                run_id=session_id,
                stage=AUDIT_STAGE_SESSION,
                action=AUDIT_ACTION_SESSION_MESSAGE,
                status=AUDIT_STATUS_COMPLETED,
                target=session_id,
                user_id=auth.user_id,
                team_id=auth.team_id,
                details={"streaming": True},
            )
            await db.commit()
            await _emit_session_message_changed(auth, session_id, user_msg)
            return user_msg.id or execution_id

    # req 25: load prior conversation BEFORE we insert the user turn
    # so history mirrors the sync path (excludes the just-sent message,
    # which dante receives via ``query=``).
    async def _load_history() -> list[dict[str, str]]:
        from sqlmodel import select

        async with async_session_scope() as db:
            stmt = (
                select(SessionMessageRecord)
                .where(SessionMessageRecord.session_id == session_id)
                .order_by(SessionMessageRecord.created_at)  # type: ignore[arg-type]
            )
            rows = list((await db.exec(stmt)).all())
        return [
            {"role": row.role, "content": row.content}
            for row in rows
            if row.role in ("user", "assistant") and row.content
        ]

    history = await _load_history()
    execution_id = await _add_user_msg()

    async def _stream_generator() -> AsyncGenerator[str, None]:
        # The producer forwards provider deltas into a queue while the consumer
        # yields them immediately. The durable assistant row and done event are
        # emitted only after the complete validated reply is available.
        ACTIVE_SSE.inc()
        events: asyncio.Queue[tuple[str, Any]] = asyncio.Queue()

        async def _produce_reply() -> None:
            try:
                reply = await platform.console_reply(
                    query=req.content,
                    history=history,
                    session_id=session_id,
                    execution_id=execution_id,
                    operation_context=_operation_context(
                        request,
                        auth,
                        session_id=session_id,
                        message_id=execution_id,
                        idempotency_key=f"dante:{session_id}:{execution_id}",
                    ),
                    on_delta=lambda delta: events.put_nowait(("token", delta)),
                )
            except BaseException as exc:
                events.put_nowait(("error", exc))
            else:
                events.put_nowait(("reply", reply))

        producer = asyncio.create_task(_produce_reply())
        streamed_parts: list[str] = []
        try:
            proposals: list[OperationProposal] = []
            while True:
                kind, payload = await events.get()
                if kind == "token":
                    delta = str(payload)
                    if not delta:
                        continue
                    streamed_parts.append(delta)
                    yield f"data: {json.dumps({'token': delta, 'type': 'token'})}\n\n"
                    continue
                if kind == "error":
                    if isinstance(payload, asyncio.CancelledError):
                        raise payload
                    if isinstance(payload, (LLMError, RuntimeError, ValueError, TypeError, KeyError, OSError)):
                        _log.error(
                            "dante console_reply failed during SSE streaming for session %s: %s",
                            session_id,
                            payload,
                            exc_info=(type(payload), payload, payload.__traceback__),
                        )
                    else:
                        raise payload
                    full_text = "I encountered an error processing your request."
                    break
                full_text = (payload.text or "").strip()
                proposals = list(payload.actions)
                break

            streamed_text = "".join(streamed_parts)
            if not full_text:
                full_text = EMPTY_RESPONSE_TEXT

            if streamed_text and full_text != streamed_text:
                if full_text.startswith(streamed_text):
                    suffix = full_text[len(streamed_text):]
                    yield f"data: {json.dumps({'token': suffix, 'type': 'token'})}\n\n"
                    streamed_text = full_text
                else:
                    # A post-stream failure, sanitization change, or parser
                    # mismatch must not duplicate text or fabricate a durable
                    # reply that differs from what the consumer already saw.
                    yield f"data: {json.dumps({'type': 'error', 'error': 'The streamed reply did not match its durable final message.'})}\n\n"
                    return
            elif not streamed_text:
                yield f"data: {json.dumps({'token': full_text, 'type': 'token'})}\n\n"
                streamed_text = full_text

            assistant, action_records = await _persist_assistant_turn(
                session_id=session_id,
                execution_id=execution_id,
                auth=auth,
                content=streamed_text,
                proposals=proposals,
            )
            message = _message_to_response(assistant, action_records)
            actions_payload = [
                action.model_dump(mode="json")
                for action in message.actions
            ]

            yield (
                "data: "
                + json.dumps({
                    "type": "done",
                    "run_id": None,
                    "actions": actions_payload,
                    "message": message.model_dump(mode="json"),
                })
                + "\n\n"
            )
        finally:
            if not producer.done():
                producer.cancel()
            await asyncio.gather(producer, return_exceptions=True)
            ACTIVE_SSE.dec()

    return StreamingResponse(
        _stream_generator(),
        media_type=MEDIA_TYPE_SSE,
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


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
    from sqlmodel import func, select

    async def _query() -> tuple[
        bool,
        int,
        list[SessionMessageRecord],
        dict[str, list[SessionOperationRecord]],
    ]:
        async with async_session_scope() as db:
            sess_record = await db.get(SessionRecord, session_id)
            if not _session_matches_auth(sess_record, auth):
                return False, 0, [], {}
            count_stmt = select(func.count(SessionMessageRecord.id)).where(
                SessionMessageRecord.session_id == session_id,
            )
            total = int((await db.exec(count_stmt)).one())
            stmt = (
                select(SessionMessageRecord)
                .where(SessionMessageRecord.session_id == session_id)
                .order_by(SessionMessageRecord.created_at, SessionMessageRecord.id)  # type: ignore[arg-type]
                .offset((page - 1) * page_size)
                .limit(page_size)
            )
            rows = list((await db.exec(stmt)).all())
            actions_by_message: dict[str, list[SessionOperationRecord]] = {}
            message_ids = [row.id for row in rows]
            if message_ids:
                action_stmt = (
                    select(SessionOperationRecord)
                    .where(
                        SessionOperationRecord.session_id == session_id,
                        SessionOperationRecord.message_id.in_(message_ids),  # type: ignore[attr-defined]
                    )
                    .order_by(SessionOperationRecord.created_at, SessionOperationRecord.id)  # type: ignore[arg-type]
                )
                for action in (await db.exec(action_stmt)).all():
                    if action.message_id is not None:
                        actions_by_message.setdefault(action.message_id, []).append(action)
            return True, total, rows, actions_by_message

    found, total, rows, actions_by_message = await _query()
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
            _message_to_response(row, actions_by_message.get(row.id, ()))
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
    from sqlmodel import select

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
            .order_by(SessionOperationRecord.created_at, SessionOperationRecord.id)  # type: ignore[arg-type]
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
        session_record = await db.get(SessionRecord, session_id)
        if not _session_matches_auth(session_record, auth):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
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
        session_record = await db.get(SessionRecord, session_id)
        if not _session_matches_auth(session_record, auth):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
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
        session_record = await db.get(SessionRecord, session_id)
        if not _session_matches_auth(session_record, auth):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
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
        await db.commit()

    await _emit_session_message_changed(auth, session_id, assistant, change="completed")
    return _invocation_http_response(OperationInvocationResponse(
        action=_action_to_response(current),
        result=result,
        message=_message_to_response(assistant),
    ))
