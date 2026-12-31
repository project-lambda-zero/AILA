"""Durable ARQ execution for conversation turns.

Only opaque turn identity crosses the queue. Every attempt reloads the turn,
revalidates its principal, and executes Dante with an operation-capable ASGI
application. Client disconnects have no relationship to this worker lifetime.
"""
from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import logging
from collections.abc import Sequence
from importlib import import_module
from typing import Any
from uuid import NAMESPACE_URL, uuid5

from fastapi import HTTPException
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import col, select

from aila.api.auth import AuthContext, TeamContext, _requested_team_scope
from aila.api.constants import ROLE_ADMIN
from aila.platform.agents.dante.agent import DanteReply
from aila.platform.contracts import utc_now
from aila.platform.exceptions import AILAError
from aila.platform.operations.models import OperationContext, OperationProposal
from aila.platform.operations.policy import sanitize_error_text
from aila.platform.runtime import get_worker_platform
from aila.platform.services.icuhub import resolve_icuhub_principal
from aila.platform.sessions.attachments import (
    SessionAttachmentService,
    attachment_storage_root,
)
from aila.platform.sessions.contracts import (
    ChatAnswer,
    ChatAttachmentRange,
    ChatExecutionHooks,
    ChatProviderCheckpoint,
    ChatQuestion,
    ChatToolEvent,
    ChatTurnResume,
    ChatTurnSuspended,
)
from aila.platform.sessions.service import (
    InvalidTurnStateError,
    StaleTurnAttemptError,
    TurnNotFoundError,
    TurnSnapshot,
    append_turn_event,
    ask_question,
    cancel_turn,
    checkpoint_turn,
    complete_turn,
    fail_turn,
    get_turn,
    start_turn,
    turn_ancestry_ids,
)
from aila.platform.tasks.context import TaskContext
from aila.platform.tasks.template import platform_task
from aila.storage.database import async_session_scope
from aila.storage.db_models import (
    ApiKeyRecord,
    SessionMessageRecord,
    SessionOperationRecord,
    UserRecord,
)

__all__ = ["run_chat_turn"]

_log = logging.getLogger(__name__)
_EMPTY_RESPONSE_TEXT = (
    "The model returned an empty response. Try again, or rephrase the request."
)
_DELTA_FLUSH_CHARS = 2048
_DELTA_FLUSH_SECONDS = 0.075
_CANCEL_POLL_SECONDS = 0.25
_EXPECTED_CHAT_ERRORS = (
    AILAError,
    SQLAlchemyError,
    OSError,
    TimeoutError,
    RuntimeError,
    ValueError,
    TypeError,
    LookupError,
)
_CHAT_ASGI_APP: Any | None = None


async def _operation_app() -> Any:
    global _CHAT_ASGI_APP
    platform = await get_worker_platform()
    if _CHAT_ASGI_APP is None:
        create_app = import_module("aila.api.app").create_app
        _CHAT_ASGI_APP = create_app()
    _CHAT_ASGI_APP.state.platform = platform
    return _CHAT_ASGI_APP, platform


async def _revalidate_principal(turn: TurnSnapshot) -> AuthContext:
    """Rebuild a live principal without retaining bearer, cookie, or key bytes."""
    async with async_session_scope(
        team_context=TeamContext(team_id=None, is_admin=True)
    ) as db:
        if turn.auth_type == "user":
            principal: UserRecord | ApiKeyRecord | None = await db.get(UserRecord, turn.user_id)
            active = isinstance(principal, UserRecord) and principal.is_active
        elif turn.auth_type == "api_key":
            principal = await db.get(ApiKeyRecord, turn.user_id)
            active = isinstance(principal, ApiKeyRecord) and principal.revoked_at is None
        else:
            raise PermissionError("Unknown chat turn authentication type")
        if not active or principal is None:
            raise PermissionError("The chat turn principal is inactive or revoked")
        role = principal.role
        home_team_id = principal.team_id

    snapshot_home = turn.auth_snapshot.get("home_team_id")
    if role != turn.role or home_team_id != snapshot_home:
        raise PermissionError("The chat turn principal role or home team changed")
    try:
        scoped_team = await _requested_team_scope(
            auth_type=turn.auth_type,
            user_id=turn.user_id,
            home_team_id=home_team_id,
            role=role,
            requested_team_id=turn.team_id if turn.auth_type == "user" else None,
        )
    except HTTPException as exc:
        raise PermissionError("The chat turn team scope is no longer authorized") from exc
    if scoped_team != turn.team_id:
        raise PermissionError("The chat turn team scope is no longer authorized")
    grant_id = turn.auth_snapshot.get("icuhub_grant_id")
    if isinstance(grant_id, str) and grant_id:
        grant_principal = await resolve_icuhub_principal(
            turn.user_id,
            team_id=turn.team_id,
            grant_id=grant_id,
        )
        if grant_principal.grant_id != grant_id:
            raise PermissionError("The chat turn personal grant changed")
    return AuthContext(
        user_id=turn.user_id,
        role=role,
        auth_type=turn.auth_type,
        team_id=scoped_team,
        home_team_id=home_team_id,
        is_platform_admin=role == ROLE_ADMIN and home_team_id is None,
    )


def _operation_idempotency_key(turn: TurnSnapshot, proposal: OperationProposal) -> str:
    canonical = json.dumps(
        proposal.arguments,
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    identity = (
        f"{turn.user_id}:{turn.session_id}:{turn.user_message_id}:"
        f"{proposal.descriptor.operation_id}:{proposal.fingerprint}:{canonical}"
    )
    return f"session-operation:{hashlib.sha256(identity.encode('utf-8')).hexdigest()}"


def _operation_records(
    turn: TurnSnapshot,
    proposals: Sequence[OperationProposal],
) -> list[SessionOperationRecord]:
    records: dict[str, SessionOperationRecord] = {}
    for proposal in proposals:
        key = _operation_idempotency_key(turn, proposal)
        action_id = str(uuid5(NAMESPACE_URL, key))
        if action_id in records:
            continue
        descriptor = proposal.descriptor
        now = utc_now()
        records[action_id] = SessionOperationRecord(
            id=action_id,
            session_id=turn.session_id,
            turn_id=turn.id,
            user_id=turn.user_id,
            team_id=turn.team_id,
            role=turn.role,
            auth_type=turn.auth_type,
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
            idempotency_key=key,
            status="pending",
            created_at=now,
            updated_at=now,
        )
    return list(records.values())


def _checkpoint_proposals(checkpoint: ChatProviderCheckpoint) -> list[OperationProposal]:
    raw = checkpoint.metadata.get("proposals", [])
    if not isinstance(raw, list):
        raise ValueError("Checkpoint proposals must be a list")
    return [OperationProposal.model_validate(item) for item in raw]


class _TurnExecutionHooks(ChatExecutionHooks):
    def __init__(self, turn: TurnSnapshot) -> None:
        self.turn = turn
        self.latest_tool_steps = turn.tool_steps_used
        self.operation_records: list[SessionOperationRecord] = []
        self._parts: list[str] = []
        self._streamed_parts: list[str] = []
        self._flush_lock = asyncio.Lock()
        self._flush_task: asyncio.Task[None] | None = None
        self._flush_error: BaseException | None = None
        self._closed = False

    @property
    def streamed_text(self) -> str:
        return "".join(self._streamed_parts)

    def on_delta(self, delta: str) -> None:
        if self._closed:
            raise RuntimeError("Cannot append assistant text after turn closure")
        if self._flush_error is not None:
            raise self._flush_error
        if not delta:
            return
        self._parts.append(delta)
        self._streamed_parts.append(delta)
        if self._flush_task is None or self._flush_task.done():
            delay = 0.0 if sum(map(len, self._parts)) >= _DELTA_FLUSH_CHARS else _DELTA_FLUSH_SECONDS
            self._flush_task = asyncio.create_task(self._delayed_flush(delay))

    async def _delayed_flush(self, delay: float) -> None:
        try:
            if delay:
                await asyncio.sleep(delay)
            await self._flush()
        except asyncio.CancelledError:
            raise
        except _EXPECTED_CHAT_ERRORS as exc:
            self._flush_error = exc
            _log.error("assistant delta flush failed for turn %s", self.turn.id, exc_info=True)

    def _raise_flush_error(self) -> None:
        if self._flush_error is not None:
            raise self._flush_error

    async def _flush(self) -> None:
        async with self._flush_lock:
            self._raise_flush_error()
            if not self._parts:
                return
            delta = "".join(self._parts)
            self._parts.clear()
            try:
                async with async_session_scope() as db:
                    await append_turn_event(
                        db,
                        turn_id=self.turn.id,
                        user_id=self.turn.user_id,
                        team_id=self.turn.team_id,
                        expected_attempt=self.turn.attempt,
                        event_type="assistant.delta",
                        payload={"delta": delta},
                    )
            except (Exception, asyncio.CancelledError):
                self._parts.insert(0, delta)
                raise

    async def flush(self) -> None:
        current = self._flush_task
        if current is not None and current is not asyncio.current_task():
            await current
            self._raise_flush_error()
        await self._flush()

    async def close(self) -> None:
        if self._closed:
            return
        await self.flush()
        self._closed = True

    async def on_checkpoint(self, checkpoint: ChatProviderCheckpoint) -> None:
        await self.flush()
        proposals = _checkpoint_proposals(checkpoint)
        self.operation_records = _operation_records(self.turn, proposals)
        async with async_session_scope() as db:
            self.turn = await checkpoint_turn(
                db,
                turn_id=self.turn.id,
                user_id=self.turn.user_id,
                team_id=self.turn.team_id,
                expected_attempt=self.turn.attempt,
                checkpoint=checkpoint.model_dump(mode="json"),
                tool_steps_used=checkpoint.tool_steps,
                operation_records=self.operation_records,
            )
        self.latest_tool_steps = checkpoint.tool_steps

    async def on_tool_event(self, event: ChatToolEvent) -> None:
        await self.flush()
        async with async_session_scope() as db:
            await append_turn_event(
                db,
                turn_id=self.turn.id,
                user_id=self.turn.user_id,
                team_id=self.turn.team_id,
                expected_attempt=self.turn.attempt,
                event_type=f"tool.{event.phase}",
                payload=event.model_dump(mode="json"),
            )

    async def ask_user(
        self,
        *,
        question: ChatQuestion,
        tool_call_id: str,
        checkpoint: ChatProviderCheckpoint,
    ) -> None:
        await self.flush()
        async with async_session_scope() as db:
            await ask_question(
                db,
                turn_id=self.turn.id,
                user_id=self.turn.user_id,
                team_id=self.turn.team_id,
                expected_attempt=self.turn.attempt,
                provider_tool_call_id=tool_call_id,
                prompt=question.prompt,
                options=[option.model_dump(mode="json") for option in question.options],
                allow_freeform=question.freeform,
                dismissible=question.dismissible,
                multi_select=question.multi_select,
                continuation_checkpoint=checkpoint.model_dump(mode="json"),
            )

    async def read_attachment(
        self,
        *,
        attachment_id: str,
        chunk: int | None,
        range: ChatAttachmentRange | None,
    ) -> str:
        if range is not None and chunk is None:
            raise ValueError("An attachment character range requires an explicit chunk")
        service = SessionAttachmentService(attachment_storage_root())
        async with async_session_scope() as db:
            record = await service.get(
                db,
                attachment_id=attachment_id,
                user_id=self.turn.user_id,
                team_id=self.turn.team_id,
            )
            if (
                record.session_id != self.turn.session_id
                or record.turn_id != self.turn.id
                or record.message_id != self.turn.user_message_id
            ):
                raise PermissionError("The attachment is not bound to this chat turn")
            page = await service.read_chunks(
                db,
                attachment_id=attachment_id,
                user_id=self.turn.user_id,
                team_id=self.turn.team_id,
                after_sequence=(chunk - 1) if chunk is not None else 0,
                limit=1 if chunk is not None else 4,
            )
        if not page.chunks:
            raise LookupError("The requested attachment chunk does not exist")
        if chunk is not None and page.chunks[0].sequence != chunk:
            raise LookupError("The requested attachment chunk does not exist")
        if range is not None:
            view = page.chunks[0]
            return view.content[range.start:range.end]
        return "\n".join(
            json.dumps(
                {"sequence": view.sequence, "source": view.source_locator, "text": view.content},
                ensure_ascii=False,
                separators=(",", ":"),
            )
            for view in page.chunks
        )


async def _execution_messages(turn: TurnSnapshot) -> tuple[str, list[dict[str, str]]]:
    async with async_session_scope() as db:
        selected_turn_ids = await turn_ancestry_ids(
            db,
            session_id=turn.session_id,
            turn_id=turn.id,
            user_id=turn.user_id,
            team_id=turn.team_id,
        )
        rows = list(
            (
                await db.exec(
                    select(SessionMessageRecord)
                    .where(SessionMessageRecord.session_id == turn.session_id)
                    .where(
                        col(SessionMessageRecord.turn_id).is_(None)
                        | col(SessionMessageRecord.turn_id).in_(selected_turn_ids)
                    )
                    .order_by(col(SessionMessageRecord.created_at), col(SessionMessageRecord.id))
                )
            ).all()
        )
    user = next((row for row in rows if row.id == turn.user_message_id), None)
    if user is None or user.role != "user":
        raise InvalidTurnStateError("The durable user message is missing")
    history = [
        {"role": row.role, "content": row.content}
        for row in rows
        if row.id != user.id and row.role in ("user", "assistant") and row.content
    ]
    return user.content, history


def _resume_contract(turn: TurnSnapshot) -> ChatTurnResume | None:
    raw = dict(turn.provider_checkpoint or {})
    continuation = raw.pop("question_continuation", None)
    if continuation is None:
        return None
    if not isinstance(continuation, dict):
        raise InvalidTurnStateError("Question continuation is malformed")
    tool_call_id = continuation.get("provider_tool_call_id")
    response = continuation.get("response")
    if not isinstance(tool_call_id, str) or not isinstance(response, dict):
        raise InvalidTurnStateError("Question continuation identity is malformed")
    try:
        answer = ChatAnswer.model_validate(response)
    except (TypeError, ValueError) as exc:
        raise InvalidTurnStateError("Question continuation response is malformed") from exc
    return ChatTurnResume(
        checkpoint=ChatProviderCheckpoint.model_validate(raw),
        tool_call_id=tool_call_id,
        answer=answer,
    )


async def _watch_cancellation(
    turn: TurnSnapshot,
    execution: asyncio.Task[DanteReply],
    requested: asyncio.Event,
) -> None:
    while not execution.done():
        await asyncio.sleep(_CANCEL_POLL_SECONDS)
        try:
            async with async_session_scope() as db:
                current = await get_turn(
                    db,
                    turn_id=turn.id,
                    user_id=turn.user_id,
                    team_id=turn.team_id,
                )
        except (TurnNotFoundError, LookupError):
            current = None
        if current is None or current.status in {"cancelling", "cancelled"}:
            requested.set()
            execution.cancel()
            return


async def _fail_turn(turn: TurnSnapshot, exc: BaseException) -> None:
    message = sanitize_error_text(f"{type(exc).__name__}: {exc}")
    try:
        async with async_session_scope() as db:
            await fail_turn(
                db,
                turn_id=turn.id,
                user_id=turn.user_id,
                team_id=turn.team_id,
                expected_attempt=turn.attempt,
                error=message,
            )
    except (InvalidTurnStateError, StaleTurnAttemptError, TurnNotFoundError, LookupError):
        _log.info("turn %s changed or disappeared before failure persistence", turn.id)


@platform_task(
    track="sessions",
    module_id="__platform__",
    max_tries=1,
    timeout_s=3600.0,
)
async def run_chat_turn(
    ctx: TaskContext,
    *,
    turn_id: str,
    session_id: str,
    user_id: str,
    team_id: str | None,
    attempt: int,
    request_hash: str,
) -> dict[str, Any]:
    """Execute one fenced initial or question-continuation chat attempt."""
    loaded: TurnSnapshot | None = None
    try:
        async with async_session_scope() as db:
            loaded = await get_turn(
                db,
                turn_id=turn_id,
                user_id=user_id,
                team_id=team_id,
            )
        if (
            loaded.session_id != session_id
            or loaded.request_hash != request_hash
            or ctx.task_id == ""
            or ctx.user_id != user_id
            or ctx.team_id != team_id
            or attempt != loaded.attempt
        ):
            raise StaleTurnAttemptError("Queued chat identity does not match durable state")
        auth = await _revalidate_principal(loaded)
        async with async_session_scope() as db:
            turn = await start_turn(
                db,
                turn_id=turn_id,
                user_id=user_id,
                team_id=team_id,
                attempt=attempt,
                task_id=ctx.task_id,
            )
    except (InvalidTurnStateError, StaleTurnAttemptError, TurnNotFoundError, LookupError) as exc:
        _log.info("chat attempt rejected before execution: %s", type(exc).__name__)
        return {"turn_id": turn_id, "status": "stale"}
    except _EXPECTED_CHAT_ERRORS as exc:
        if loaded is not None:
            await _fail_turn(loaded, exc)
            return {"turn_id": turn_id, "status": "failed"}
        raise

    try:
        app, platform = await _operation_app()
        query, history = await _execution_messages(turn)
        resume = _resume_contract(turn)
    except _EXPECTED_CHAT_ERRORS as exc:
        _log.exception("chat turn %s setup failed", turn.id)
        await _fail_turn(turn, exc)
        return {"turn_id": turn.id, "status": "failed"}
    hooks = _TurnExecutionHooks(turn)
    context = OperationContext(
        user_id=auth.user_id,
        team_id=auth.team_id,
        role=auth.role,
        auth_type=auth.auth_type,
        is_platform_admin=auth.is_platform_admin,
        asgi_app=app,
        auth_headers={},
        session_id=turn.session_id,
        message_id=turn.user_message_id,
        idempotency_key=f"dante:{turn.session_id}:{turn.user_message_id}",
        icuhub_grant_id=(
            turn.auth_snapshot.get("icuhub_grant_id")
            if isinstance(turn.auth_snapshot.get("icuhub_grant_id"), str)
            else None
        ),
    )
    cancellation_requested = asyncio.Event()
    execution = asyncio.create_task(platform.console_reply(
        query=query,
        history=history,
        session_id=turn.session_id,
        execution_id=turn.user_message_id,
        operation_context=context,
        on_delta=hooks.on_delta,
        execution_hooks=hooks,
        resume=resume,
        run_id=ctx.task_id,
    ))
    watcher = asyncio.create_task(_watch_cancellation(turn, execution, cancellation_requested))
    try:
        reply = await execution
        streamed = hooks.streamed_text
        full_text = (reply.text or "").strip()
        if not full_text and not reply.actions:
            full_text = _EMPTY_RESPONSE_TEXT
        if streamed and full_text != streamed:
            if full_text.startswith(streamed):
                hooks.on_delta(full_text[len(streamed):])
            else:
                raise RuntimeError("Provider deltas did not match the durable final response")
        elif not streamed and full_text:
            hooks.on_delta(full_text)
        await hooks.close()
        hooks.operation_records = _operation_records(turn, reply.actions)
        operation_parts = [
            {
                "type": "operation",
                "action_id": record.id,
                "operation_id": record.operation_id,
                "status": record.status,
            }
            for record in hooks.operation_records
        ]
        async with async_session_scope() as db:
            completed = await complete_turn(
                db,
                turn_id=turn.id,
                user_id=turn.user_id,
                team_id=turn.team_id,
                expected_attempt=turn.attempt,
                content=full_text,
                parts=[
                    *([{"type": "text", "text": full_text}] if full_text else []),
                    *operation_parts,
                ],
                run_id=ctx.task_id,
                tool_steps_used=hooks.latest_tool_steps,
                operation_records=hooks.operation_records,
            )
        return {
            "turn_id": turn.id,
            "status": completed.status,
            "assistant_message_id": completed.assistant_message_id,
        }
    except ChatTurnSuspended:
        await hooks.close()
        return {"turn_id": turn.id, "status": "waiting_for_user"}
    except asyncio.CancelledError:
        with contextlib.suppress(*_EXPECTED_CHAT_ERRORS):
            await hooks.close()
        if cancellation_requested.is_set():
            with contextlib.suppress(InvalidTurnStateError, StaleTurnAttemptError, TurnNotFoundError):
                async with async_session_scope() as db:
                    await cancel_turn(
                        db,
                        turn_id=turn.id,
                        user_id=turn.user_id,
                        team_id=turn.team_id,
                        expected_attempt=turn.attempt,
                    )
            return {"turn_id": turn.id, "status": "cancelled"}
        await _fail_turn(turn, RuntimeError("Chat worker execution was interrupted"))
        raise
    except _EXPECTED_CHAT_ERRORS as exc:
        with contextlib.suppress(*_EXPECTED_CHAT_ERRORS):
            await hooks.close()
        _log.exception("chat turn %s failed", turn.id)
        await _fail_turn(turn, exc)
        return {"turn_id": turn.id, "status": "failed"}
    finally:
        watcher.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await watcher
