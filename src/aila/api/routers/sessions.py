"""Conversation session router for AILA REST API.

Endpoints:
  POST /sessions -- create a conversation session (TASK-02)
  POST /sessions/{session_id}/messages -- add message + get response (TASK-03, TASK-04, TASK-06)
  GET /sessions/{session_id}/messages -- return full message history (TASK-05)

All session endpoints require reader+ role (D-23: even readers can chat).
Sessions are scoped by user_id from the JWT (D-25).
Phase 56 adds SSE streaming via content negotiation on Accept: text/event-stream.
"""
from __future__ import annotations

import json
import logging
import math
from collections.abc import AsyncGenerator
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import StreamingResponse

from aila.api.auth import AuthContext, require_user_or_api_key
from aila.api.constants import (
    AUDIT_ACTION_SESSION_CREATE,
    AUDIT_ACTION_SESSION_MESSAGE,
    AUDIT_STAGE_SESSION,
    MEDIA_TYPE_SSE,
)
from aila.api.limiter import limiter
from aila.api.schemas.sessions import (
    SessionCreateRequest,
    SessionListResponse,
    SessionMessageRequest,
    SessionMessageResponse,
    SessionMessagesResponse,
    SessionResponse,
    SessionSummary,
)
from aila.platform.contracts.audit import AUDIT_STATUS_COMPLETED
from aila.platform.llm.errors import LLMError
from aila.platform.services.audit import record_audit_event
from aila.storage.database import async_session_scope
from aila.storage.db_models import SessionMessageRecord, SessionRecord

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
    )


def _decode_actions(raw: str | None) -> list[dict[str, object]]:
    """Parse the persisted ``actions_json`` blob into a list of dicts.

    A NULL, blank, malformed, or wrongly-typed value degrades to an
    empty list -- the frontend treats "no actions" as the same shape
    regardless of source.
    """
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
    except (json.JSONDecodeError, TypeError, ValueError):
        return []
    if not isinstance(parsed, list):
        return []
    return [entry for entry in parsed if isinstance(entry, dict)]


def _message_to_response(record: SessionMessageRecord) -> SessionMessageResponse:
    return SessionMessageResponse(
        message_id=record.id,
        role=record.role,
        content=record.content,
        run_id=record.run_id,
        created_at=record.created_at,
        actions=_decode_actions(record.actions_json),
    )


@router.get(
    "",
    response_model=SessionListResponse,
    summary="List caller's conversation sessions",
)
async def list_sessions(
    auth: AuthContext = Depends(require_user_or_api_key),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=250),
) -> SessionListResponse:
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
                    last_message_at=last_at.get(s.id),  # type: ignore[arg-type]
                    last_message_preview=preview_by.get(s.id),
                    message_count=count_by.get(s.id, 0),
                )
                for s in page_rows
            ]
            return total, summaries

    total, items = await _query()
    return SessionListResponse(total=total, items=items)


@limiter.limit("30/minute")
@router.post("", response_model=SessionResponse, status_code=status.HTTP_201_CREATED,
             summary="Create conversation session")
async def create_session(
    request: Request,
    req: SessionCreateRequest,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> SessionResponse:
    """Create a new conversation session for the authenticated user (TASK-02).

    Sessions are scoped by user_id (D-25). Readers can chat (D-23).
    """
    async def _create() -> SessionRecord:
        async with async_session_scope() as db:
            record = SessionRecord(
                user_id=auth.user_id,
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
    return _session_to_response(record)


@limiter.limit("60/minute")
@router.post(
    "/{session_id}/messages",
    response_model=SessionMessageResponse,
    summary="Send message and get response (streaming if Accept: text/event-stream)",
    responses={
        200: {
            "description": "Assistant response (JSON or SSE depending on Accept header)",
            "content": {
                "application/json": {
                    "schema": {"$ref": "#/components/schemas/SessionMessageResponse"},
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
async def post_message(
    session_id: str,
    req: SessionMessageRequest,
    request: Request,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> SessionMessageResponse | StreamingResponse:
    """Add a user message to a session and return the assistant response (TASK-03/TASK-04).

    If the client sends Accept: text/event-stream, awaits the async platform
    handle and streams the resolved summary as a single `token` event followed
    by a `done` event carrying the run_id. The assistant message is persisted
    after the response resolves (D-07).

    If Accept header is not text/event-stream, awaits the same handle and
    returns a JSON SessionMessageResponse.

    Returns 404 if session not found or belongs to another user (D-25).
    Returns 503 if platform not initialized.
    """
    accept = request.headers.get("accept", "")
    # One execution identity is allocated at the route boundary. The durable
    # user-message id supersedes this fallback as soon as its row is inserted.
    execution_id = str(uuid4())
    if MEDIA_TYPE_SSE in accept:
        return await _stream_message(session_id, req, request, auth, execution_id=execution_id)
    return await _sync_message(session_id, req, request, auth, execution_id=execution_id)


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
                return rec is not None and rec.user_id == auth.user_id

        exists = await _check_session()
        if not exists:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Session '{session_id}' not found or belongs to another user -- verify the session_id via POST /sessions")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Platform not initialized -- check server logs for startup errors and restart the API server",
        )

    async def _handle() -> SessionMessageRecord:
        nonlocal execution_id
        from sqlmodel import select

        async with async_session_scope() as db:
            sess_record = await db.get(SessionRecord, session_id)
            if sess_record is None or sess_record.user_id != auth.user_id:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Session '{session_id}' not found or belongs to another user -- verify the session_id via POST /sessions",
                )
            # req 25: load prior turns BEFORE inserting the new user
            # row so ``history`` is the conversation as it stood when
            # the operator's message arrived. dante receives the new
            # message separately via ``query=``.
            prior_stmt = (
                select(SessionMessageRecord)
                .where(SessionMessageRecord.session_id == session_id)
                .order_by(SessionMessageRecord.created_at)  # type: ignore[arg-type]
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

        # req 25: route through the platform ``dante`` console agent
        # instead of the ModuleRouter. dante proposes actions the
        # frontend executes on confirm; the session router itself
        # never enqueues a scan or writes to any module transcript.
        actions_payload: list[dict[str, object]] = []
        try:
            reply = await platform.console_reply(
                query=req.content,
                history=history,
                session_id=session_id,
                execution_id=execution_id,
                user_id=auth.user_id,
                team_id=auth.team_id,
            )
            response_text = (reply.text or "").strip()
            actions_payload = list(reply.actions)
            if not response_text:
                response_text = EMPTY_RESPONSE_TEXT
        except (LLMError, RuntimeError, ValueError, TypeError, KeyError, OSError) as exc:
            _log.exception("dante console_reply failed for session %s: %s", session_id, exc)
            response_text = "I encountered an error processing your request."
            actions_payload = []
        # dante does not trigger a background scan directly; the
        # frontend enqueues on operator confirm, so run_id stays None.
        response_run_id: str | None = None

        async with async_session_scope() as db:
            asst_msg = SessionMessageRecord(
                session_id=session_id,
                role="assistant",
                content=response_text,
                run_id=response_run_id,
                actions_json=json.dumps(actions_payload) if actions_payload else None,
            )
            db.add(asst_msg)
            # #52-3.2: flush populates the PK so the audit payload references
            # asst_msg.id, then stage the audit row and commit both in one
            # transaction. expire_on_commit=False keeps the cached scalars
            # readable after commit so _message_to_response needs no refresh.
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
                details={"message_id": asst_msg.id},
            )
            await db.commit()
            return asst_msg

    asst_msg = await _handle()
    return _message_to_response(asst_msg)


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

    # #60 global SSE ceiling: refuse new streams when ACTIVE_SSE is at
    # or above the configured cap.
    enforce_sse_cap()

    platform = request.app.state.platform

    async def _check_session() -> bool:
        async with async_session_scope() as db:
            rec = await db.get(SessionRecord, session_id)
            return rec is not None and rec.user_id == auth.user_id

    exists = await _check_session()
    if not exists:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Session '{session_id}' not found or belongs to another user -- verify the session_id via POST /sessions")

    if platform is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Platform not initialized -- check server logs for startup errors and restart the API server",
        )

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
        # req 25: route through the platform ``dante`` console agent
        # (see :meth:`AILAPlatform.console_reply`). Awaits the reply,
        # streams the text as one token event, then a done event
        # carrying the actions the frontend should render as confirm
        # buttons.
        # #60: count this live stream against the global SSE ceiling.
        # The try/finally guarantees .dec() runs on every exit path
        # including client disconnect (generator cancelled -> finally).
        ACTIVE_SSE.inc()
        try:
            actions_payload: list[dict[str, object]] = []
            try:
                reply = await platform.console_reply(
                    query=req.content,
                    history=history,
                    session_id=session_id,
                    execution_id=execution_id,
                    user_id=auth.user_id,
                    team_id=auth.team_id,
                )
                full_text = (reply.text or "").strip()
                actions_payload = list(reply.actions)
            except (LLMError, RuntimeError, ValueError, TypeError, KeyError, OSError) as exc:
                _log.exception(
                    "dante console_reply failed during SSE streaming for session %s: %s",
                    session_id,
                    exc,
                )
                full_text = "I encountered an error processing your request."
                actions_payload = []

            if not full_text:
                full_text = EMPTY_RESPONSE_TEXT

            yield f"data: {json.dumps({'token': full_text, 'type': 'token'})}\n\n"

            # Persist the assistant message once the response resolves (D-07).
            async with async_session_scope() as db:
                db.add(SessionMessageRecord(
                    session_id=session_id,
                    role="assistant",
                    content=full_text,
                    run_id=None,
                    actions_json=json.dumps(actions_payload) if actions_payload else None,
                ))
                await db.commit()

            yield (
                "data: "
                + json.dumps({
                    "type": "done",
                    "run_id": None,
                    "actions": actions_payload,
                })
                + "\n\n"
            )
        finally:
            ACTIVE_SSE.dec()

    return StreamingResponse(
        _stream_generator(),
        media_type=MEDIA_TYPE_SSE,
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/{session_id}/messages", response_model=SessionMessagesResponse,
            summary="Get session message history")
async def get_messages(
    session_id: str,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=250),
    auth: AuthContext = Depends(require_user_or_api_key),
) -> SessionMessagesResponse:
    """Return full message history for a session, ordered by created_at asc (TASK-05).

    Returns 404 if session not found or belongs to another user (D-25).
    """
    from sqlmodel import func, select

    async def _query() -> tuple[bool, int, list[SessionMessageRecord]]:
        async with async_session_scope() as db:
            sess_record = await db.get(SessionRecord, session_id)
            if sess_record is None or sess_record.user_id != auth.user_id:
                return False, 0, []
            count_stmt = select(func.count(SessionMessageRecord.id)).where(
                SessionMessageRecord.session_id == session_id,
            )
            total = int((await db.exec(count_stmt)).one())
            stmt = (
                select(SessionMessageRecord)
                .where(SessionMessageRecord.session_id == session_id)
                .order_by(SessionMessageRecord.created_at, SessionMessageRecord.id)  # type: ignore[arg-type]  # SQLModel column expression
                .offset((page - 1) * page_size)
                .limit(page_size)
            )
            return True, total, list((await db.exec(stmt)).all())

    found, total, rows = await _query()
    if not found:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Session '{session_id}' not found or belongs to another user -- verify the session_id via POST /sessions",
        )

    return SessionMessagesResponse(
        total=total,
        page=page,
        page_size=page_size,
        pages=math.ceil(total / page_size) if total > 0 else 0,
        items=[_message_to_response(r) for r in rows],
    )
