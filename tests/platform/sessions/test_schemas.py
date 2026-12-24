"""Route-facing schema checks for nested turn/question status responses."""
from __future__ import annotations

from datetime import UTC, datetime

import pytest
from pydantic import ValidationError

from aila.api.schemas.sessions import (
    SessionQuestionDeclineRequest,
    SessionQuestionState,
    SessionTurnState,
    SessionTurnStatusResponse,
)


def test_turn_status_resolves_nested_question_contract() -> None:
    now = datetime.now(UTC)
    turn = SessionTurnState(
        turn_id="turn-1",
        session_id="session-1",
        idempotency_key="request-1",
        status="waiting_for_user",
        user_message_id="message-1",
        attempt=1,
        created_at=now,
        updated_at=now,
    )
    question = SessionQuestionState(
        question_id="question-1",
        turn_id="turn-1",
        provider_tool_call_id="call-1",
        prompt="Continue?",
        options=[
            {"id": "yes", "label": "Yes", "description": ""},
            {"id": "no", "label": "No", "description": ""},
        ],
        allow_freeform=False,
        dismissible=True,
        status="pending",
        created_at=now,
        updated_at=now,
    )
    response = SessionTurnStatusResponse(turn=turn, pending_question=question, cursor=4)
    assert response.pending_question == question
    assert response.turn.idempotency_key == "request-1"
    with pytest.raises(ValidationError):
        SessionQuestionDeclineRequest.model_validate({"declined": False})
