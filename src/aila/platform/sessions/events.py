"""Session event stream identity, scoped append, and replay helpers."""
from __future__ import annotations

import json
from typing import Any

from sqlmodel import col, select
from sqlmodel.ext.asyncio.session import AsyncSession

from aila.platform.events.outbox import append_event, create_stream, read_events
from aila.storage.db_models import SessionRecord
from aila.storage.event_models import EventEnvelope, EventStreamRecord

__all__ = [
    "SESSION_EVENT_MODULE",
    "SessionEventScopeError",
    "append_session_event",
    "append_session_record_event",
    "ensure_session_event_stream",
    "read_session_events",
    "session_event_stream_id",
]

SESSION_EVENT_MODULE = "__platform__"


class SessionEventScopeError(LookupError):
    """The session does not exist in the exact caller user/team scope."""


def session_event_stream_id(session_id: str) -> str:
    return f"session:{session_id}"


def _team_condition(team_id: str | None):
    return col(SessionRecord.team_id).is_(None) if team_id is None else SessionRecord.team_id == team_id


async def _owned_session(
    db: AsyncSession,
    session_id: str,
    user_id: str,
    team_id: str | None,
    *,
    for_update: bool = False,
) -> SessionRecord:
    statement = select(SessionRecord).where(
        SessionRecord.id == session_id,
        SessionRecord.user_id == user_id,
        _team_condition(team_id),
    )
    if for_update:
        statement = statement.with_for_update()
    record = (await db.exec(statement)).one_or_none()
    if record is None:
        raise SessionEventScopeError("Session was not found in the caller's scope.")
    return record


async def ensure_session_event_stream(
    db: AsyncSession,
    record: SessionRecord,
) -> EventStreamRecord:
    stream_id = session_event_stream_id(record.id)
    stream = (await db.exec(select(EventStreamRecord).where(EventStreamRecord.id == stream_id))).one_or_none()
    if stream is not None:
        if stream.module_id != SESSION_EVENT_MODULE or stream.team_id != record.team_id:
            raise ValueError("Session event stream ownership does not match the session.")
        return stream
    await create_stream(
        db,
        stream_id=stream_id,
        team_id=record.team_id,  # type: ignore[arg-type] -- platform scope is deliberately NULL
        module_id=SESSION_EVENT_MODULE,
    )
    await db.flush()
    return (await db.exec(select(EventStreamRecord).where(EventStreamRecord.id == stream_id))).one()


def _event_payload(payload: dict[str, Any]) -> dict[str, Any]:
    serialized = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    result = json.loads(serialized)
    if not isinstance(result, dict):
        raise TypeError("Session event payload must be a JSON object.")
    return result


async def append_session_record_event(
    db: AsyncSession,
    record: SessionRecord,
    *,
    event_type: str,
    payload: dict[str, Any],
) -> EventEnvelope:
    if not event_type or len(event_type) > 128:
        raise ValueError("Session event type must contain 1..128 characters.")
    await ensure_session_event_stream(db, record)
    return await append_event(
        db,
        stream_id=session_event_stream_id(record.id),
        team_id=record.team_id,  # type: ignore[arg-type] -- platform scope is deliberately NULL
        module_id=SESSION_EVENT_MODULE,
        event_type=event_type,
        payload=_event_payload(payload),
    )


async def append_session_event(
    db: AsyncSession,
    *,
    session_id: str,
    user_id: str,
    team_id: str | None,
    event_type: str,
    payload: dict[str, Any],
) -> EventEnvelope:
    """Append in the caller transaction; no independent commit is performed."""
    record = await _owned_session(db, session_id, user_id, team_id, for_update=True)
    return await append_session_record_event(db, record, event_type=event_type, payload=payload)


async def read_session_events(
    db: AsyncSession,
    *,
    session_id: str,
    user_id: str,
    team_id: str | None,
    after_sequence: int = 0,
    limit: int = 500,
) -> list[EventEnvelope]:
    await _owned_session(db, session_id, user_id, team_id)
    stream = (
        await db.exec(
            select(EventStreamRecord).where(EventStreamRecord.id == session_event_stream_id(session_id))
        )
    ).one_or_none()
    if stream is None:
        return []
    if stream.module_id != SESSION_EVENT_MODULE or stream.team_id != team_id:
        raise SessionEventScopeError("Session event stream scope mismatch.")
    return await read_events(
        db,
        stream_id=stream.id,
        after_sequence=after_sequence,
        limit=limit,
    )
