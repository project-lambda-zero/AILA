"""Transactional durable session turns and provider-checkpointed questions.

All mutating functions commit their own database transaction except
``append_session_event`` in :mod:`sessions.events`, whose contract is explicitly
caller-transactional. Queue integration receives only plain JSON-safe kwargs;
workers reload authoritative state by turn id rather than accepting models.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlmodel import col, select
from sqlmodel.ext.asyncio.session import AsyncSession

from aila.platform.contracts import utc_now
from aila.storage.db_models import (
    SessionAttachmentRecord,
    SessionMessageRecord,
    SessionOperationRecord,
    SessionQuestionRecord,
    SessionRecord,
    SessionTurnRecord,
)

from .attachments import bind_attachments
from .events import (
    SessionEventScopeError,
    append_session_record_event,
    session_event_stream_id,
)

__all__ = [
    "ACTIVE_TURN_STATUSES",
    "ActiveTurnConflictError",
    "IdempotencyConflictError",
    "InvalidTurnStateError",
    "QuestionNotFoundError",
    "QuestionSettlementConflictError",
    "QuestionSettlement",
    "SessionNotFoundError",
    "StaleTurnAttemptError",
    "TurnNotFoundError",
    "TurnSnapshot",
    "TurnSubmission",
    "active_turn",
    "append_turn_event",
    "ask_question",
    "bind_turn_task",
    "cancel_turn",
    "checkpoint_turn",
    "complete_turn",
    "fail_turn",
    "get_turn",
    "latest_turn",
    "request_cancellation",
    "session_cleanup_metadata",
    "settle_question",
    "start_turn",
    "submit_turn",
]

ACTIVE_TURN_STATUSES = frozenset({"queued", "running", "waiting_for_user", "cancelling"})
_MAX_ERROR_CHARS = 4000
_MAX_CONTENT_CHARS = 100_000

SessionNotFoundError = SessionEventScopeError


class TurnNotFoundError(LookupError):
    """The turn does not exist in the exact caller scope."""


class ActiveTurnConflictError(ValueError):
    """Another idempotency key already owns the session's active turn."""


class IdempotencyConflictError(ValueError):
    """An idempotency key was reused for different request content."""


class StaleTurnAttemptError(ValueError):
    """A worker attempt is not the currently fenced execution attempt."""


class InvalidTurnStateError(ValueError):
    """The requested transition is invalid for the durable turn state."""


class QuestionNotFoundError(LookupError):
    """The question does not exist in the exact caller scope."""


class QuestionSettlementConflictError(ValueError):
    """A question was already settled or its response violates its contract."""


@dataclass(frozen=True, slots=True)
class TurnSnapshot:
    id: str
    session_id: str
    user_id: str
    team_id: str | None
    role: str
    auth_type: str
    auth_snapshot: dict[str, Any]
    user_message_id: str
    assistant_message_id: str | None
    idempotency_key: str
    request_hash: str
    status: str
    task_id: str | None
    attempt: int
    provider_checkpoint: dict[str, Any] | None
    tool_steps_used: int
    error: str | None
    created_at: datetime
    updated_at: datetime
    started_at: datetime | None
    completed_at: datetime | None

    @classmethod
    def from_record(cls, record: SessionTurnRecord) -> TurnSnapshot:
        return cls(
            id=record.id,
            session_id=record.session_id,
            user_id=record.user_id,
            team_id=record.team_id,
            role=record.role,
            auth_type=record.auth_type,
            auth_snapshot=dict(record.auth_snapshot),
            user_message_id=record.user_message_id,
            assistant_message_id=record.assistant_message_id,
            idempotency_key=record.idempotency_key,
            request_hash=record.request_hash,
            status=record.status,
            task_id=record.task_id,
            attempt=record.attempt,
            provider_checkpoint=(
                dict(record.provider_checkpoint) if record.provider_checkpoint is not None else None
            ),
            tool_steps_used=record.tool_steps_used,
            error=record.error,
            created_at=record.created_at,
            updated_at=record.updated_at,
            started_at=record.started_at,
            completed_at=record.completed_at,
        )


@dataclass(frozen=True, slots=True)
class TurnSubmission:
    turn: TurnSnapshot
    created: bool
    task_kwargs: dict[str, Any]

    @property
    def enqueue_required(self) -> bool:
        return self.turn.task_id is None and self.turn.status in ACTIVE_TURN_STATUSES


@dataclass(frozen=True, slots=True)
class QuestionSettlement:
    question: SessionQuestionRecord
    turn: TurnSnapshot
    continuation_checkpoint: dict[str, Any]
    task_kwargs: dict[str, Any]


def _team_condition(model: type[Any], team_id: str | None):
    return col(model.team_id).is_(None) if team_id is None else model.team_id == team_id


def _json_object(value: dict[str, Any], label: str) -> dict[str, Any]:
    serialized = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    result = json.loads(serialized)
    if not isinstance(result, dict):
        raise TypeError(f"{label} must be a JSON object.")
    return result


def _request_hash(content: str, attachment_ids: list[str]) -> str:
    canonical = json.dumps(
        {"content": content, "attachment_ids": attachment_ids},
        ensure_ascii=False,
        allow_nan=False,
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _task_kwargs(turn: SessionTurnRecord) -> dict[str, Any]:
    # Every value is a JSON scalar. No SQLModel/Pydantic instance crosses ARQ.
    return {
        "turn_id": turn.id,
        "session_id": turn.session_id,
        "user_id": turn.user_id,
        "team_id": turn.team_id,
        "attempt": turn.attempt,
        "request_hash": turn.request_hash,
    }


async def _lock_session(
    db: AsyncSession,
    session_id: str,
    user_id: str,
    team_id: str | None,
) -> SessionRecord:
    record = (
        await db.exec(
            select(SessionRecord)
            .where(SessionRecord.id == session_id, SessionRecord.user_id == user_id)
            .where(_team_condition(SessionRecord, team_id))
            .with_for_update()
        )
    ).one_or_none()
    if record is None:
        raise SessionNotFoundError("Session was not found in the caller's scope.")
    return record


async def _lock_turn(
    db: AsyncSession,
    turn_id: str,
    user_id: str,
    team_id: str | None,
) -> SessionTurnRecord:
    record = (
        await db.exec(
            select(SessionTurnRecord)
            .where(SessionTurnRecord.id == turn_id, SessionTurnRecord.user_id == user_id)
            .where(_team_condition(SessionTurnRecord, team_id))
            .with_for_update()
        )
    ).one_or_none()
    if record is None:
        raise TurnNotFoundError("Turn was not found in the caller's scope.")
    return record


def _require_attempt(turn: SessionTurnRecord, expected_attempt: int) -> None:
    if turn.attempt != expected_attempt:
        raise StaleTurnAttemptError(
            f"Stale turn attempt {expected_attempt}; current attempt is {turn.attempt}."
        )


async def submit_turn(
    db: AsyncSession,
    *,
    session_id: str,
    user_id: str,
    team_id: str | None,
    role: str,
    auth_type: str,
    content: str,
    idempotency_key: str,
    attachment_ids: list[str] | None = None,
    home_team_id: str | None = None,
    icuhub_grant_id: str | None = None,
) -> TurnSubmission:
    """Idempotently persist the user message, queued turn, binding, and event."""
    if not content or len(content) > _MAX_CONTENT_CHARS:
        raise ValueError("Session message content must contain 1..100000 characters.")
    if not idempotency_key or len(idempotency_key) > 255 or not role or not auth_type:
        raise ValueError("Turn identity and idempotency fields are required and bounded.")
    attachments = attachment_ids or []
    request_hash = _request_hash(content, attachments)
    await _lock_session(db, session_id, user_id, team_id)
    existing = (
        await db.exec(
            select(SessionTurnRecord).where(
                SessionTurnRecord.session_id == session_id,
                SessionTurnRecord.user_id == user_id,
                SessionTurnRecord.idempotency_key == idempotency_key,
            )
        )
    ).one_or_none()
    if existing is not None:
        if existing.request_hash != request_hash:
            raise IdempotencyConflictError("Idempotency key was already used for a different request.")
        if existing.status not in {"failed", "cancelled"}:
            return TurnSubmission(TurnSnapshot.from_record(existing), False, _task_kwargs(existing))
        other_active = (
            await db.exec(
                select(SessionTurnRecord)
                .where(
                    SessionTurnRecord.session_id == session_id,
                    SessionTurnRecord.id != existing.id,
                    col(SessionTurnRecord.status).in_(ACTIVE_TURN_STATUSES),
                )
                .with_for_update()
            )
        ).one_or_none()
        if other_active is not None:
            raise ActiveTurnConflictError("Another turn is active; the failed turn cannot be retried yet.")
        now = utc_now()
        existing.status = "queued"
        existing.attempt += 1
        existing.task_id = None
        existing.error = None
        existing.provider_checkpoint = None
        existing.tool_steps_used = 0
        existing.assistant_message_id = None
        existing.completed_at = None
        existing.updated_at = now
        db.add(existing)
        session = await _lock_session(db, session_id, user_id, team_id)
        await append_session_record_event(
            db,
            session,
            event_type="turn.requeued",
            payload={"turn_id": existing.id, "attempt": existing.attempt, "request_hash": request_hash},
        )
        await db.commit()
        return TurnSubmission(TurnSnapshot.from_record(existing), False, _task_kwargs(existing))
    active = (
        await db.exec(
            select(SessionTurnRecord)
            .where(SessionTurnRecord.session_id == session_id, col(SessionTurnRecord.status).in_(ACTIVE_TURN_STATUSES))
            .with_for_update()
        )
    ).one_or_none()
    if active is not None:
        raise ActiveTurnConflictError("The session already has an active turn.")

    now = utc_now()
    user_message = SessionMessageRecord(
        session_id=session_id,
        role="user",
        content=content,
        parts_json=[{"type": "text", "text": content}],
        created_at=now,
    )
    turn = SessionTurnRecord(
        session_id=session_id,
        user_id=user_id,
        team_id=team_id,
        role=role,
        auth_type=auth_type,
        auth_snapshot={
            "role": role,
            "auth_type": auth_type,
            "team_id": team_id,
            "home_team_id": home_team_id,
            "icuhub_grant_id": icuhub_grant_id,
        },
        user_message_id=user_message.id,
        idempotency_key=idempotency_key,
        request_hash=request_hash,
        status="queued",
        attempt=1,
        created_at=now,
        updated_at=now,
    )
    user_message.turn_id = turn.id
    try:
        db.add(turn)
        await db.flush()
        db.add(user_message)
        await db.flush()
        bound = await bind_attachments(
            db,
            attachment_ids=attachments,
            user_id=user_id,
            team_id=team_id,
            session_id=session_id,
            turn_id=turn.id,
            message_id=user_message.id,
        )
        if bound:
            user_message.parts_json = [
                *user_message.parts_json,
                *(
                    {
                        "type": "attachment",
                        "attachment_id": item.id,
                        "filename": item.filename,
                        "media_type": item.media_type,
                        "sha256": item.sha256,
                    }
                    for item in bound
                ),
            ]
            db.add(user_message)
        session = await _lock_session(db, session_id, user_id, team_id)
        await append_session_record_event(
            db,
            session,
            event_type="turn.queued",
            payload={
                "turn_id": turn.id,
                "user_message_id": user_message.id,
                "request_hash": request_hash,
                "attachment_ids": [item.id for item in bound],
            },
        )
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        winner = (
            await db.exec(
                select(SessionTurnRecord).where(
                    SessionTurnRecord.session_id == session_id,
                    SessionTurnRecord.user_id == user_id,
                    SessionTurnRecord.idempotency_key == idempotency_key,
                )
            )
        ).one_or_none()
        if winner is not None:
            if winner.request_hash != request_hash:
                raise IdempotencyConflictError("Idempotency key request hash mismatch.") from exc
            return TurnSubmission(TurnSnapshot.from_record(winner), False, _task_kwargs(winner))
        if "uq_str_active_session" in str(exc.orig).lower():
            raise ActiveTurnConflictError("The session already has an active turn.") from exc
        raise
    return TurnSubmission(TurnSnapshot.from_record(turn), True, _task_kwargs(turn))


async def get_turn(
    db: AsyncSession,
    *,
    turn_id: str,
    user_id: str,
    team_id: str | None,
) -> TurnSnapshot:
    return TurnSnapshot.from_record(await _lock_turn(db, turn_id, user_id, team_id))


async def active_turn(
    db: AsyncSession,
    *,
    session_id: str,
    user_id: str,
    team_id: str | None,
) -> TurnSnapshot | None:
    await _lock_session(db, session_id, user_id, team_id)
    record = (
        await db.exec(
            select(SessionTurnRecord)
            .where(SessionTurnRecord.session_id == session_id, col(SessionTurnRecord.status).in_(ACTIVE_TURN_STATUSES))
            .order_by(col(SessionTurnRecord.created_at).desc())
        )
    ).one_or_none()
    return TurnSnapshot.from_record(record) if record is not None else None


async def latest_turn(
    db: AsyncSession,
    *,
    session_id: str,
    user_id: str,
    team_id: str | None,
) -> TurnSnapshot | None:
    await _lock_session(db, session_id, user_id, team_id)
    record = (
        await db.exec(
            select(SessionTurnRecord)
            .where(SessionTurnRecord.session_id == session_id)
            .order_by(col(SessionTurnRecord.created_at).desc(), col(SessionTurnRecord.id).desc())
            .limit(1)
        )
    ).one_or_none()
    return TurnSnapshot.from_record(record) if record is not None else None


async def bind_turn_task(
    db: AsyncSession,
    *,
    turn_id: str,
    user_id: str,
    team_id: str | None,
    task_id: str,
    expected_attempt: int = 1,
) -> TurnSnapshot:
    turn = await _lock_turn(db, turn_id, user_id, team_id)
    _require_attempt(turn, expected_attempt)
    if turn.status != "queued":
        raise InvalidTurnStateError("Only a queued turn can acquire its ARQ task id.")
    if not task_id or len(task_id) > 255:
        raise ValueError("A bounded ARQ task id is required.")
    if turn.task_id not in {None, task_id}:
        raise InvalidTurnStateError("The turn is already bound to another task.")
    turn.task_id = task_id
    turn.updated_at = utc_now()
    db.add(turn)
    await db.commit()
    return TurnSnapshot.from_record(turn)


async def start_turn(
    db: AsyncSession,
    *,
    turn_id: str,
    user_id: str,
    team_id: str | None,
    attempt: int,
    task_id: str | None = None,
) -> TurnSnapshot:
    turn = await _lock_turn(db, turn_id, user_id, team_id)
    if turn.status == "running" and turn.attempt == attempt:
        if task_id is not None and turn.task_id not in {None, task_id}:
            raise StaleTurnAttemptError("Running turn belongs to another ARQ task.")
        return TurnSnapshot.from_record(turn)
    _require_attempt(turn, attempt)
    if attempt < 1:
        raise StaleTurnAttemptError("Turn attempts are positive integers.")
    if turn.status != "queued":
        raise InvalidTurnStateError("Only a queued turn can start.")
    if turn.task_id is not None and task_id is not None and turn.task_id != task_id:
        raise StaleTurnAttemptError("Queued turn belongs to another ARQ task.")
    now = utc_now()
    turn.task_id = task_id or turn.task_id
    turn.status = "running"
    turn.started_at = turn.started_at or now
    turn.completed_at = None
    turn.error = None
    turn.updated_at = now
    db.add(turn)
    session = await _lock_session(db, turn.session_id, user_id, team_id)
    await append_session_record_event(
        db,
        session,
        event_type="turn.started",
        payload={"turn_id": turn.id, "attempt": attempt, "task_id": turn.task_id},
    )
    await db.commit()
    return TurnSnapshot.from_record(turn)


async def checkpoint_turn(
    db: AsyncSession,
    *,
    turn_id: str,
    user_id: str,
    team_id: str | None,
    expected_attempt: int,
    checkpoint: dict[str, Any],
    tool_steps_used: int,
    operation_records: list[SessionOperationRecord] | None = None,
) -> TurnSnapshot:
    turn = await _lock_turn(db, turn_id, user_id, team_id)
    _require_attempt(turn, expected_attempt)
    if turn.status != "running":
        raise InvalidTurnStateError("Only a running turn can checkpoint provider state.")
    if tool_steps_used < turn.tool_steps_used:
        raise ValueError("Tool step count cannot move backwards.")
    turn.provider_checkpoint = _json_object(checkpoint, "Provider checkpoint")
    turn.tool_steps_used = tool_steps_used
    turn.updated_at = utc_now()
    db.add(turn)
    await _stage_operation_records(db, turn, operation_records)
    await db.commit()
    return TurnSnapshot.from_record(turn)


async def append_turn_event(
    db: AsyncSession,
    *,
    turn_id: str,
    user_id: str,
    team_id: str | None,
    expected_attempt: int,
    event_type: str,
    payload: dict[str, Any],
):
    turn = await _lock_turn(db, turn_id, user_id, team_id)
    _require_attempt(turn, expected_attempt)
    if turn.status not in ACTIVE_TURN_STATUSES:
        raise InvalidTurnStateError("Terminal turns cannot append execution events.")
    session = await _lock_session(db, turn.session_id, user_id, team_id)
    event = await append_session_record_event(
        db,
        session,
        event_type=event_type,
        payload={"turn_id": turn.id, "attempt": expected_attempt, **_json_object(payload, "Event payload")},
    )
    await db.commit()
    return event


def _message_parts(content: str, parts: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    if parts is None:
        return [{"type": "text", "text": content}]
    serialized = json.dumps(parts, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    value = json.loads(serialized)
    if not isinstance(value, list) or any(not isinstance(part, dict) for part in value):
        raise TypeError("Message parts must be a JSON array of objects.")
    return value


async def _stage_operation_records(
    db: AsyncSession,
    turn: SessionTurnRecord,
    records: list[SessionOperationRecord] | None,
    *,
    message_id: str | None = None,
) -> list[str]:
    """Link new or previously checkpointed proposals without overwriting outcomes."""
    if records is None:
        return []
    if len(records) > 32:
        raise ValueError("A turn can persist at most 32 operation proposals at once.")
    operation_ids: list[str] = []
    new_operations: list[SessionOperationRecord] = []
    for proposed in records:
        if (
            proposed.session_id != turn.session_id
            or proposed.user_id != turn.user_id
            or proposed.team_id != turn.team_id
            or proposed.role != turn.role
            or proposed.auth_type != turn.auth_type
            or proposed.turn_id not in {None, turn.id}
            or (message_id is not None and proposed.message_id not in {None, message_id})
        ):
            raise InvalidTurnStateError("Operation proposal identity does not match the fenced turn.")
        stored = await db.get(SessionOperationRecord, proposed.id)
        operation = stored or proposed
        if stored is None:
            new_operations.append(operation)
        if stored is not None and (
            stored.session_id != proposed.session_id
            or stored.user_id != proposed.user_id
            or stored.team_id != proposed.team_id
            or stored.operation_id != proposed.operation_id
            or stored.idempotency_key != proposed.idempotency_key
            or stored.turn_id not in {None, turn.id}
        ):
            raise InvalidTurnStateError("Stored operation proposal identity conflicts with the turn.")
        operation.turn_id = turn.id
        if message_id is not None:
            if operation.message_id not in {None, message_id}:
                raise InvalidTurnStateError("Operation proposal is linked to another assistant message.")
            operation.message_id = message_id
        operation.updated_at = utc_now()
        db.add(operation)
        operation_ids.append(operation.id)
    await db.flush()
    if new_operations:
        session = await _lock_session(db, turn.session_id, turn.user_id, turn.team_id)
        for operation in new_operations:
            await append_session_record_event(
                db,
                session,
                event_type="operation.updated",
                payload={
                    "action_id": operation.id,
                    "turn_id": turn.id,
                    "message_id": operation.message_id,
                    "operation_id": operation.operation_id,
                    "status": operation.status,
                    "arguments": _json_object(operation.arguments, "Operation arguments"),
                    "fingerprint": operation.fingerprint,
                },
            )
    return operation_ids


async def complete_turn(
    db: AsyncSession,
    *,
    turn_id: str,
    user_id: str,
    team_id: str | None,
    expected_attempt: int,
    content: str,
    parts: list[dict[str, Any]] | None = None,
    run_id: str | None = None,
    tool_steps_used: int | None = None,
    operation_records: list[SessionOperationRecord] | None = None,
) -> TurnSnapshot:
    turn = await _lock_turn(db, turn_id, user_id, team_id)
    _require_attempt(turn, expected_attempt)
    if turn.status != "running":
        raise InvalidTurnStateError("Only a running turn can complete.")
    if not content and parts is None:
        raise ValueError("A completed assistant turn needs content or explicit rich parts.")
    if tool_steps_used is not None and tool_steps_used < turn.tool_steps_used:
        raise ValueError("Tool step count cannot move backwards.")
    now = utc_now()
    assistant = SessionMessageRecord(
        session_id=turn.session_id,
        turn_id=turn.id,
        role="assistant",
        content=content,
        parts_json=_message_parts(content, parts),
        run_id=run_id,
        created_at=now,
    )
    db.add(assistant)
    await db.flush()
    operation_ids = await _stage_operation_records(
        db,
        turn,
        operation_records,
        message_id=assistant.id,
    )
    turn.assistant_message_id = assistant.id
    turn.status = "completed"
    turn.completed_at = now
    turn.updated_at = now
    turn.error = None
    if tool_steps_used is not None:
        turn.tool_steps_used = tool_steps_used
    db.add(turn)
    session = await _lock_session(db, turn.session_id, user_id, team_id)
    await append_session_record_event(
        db,
        session,
        event_type="turn.completed",
        payload={
            "turn_id": turn.id,
            "attempt": expected_attempt,
            "assistant_message_id": assistant.id,
            "operation_ids": operation_ids,
            "tool_steps_used": turn.tool_steps_used,
        },
    )
    await db.commit()
    return TurnSnapshot.from_record(turn)


async def fail_turn(
    db: AsyncSession,
    *,
    turn_id: str,
    user_id: str,
    team_id: str | None,
    expected_attempt: int,
    error: str,
) -> TurnSnapshot:
    turn = await _lock_turn(db, turn_id, user_id, team_id)
    _require_attempt(turn, expected_attempt)
    if turn.status not in {"queued", "running"}:
        raise InvalidTurnStateError("Only queued or running turns can fail.")
    bounded_error = error.strip()[:_MAX_ERROR_CHARS]
    if not bounded_error:
        raise ValueError("A truthful failure reason is required.")
    now = utc_now()
    turn.status = "failed"
    turn.error = bounded_error
    turn.completed_at = now
    turn.updated_at = now
    db.add(turn)
    session = await _lock_session(db, turn.session_id, user_id, team_id)
    await append_session_record_event(
        db,
        session,
        event_type="turn.failed",
        payload={"turn_id": turn.id, "attempt": expected_attempt, "error": bounded_error},
    )
    await db.commit()
    return TurnSnapshot.from_record(turn)


async def request_cancellation(
    db: AsyncSession,
    *,
    turn_id: str,
    user_id: str,
    team_id: str | None,
    expected_attempt: int | None = None,
) -> TurnSnapshot:
    turn = await _lock_turn(db, turn_id, user_id, team_id)
    if expected_attempt is not None:
        _require_attempt(turn, expected_attempt)
    if turn.status in {"cancelled", "cancelling"}:
        return TurnSnapshot.from_record(turn)
    if turn.status not in ACTIVE_TURN_STATUSES:
        raise InvalidTurnStateError("A terminal turn cannot be cancelled.")
    now = utc_now()
    immediate = turn.status in {"queued", "waiting_for_user"}
    turn.status = "cancelled" if immediate else "cancelling"
    turn.completed_at = now if immediate else None
    turn.updated_at = now
    db.add(turn)
    if immediate:
        pending = (
            await db.exec(
                select(SessionQuestionRecord).where(
                    SessionQuestionRecord.turn_id == turn.id,
                    SessionQuestionRecord.status == "pending",
                )
            )
        ).all()
        for question in pending:
            question.status = "cancelled"
            question.updated_at = now
            question.settled_at = now
            db.add(question)
    session = await _lock_session(db, turn.session_id, user_id, team_id)
    await append_session_record_event(
        db,
        session,
        event_type="turn.cancelled" if immediate else "turn.cancellation_requested",
        payload={"turn_id": turn.id, "attempt": turn.attempt},
    )
    await db.commit()
    return TurnSnapshot.from_record(turn)


async def cancel_turn(
    db: AsyncSession,
    *,
    turn_id: str,
    user_id: str,
    team_id: str | None,
    expected_attempt: int,
) -> TurnSnapshot:
    turn = await _lock_turn(db, turn_id, user_id, team_id)
    _require_attempt(turn, expected_attempt)
    if turn.status == "cancelled":
        return TurnSnapshot.from_record(turn)
    if turn.status not in ACTIVE_TURN_STATUSES:
        raise InvalidTurnStateError("Only an active turn can acknowledge cancellation.")
    now = utc_now()
    turn.status = "cancelled"
    turn.completed_at = now
    turn.updated_at = now
    db.add(turn)
    pending = (
        await db.exec(
            select(SessionQuestionRecord).where(
                SessionQuestionRecord.turn_id == turn.id,
                SessionQuestionRecord.status == "pending",
            )
        )
    ).all()
    for question in pending:
        question.status = "cancelled"
        question.updated_at = now
        question.settled_at = now
        db.add(question)
    session = await _lock_session(db, turn.session_id, user_id, team_id)
    await append_session_record_event(
        db,
        session,
        event_type="turn.cancelled",
        payload={"turn_id": turn.id, "attempt": expected_attempt},
    )
    await db.commit()
    return TurnSnapshot.from_record(turn)


def _normalize_question_options(options: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if len(options) > 32:
        raise ValueError("A question can have at most 32 options.")
    normalized: list[dict[str, Any]] = []
    option_ids: set[str] = set()
    for option in options:
        if not isinstance(option, dict) or not set(option) <= {"id", "label", "description"}:
            raise ValueError("Question options must contain only id, label, and description.")
        option_id = option.get("id")
        label = option.get("label")
        description = option.get("description", "")
        if (
            not isinstance(option_id, str)
            or not option_id
            or len(option_id) > 128
            or option_id.strip() != option_id
            or option_id in option_ids
        ):
            raise ValueError("Question option IDs must be unique, trimmed, and bounded to 128 characters.")
        if not isinstance(label, str) or not label.strip() or len(label) > 512:
            raise ValueError("Question option labels must be non-blank and bounded to 512 characters.")
        if not isinstance(description, str) or len(description) > 4096:
            raise ValueError("Question option descriptions are bounded to 4096 characters.")
        option_ids.add(option_id)
        normalized.append({"id": option_id, "label": label, "description": description})
    return normalized


def _normalize_chat_answer(
    question: SessionQuestionRecord,
    response: dict[str, Any],
) -> tuple[dict[str, Any], str]:
    allowed = {"selected_option_ids", "freeform_text", "decline", "cancel"}
    if not set(response) <= allowed:
        raise QuestionSettlementConflictError("Answer contains unknown fields.")
    selected = response.get("selected_option_ids", [])
    freeform = response.get("freeform_text")
    decline = response.get("decline", False)
    cancel = response.get("cancel", False)
    if not isinstance(selected, list) or len(selected) > 32:
        raise QuestionSettlementConflictError("selected_option_ids must be a list of at most 32 IDs.")
    if any(not isinstance(value, str) or not value or len(value) > 128 for value in selected):
        raise QuestionSettlementConflictError("Selected option IDs must be non-empty bounded strings.")
    if len(set(selected)) != len(selected):
        raise QuestionSettlementConflictError("Selected option IDs must be unique.")
    if freeform is not None and (not isinstance(freeform, str) or len(freeform) > 4000):
        raise QuestionSettlementConflictError("freeform_text must be a string of at most 4000 characters.")
    if type(decline) is not bool or type(cancel) is not bool:
        raise QuestionSettlementConflictError("decline and cancel must be booleans.")
    if decline and cancel:
        raise QuestionSettlementConflictError("decline and cancel are mutually exclusive.")
    if (decline or cancel) and (selected or freeform is not None):
        raise QuestionSettlementConflictError("A declined or cancelled answer cannot contain a response.")
    normalized = {
        "selected_option_ids": list(selected),
        "freeform_text": freeform,
        "decline": decline,
        "cancel": cancel,
    }
    if decline or cancel:
        if not question.dismissible:
            raise QuestionSettlementConflictError("This question cannot be declined or cancelled.")
        return normalized, "cancelled" if cancel else "declined"
    if not selected and freeform is None:
        raise QuestionSettlementConflictError("An answer needs selected options or freeform_text.")
    if freeform is not None and not question.allow_freeform:
        raise QuestionSettlementConflictError("This question does not allow freeform_text.")
    if len(selected) > 1 and not question.multi_select:
        raise QuestionSettlementConflictError("This question does not allow multiple selected options.")
    option_ids = {option["id"] for option in question.options}
    if any(option_id not in option_ids for option_id in selected):
        raise QuestionSettlementConflictError("Selected option ID is not offered by this question.")
    return normalized, "answered"


async def ask_question(
    db: AsyncSession,
    *,
    turn_id: str,
    user_id: str,
    team_id: str | None,
    expected_attempt: int,
    provider_tool_call_id: str,
    prompt: str,
    options: list[dict[str, Any]],
    allow_freeform: bool,
    dismissible: bool,
    continuation_checkpoint: dict[str, Any],
    multi_select: bool = False,
) -> SessionQuestionRecord:
    turn = await _lock_turn(db, turn_id, user_id, team_id)
    _require_attempt(turn, expected_attempt)
    if turn.status != "running":
        raise InvalidTurnStateError("Only a running turn can ask a blocking question.")
    if not provider_tool_call_id or len(provider_tool_call_id) > 255:
        raise ValueError("Provider tool call id must contain 1..255 characters.")
    if not prompt.strip() or len(prompt) > 16384:
        raise ValueError("Question prompt must contain 1..16384 characters.")
    normalized_options = _normalize_question_options(options)
    if multi_select and not normalized_options:
        raise ValueError("multi_select requires at least one option.")
    if not normalized_options and not allow_freeform and not dismissible:
        raise ValueError("A question needs options, freeform input, or dismissal.")
    pending = (
        await db.exec(
            select(SessionQuestionRecord).where(
                SessionQuestionRecord.turn_id == turn.id,
                SessionQuestionRecord.status == "pending",
            )
        )
    ).one_or_none()
    if pending is not None:
        raise InvalidTurnStateError("The turn already has a pending question.")
    now = utc_now()
    question = SessionQuestionRecord(
        turn_id=turn.id,
        session_id=turn.session_id,
        user_id=user_id,
        team_id=team_id,
        provider_tool_call_id=provider_tool_call_id,
        prompt=prompt,
        options=normalized_options,
        allow_freeform=allow_freeform,
        multi_select=multi_select,
        dismissible=dismissible,
        created_at=now,
        updated_at=now,
    )
    db.add(question)
    await db.flush()
    checkpoint = _json_object(continuation_checkpoint, "Continuation checkpoint")
    checkpoint["pending_question"] = {
        "question_id": question.id,
        "provider_tool_call_id": provider_tool_call_id,
    }
    turn.provider_checkpoint = checkpoint
    turn.status = "waiting_for_user"
    turn.updated_at = now
    db.add(turn)
    session = await _lock_session(db, turn.session_id, user_id, team_id)
    await append_session_record_event(
        db,
        session,
        event_type="question.asked",
        payload={
            "turn_id": turn.id,
            "attempt": expected_attempt,
            "question_id": question.id,
            "provider_tool_call_id": provider_tool_call_id,
            "prompt": prompt,
            "options": normalized_options,
            "allow_freeform": allow_freeform,
            "multi_select": multi_select,
            "dismissible": dismissible,
        },
    )
    await db.commit()
    return question


async def settle_question(
    db: AsyncSession,
    *,
    question_id: str,
    user_id: str,
    team_id: str | None,
    expected_attempt: int,
    response: dict[str, Any],
) -> QuestionSettlement:
    """CAS-settle a pending question and fence its resume or cancellation."""
    question = (
        await db.exec(
            select(SessionQuestionRecord)
            .where(SessionQuestionRecord.id == question_id, SessionQuestionRecord.user_id == user_id)
            .where(_team_condition(SessionQuestionRecord, team_id))
            .with_for_update()
        )
    ).one_or_none()
    if question is None:
        raise QuestionNotFoundError("Question was not found in the caller's scope.")
    turn = await _lock_turn(db, question.turn_id, user_id, team_id)
    _require_attempt(turn, expected_attempt)
    if question.status != "pending" or turn.status != "waiting_for_user":
        raise QuestionSettlementConflictError("The question is no longer pending.")
    normalized, status = _normalize_chat_answer(question, response)
    checkpoint = _json_object(turn.provider_checkpoint or {}, "Stored continuation checkpoint")
    pending = checkpoint.get("pending_question")
    if not isinstance(pending, dict) or pending.get("question_id") != question.id:
        raise InvalidTurnStateError("Stored provider checkpoint does not match the pending question.")
    checkpoint.pop("pending_question")
    checkpoint["question_continuation"] = {
        "question_id": question.id,
        "provider_tool_call_id": question.provider_tool_call_id,
        "response": normalized,
    }
    now = utc_now()
    result = await db.exec(
        update(SessionQuestionRecord)
        .where(SessionQuestionRecord.id == question.id, col(SessionQuestionRecord.status) == "pending")
        .values(status=status, response=normalized, updated_at=now, settled_at=now)
    )
    if getattr(result, "rowcount", 0) != 1:
        await db.rollback()
        raise QuestionSettlementConflictError("The question was settled concurrently.")
    turn.provider_checkpoint = checkpoint
    turn.task_id = None
    turn.updated_at = now
    if status == "cancelled":
        turn.status = "cancelled"
        turn.completed_at = now
    else:
        turn.status = "queued"
        turn.attempt += 1
        turn.completed_at = None
    db.add(turn)
    session = await _lock_session(db, turn.session_id, user_id, team_id)
    await append_session_record_event(
        db,
        session,
        event_type="question.settled",
        payload={
            "turn_id": turn.id,
            "attempt": expected_attempt,
            "resume_attempt": turn.attempt,
            "question_id": question.id,
            "provider_tool_call_id": question.provider_tool_call_id,
            "status": status,
            "response": normalized,
        },
    )
    if status == "cancelled":
        await append_session_record_event(
            db,
            session,
            event_type="turn.cancelled",
            payload={"turn_id": turn.id, "attempt": expected_attempt},
        )
    await db.commit()
    await db.refresh(question)
    return QuestionSettlement(question, TurnSnapshot.from_record(turn), checkpoint, _task_kwargs(turn))


async def session_cleanup_metadata(
    db: AsyncSession,
    *,
    session_id: str,
    user_id: str,
    team_id: str | None,
) -> dict[str, Any]:
    """Return every database/raw-object identity needed for cascade deletion/export."""
    await _lock_session(db, session_id, user_id, team_id)
    turns = (
        await db.exec(
            select(SessionTurnRecord)
            .where(SessionTurnRecord.session_id == session_id, SessionTurnRecord.user_id == user_id)
            .where(_team_condition(SessionTurnRecord, team_id))
        )
    ).all()
    messages = (
        await db.exec(select(SessionMessageRecord).where(SessionMessageRecord.session_id == session_id))
    ).all()
    operations = (
        await db.exec(
            select(SessionOperationRecord)
            .where(SessionOperationRecord.session_id == session_id, SessionOperationRecord.user_id == user_id)
            .where(_team_condition(SessionOperationRecord, team_id))
        )
    ).all()
    questions = (
        await db.exec(
            select(SessionQuestionRecord)
            .where(SessionQuestionRecord.session_id == session_id, SessionQuestionRecord.user_id == user_id)
            .where(_team_condition(SessionQuestionRecord, team_id))
        )
    ).all()
    attachments = (
        await db.exec(
            select(SessionAttachmentRecord)
            .where(SessionAttachmentRecord.session_id == session_id, SessionAttachmentRecord.user_id == user_id)
            .where(_team_condition(SessionAttachmentRecord, team_id))
        )
    ).all()
    return {
        "session_id": session_id,
        "turn_ids": [record.id for record in turns],
        "message_ids": [record.id for record in messages],
        "operation_ids": [record.id for record in operations],
        "question_ids": [record.id for record in questions],
        "attachment_ids": [record.id for record in attachments],
        "storage_keys": [record.storage_key for record in attachments],
        "event_stream_id": session_event_stream_id(session_id),
        "cascade": {
            "turn_messages": True,
            "turn_operations": True,
            "turn_questions": True,
            "attachment_chunks": True,
        },
    }
