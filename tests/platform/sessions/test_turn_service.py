"""Behavioral tests for durable turns and provider-checkpointed questions."""
from __future__ import annotations

import json

import pytest
from sqlalchemy.exc import IntegrityError
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from aila.platform.sessions import (
    ActiveTurnConflictError,
    IdempotencyConflictError,
    QuestionSettlementConflictError,
    SessionNotFoundError,
    StaleTurnAttemptError,
    TurnNotFoundError,
    active_turn,
    append_turn_event,
    ask_question,
    bind_turn_task,
    checkpoint_turn,
    complete_turn,
    fail_turn,
    latest_turn,
    read_session_events,
    settle_question,
    start_turn,
    submit_turn,
)
from aila.storage.db_models import (
    SessionMessageRecord,
    SessionOperationRecord,
    SessionRecord,
    SessionTurnRecord,
)


async def _session(db: AsyncSession, *, user_id: str = "alice", team_id: str | None = "team-a") -> None:
    db.add(SessionRecord(id="session-1", user_id=user_id, team_id=team_id, title="Chat"))
    await db.commit()


async def _submit(db: AsyncSession, key: str = "request-1", content: str = "hello"):
    return await submit_turn(
        db,
        session_id="session-1",
        user_id="alice",
        team_id="team-a",
        role="operator",
        auth_type="user",
        content=content,
        idempotency_key=key,
    )


@pytest.mark.asyncio
async def test_submission_is_idempotent_and_scope_exact(session_db: AsyncSession) -> None:
    await _session(session_db)
    first = await _submit(session_db)
    assert first.created and first.enqueue_required
    assert first.turn.status == "queued"
    assert first.turn.attempt == 1 and first.task_kwargs["attempt"] == 1
    assert first.turn.idempotency_key == "request-1"
    json.dumps(first.task_kwargs, allow_nan=False)

    replay = await _submit(session_db)
    assert not replay.created
    assert replay.turn.id == first.turn.id
    assert replay.turn.user_message_id == first.turn.user_message_id
    messages = (await session_db.exec(select(SessionMessageRecord))).all()
    assert len(messages) == 1
    assert messages[0].parts_json == [{"type": "text", "text": "hello"}]

    with pytest.raises(IdempotencyConflictError):
        await _submit(session_db, content="changed")
    with pytest.raises(ActiveTurnConflictError):
        await _submit(session_db, key="request-2")
    with pytest.raises(SessionNotFoundError):
        await submit_turn(
            session_db,
            session_id="session-1",
            user_id="alice",
            team_id="team-b",
            role="operator",
            auth_type="user",
            content="isolation",
            idempotency_key="other-team",
        )
    with pytest.raises(TurnNotFoundError):
        await start_turn(
            session_db,
            turn_id=first.turn.id,
            user_id="bob",
            team_id="team-a",
            attempt=1,
        )

    events = await read_session_events(
        session_db,
        session_id="session-1",
        user_id="alice",
        team_id="team-a",
    )
    assert [event.event_type for event in events] == ["turn.queued"]


@pytest.mark.asyncio
async def test_platform_scope_initial_submission_flushes_turn_before_message(
    session_db: AsyncSession,
) -> None:
    await _session(session_db, user_id="admin", team_id=None)
    submission = await submit_turn(
        session_db,
        session_id="session-1",
        user_id="admin",
        team_id=None,
        role="admin",
        auth_type="user",
        content="platform scoped",
        idempotency_key="platform-request",
    )
    assert submission.turn.attempt == 1
    assert submission.turn.team_id is None
    events = await read_session_events(
        session_db,
        session_id="session-1",
        user_id="admin",
        team_id=None,
    )
    assert [event.event_type for event in events] == ["turn.queued"]


@pytest.mark.asyncio
async def test_partial_unique_index_and_stale_attempts_fail_closed(session_db: AsyncSession) -> None:
    await _session(session_db)
    submission = await _submit(session_db)
    duplicate = SessionTurnRecord(
        session_id="session-1",
        user_id="alice",
        team_id="team-a",
        role="operator",
        auth_type="user",
        auth_snapshot={},
        user_message_id="other-message",
        idempotency_key="database-race",
        request_hash="different",
        status="running",
    )
    session_db.add(duplicate)
    with pytest.raises(IntegrityError):
        await session_db.commit()
    await session_db.rollback()

    running = await start_turn(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
        attempt=1,
        task_id="arq-1",
    )
    assert running.status == "running"
    checkpointed = await checkpoint_turn(
        session_db,
        turn_id=running.id,
        user_id="alice",
        team_id="team-a",
        expected_attempt=1,
        checkpoint={"response_id": "resp-1"},
        tool_steps_used=2,
    )
    assert checkpointed.provider_checkpoint == {"response_id": "resp-1"}
    with pytest.raises(StaleTurnAttemptError):
        await checkpoint_turn(
            session_db,
            turn_id=running.id,
            user_id="alice",
            team_id="team-a",
            expected_attempt=0,
            checkpoint={"response_id": "stale"},
            tool_steps_used=99,
        )
    with pytest.raises(StaleTurnAttemptError):
        await complete_turn(
            session_db,
            turn_id=running.id,
            user_id="alice",
            team_id="team-a",
            expected_attempt=0,
            content="stale success",
        )
    current = await latest_turn(session_db, session_id="session-1", user_id="alice", team_id="team-a")
    assert current is not None and current.provider_checkpoint == {"response_id": "resp-1"}

    completed = await complete_turn(
        session_db,
        turn_id=running.id,
        user_id="alice",
        team_id="team-a",
        expected_attempt=1,
        content="done",
    )
    assert completed.status == "completed" and completed.assistant_message_id
    assert await active_turn(session_db, session_id="session-1", user_id="alice", team_id="team-a") is None
    assert (await _submit(session_db, key="after-completion")).created


@pytest.mark.asyncio
async def test_failed_idempotent_submission_requeues_same_turn(session_db: AsyncSession) -> None:
    await _session(session_db)
    submission = await _submit(session_db)
    await start_turn(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
        attempt=1,
    )
    await fail_turn(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
        expected_attempt=1,
        error="provider unavailable",
    )
    replay = await _submit(session_db)
    assert not replay.created and replay.enqueue_required
    assert replay.turn.id == submission.turn.id
    assert replay.turn.status == "queued"
    assert replay.turn.task_id is None and replay.turn.error is None
    assert replay.turn.provider_checkpoint is None and replay.turn.completed_at is None
    assert replay.turn.attempt == 2 and replay.task_kwargs["attempt"] == 2
    assert len((await session_db.exec(select(SessionMessageRecord))).all()) == 1
    with pytest.raises(StaleTurnAttemptError):
        await bind_turn_task(
            session_db,
            turn_id=submission.turn.id,
            user_id="alice",
            team_id="team-a",
            task_id="stale-bind",
            expected_attempt=1,
        )
    with pytest.raises(StaleTurnAttemptError):
        await fail_turn(
            session_db,
            turn_id=submission.turn.id,
            user_id="alice",
            team_id="team-a",
            expected_attempt=1,
            error="stale worker failure",
        )
    with pytest.raises(StaleTurnAttemptError):
        await append_turn_event(
            session_db,
            turn_id=submission.turn.id,
            user_id="alice",
            team_id="team-a",
            expected_attempt=1,
            event_type="tool.stale",
            payload={},
        )
    resumed = await start_turn(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
        attempt=2,
        task_id="arq-retry",
    )
    assert resumed.status == "running"


@pytest.mark.asyncio
async def test_checkpoint_and_completion_share_proposals_without_duplicate_events(
    session_db: AsyncSession,
) -> None:
    await _session(session_db)
    submission = await _submit(session_db)
    await start_turn(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
        attempt=1,
    )
    operation = SessionOperationRecord(
        session_id="session-1",
        user_id="alice",
        team_id="team-a",
        role="operator",
        auth_type="user",
        operation_id="http.example",
        provider_tool_call_id="provider-call-1",
        label="Example",
        arguments={"value": 1},
        risk="write",
        delivery="ui",
        fingerprint="fingerprint-1",
        idempotency_key="operation-1",
    )
    await checkpoint_turn(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
        expected_attempt=1,
        checkpoint={"response_id": "resp-proposal"},
        tool_steps_used=1,
        operation_records=[operation],
    )
    assert operation.turn_id == submission.turn.id
    completed = await complete_turn(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
        expected_attempt=1,
        content="proposal ready",
        operation_records=[operation],
    )
    assert operation.message_id == completed.assistant_message_id
    events = await read_session_events(
        session_db,
        session_id="session-1",
        user_id="alice",
        team_id="team-a",
    )
    operation_events = [event for event in events if event.event_type == "operation.updated"]
    assert len(operation_events) == 1
    assert operation_events[0].payload == {
        "action_id": operation.id,
        "turn_id": submission.turn.id,
        "message_id": None,
        "operation_id": "http.example",
        "status": "pending",
        "arguments": {"value": 1},
        "fingerprint": "fingerprint-1",
    }


@pytest.mark.asyncio
async def test_question_cas_preserves_provider_continuation(session_db: AsyncSession) -> None:
    await _session(session_db)
    submission = await _submit(session_db)
    await start_turn(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
        attempt=1,
    )
    operation = SessionOperationRecord(
        session_id="session-1",
        user_id="alice",
        team_id="team-a",
        role="operator",
        auth_type="user",
        operation_id="http.example",
        provider_tool_call_id="operation-call-1",
        label="Example",
        arguments={"value": 1},
        risk="write",
        delivery="ui",
        fingerprint="fingerprint-question",
        idempotency_key="operation-question",
    )
    await checkpoint_turn(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
        expected_attempt=1,
        checkpoint={"response_id": "resp-before-question"},
        tool_steps_used=1,
        operation_records=[operation],
    )
    question = await ask_question(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
        expected_attempt=1,
        provider_tool_call_id="tool-call-9",
        prompt="Continue?",
        options=[
            {"id": "yes", "label": "Yes", "description": ""},
            {"id": "no", "label": "No", "description": ""},
        ],
        allow_freeform=False,
        dismissible=True,
        continuation_checkpoint={
            "response_id": "resp-42",
            "history": [{"role": "assistant", "content": "Continue?"}],
        },
    )
    waiting = await latest_turn(session_db, session_id="session-1", user_id="alice", team_id="team-a")
    assert waiting is not None and waiting.status == "waiting_for_user"
    assert waiting.provider_checkpoint is not None
    assert waiting.provider_checkpoint["response_id"] == "resp-42"

    with pytest.raises(QuestionSettlementConflictError):
        await settle_question(
            session_db,
            question_id=question.id,
            user_id="alice",
            team_id="team-a",
            expected_attempt=1,
            response={"selected_option_ids": ["not-an-option"]},
        )
    settlement = await settle_question(
        session_db,
        question_id=question.id,
        user_id="alice",
        team_id="team-a",
        expected_attempt=1,
        response={"selected_option_ids": ["yes"]},
    )
    assert settlement.question.status == "answered"
    assert settlement.turn.status == "queued"
    persisted_operation = await session_db.get(SessionOperationRecord, operation.id)
    assert persisted_operation is not None
    assert persisted_operation.status == "pending"
    assert persisted_operation.confirmed_at is None
    assert settlement.continuation_checkpoint["response_id"] == "resp-42"
    assert settlement.continuation_checkpoint["history"] == [
        {"role": "assistant", "content": "Continue?"}
    ]
    assert settlement.continuation_checkpoint["question_continuation"] == {
        "question_id": question.id,
        "provider_tool_call_id": "tool-call-9",
        "response": {
            "selected_option_ids": ["yes"],
            "freeform_text": None,
            "decline": False,
            "cancel": False,
        },
    }
    assert settlement.turn.attempt == 2 and settlement.task_kwargs["attempt"] == 2
    assert "pending_question" not in settlement.continuation_checkpoint
    json.dumps(settlement.task_kwargs, allow_nan=False)
    replayed = await read_session_events(
        session_db,
        session_id="session-1",
        user_id="alice",
        team_id="team-a",
    )
    settled_event = next(event for event in replayed if event.event_type == "question.settled")
    assert settled_event.payload == {
        "turn_id": submission.turn.id,
        "attempt": 1,
        "resume_attempt": 2,
        "question_id": question.id,
        "provider_tool_call_id": "tool-call-9",
        "status": "answered",
        "response": {
            "selected_option_ids": ["yes"],
            "freeform_text": None,
            "decline": False,
            "cancel": False,
        },
    }

    with pytest.raises(QuestionSettlementConflictError):
        await settle_question(
            session_db,
            question_id=question.id,
            user_id="alice",
            team_id="team-a",
            expected_attempt=2,
            response={"selected_option_ids": ["no"]},
        )
    with pytest.raises(StaleTurnAttemptError):
        await fail_turn(
            session_db,
            turn_id=submission.turn.id,
            user_id="alice",
            team_id="team-a",
            expected_attempt=1,
            error="stale pre-question worker",
        )
    with pytest.raises(StaleTurnAttemptError):
        await append_turn_event(
            session_db,
            turn_id=submission.turn.id,
            user_id="alice",
            team_id="team-a",
            expected_attempt=1,
            event_type="tool.stale",
            payload={},
        )
    continued = await start_turn(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
        attempt=2,
        task_id="arq-continuation",
    )
    assert continued.provider_checkpoint == settlement.continuation_checkpoint


@pytest.mark.asyncio
async def test_multi_select_answer_validation_and_double_answer(session_db: AsyncSession) -> None:
    await _session(session_db)
    submission = await _submit(session_db)
    await start_turn(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
        attempt=1,
    )
    duplicate_options = [
        {"id": "same", "label": "One"},
        {"id": "same", "label": "Two"},
    ]
    with pytest.raises(ValueError):
        await ask_question(
            session_db,
            turn_id=submission.turn.id,
            user_id="alice",
            team_id="team-a",
            expected_attempt=1,
            provider_tool_call_id="invalid-options",
            prompt="Choose",
            options=duplicate_options,
            allow_freeform=True,
            multi_select=True,
            dismissible=False,
            continuation_checkpoint={"response_id": "resp-multi"},
        )
    question = await ask_question(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
        expected_attempt=1,
        provider_tool_call_id="multi-call",
        prompt="Choose findings",
        options=[
            {"id": "a", "label": "Finding A"},
            {"id": "b", "label": "Finding B"},
            {"id": "c", "label": "Finding C"},
        ],
        allow_freeform=True,
        multi_select=True,
        dismissible=True,
        continuation_checkpoint={"response_id": "resp-multi"},
    )
    assert question.multi_select is True
    for invalid in (
        {"selected_option_ids": ["a", "a"]},
        {"selected_option_ids": ["unknown"]},
        {"selected_option_ids": [], "freeform_text": "x" * 4001},
        {"selected_option_ids": ["a"], "decline": True},
        {"decline": True, "cancel": True},
    ):
        with pytest.raises(QuestionSettlementConflictError):
            await settle_question(
                session_db,
                question_id=question.id,
                user_id="alice",
                team_id="team-a",
                expected_attempt=1,
                response=invalid,
            )
    settled = await settle_question(
        session_db,
        question_id=question.id,
        user_id="alice",
        team_id="team-a",
        expected_attempt=1,
        response={"selected_option_ids": ["a", "c"], "freeform_text": "triage both"},
    )
    assert settled.question.response == {
        "selected_option_ids": ["a", "c"],
        "freeform_text": "triage both",
        "decline": False,
        "cancel": False,
    }
    assert settled.turn.attempt == 2
    with pytest.raises(QuestionSettlementConflictError):
        await settle_question(
            session_db,
            question_id=question.id,
            user_id="alice",
            team_id="team-a",
            expected_attempt=2,
            response={"selected_option_ids": ["b"]},
        )


@pytest.mark.asyncio
async def test_question_cancel_is_terminal_not_requeued(session_db: AsyncSession) -> None:
    await _session(session_db)
    submission = await _submit(session_db)
    await start_turn(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
        attempt=1,
    )
    question = await ask_question(
        session_db,
        turn_id=submission.turn.id,
        user_id="alice",
        team_id="team-a",
        expected_attempt=1,
        provider_tool_call_id="cancel-call",
        prompt="Continue?",
        options=[{"id": "yes", "label": "Yes"}],
        allow_freeform=False,
        dismissible=True,
        continuation_checkpoint={"response_id": "resp-cancel"},
    )
    settled = await settle_question(
        session_db,
        question_id=question.id,
        user_id="alice",
        team_id="team-a",
        expected_attempt=1,
        response={"cancel": True},
    )
    assert settled.question.status == "cancelled"
    assert settled.turn.status == "cancelled" and settled.turn.completed_at is not None
    assert settled.turn.attempt == 1
    assert settled.question.response == {
        "selected_option_ids": [],
        "freeform_text": None,
        "decline": False,
        "cancel": True,
    }
