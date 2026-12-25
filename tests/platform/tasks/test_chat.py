"""Focused ARQ chat execution fencing, suspension, and cancellation tests."""
from __future__ import annotations

import asyncio
from dataclasses import replace
from typing import Any

import pytest

from aila.api.auth import AuthContext
from aila.platform.agents.dante.agent import DanteReply
from aila.platform.contracts import utc_now
from aila.platform.sessions.contracts import (
    ChatAnswer,
    ChatProviderCheckpoint,
    ChatQuestion,
    ChatQuestionOption,
    ChatTurnSuspended,
)
from aila.platform.sessions.service import TurnSnapshot
from aila.platform.tasks import chat
from aila.platform.tasks.context import TaskContext

_RUN_CHAT_TURN = chat.run_chat_turn.__wrapped__  # type: ignore[attr-defined]


def _turn() -> TurnSnapshot:
    now = utc_now()
    return TurnSnapshot(
        id="turn-1",
        session_id="session-1",
        user_id="user-1",
        team_id="team-1",
        role="operator",
        auth_type="user",
        auth_snapshot={"home_team_id": "team-1", "icuhub_grant_id": None},
        user_message_id="message-1",
        assistant_message_id=None,
        idempotency_key="request-1",
        request_hash="hash-1",
        status="queued",
        task_id="task-1",
        attempt=1,
        provider_checkpoint=None,
        tool_steps_used=0,
        error=None,
        created_at=now,
        updated_at=now,
        started_at=None,
        completed_at=None,
    )


def _ctx() -> TaskContext:
    return TaskContext(
        task_id="task-1",
        job_try=1,
        user_id="user-1",
        team_id="team-1",
        owner_user_id="user-1",
        execution_user_id="user-1",
    )


def _kwargs(attempt: int = 1) -> dict[str, Any]:
    return {
        "turn_id": "turn-1",
        "session_id": "session-1",
        "user_id": "user-1",
        "team_id": "team-1",
        "attempt": attempt,
        "request_hash": "hash-1",
    }


def _common(monkeypatch: pytest.MonkeyPatch, platform: Any) -> dict[str, TurnSnapshot]:
    state = {"turn": _turn()}

    async def get_turn(db, **kwargs):  # noqa: ARG001
        return state["turn"]

    async def revalidate(turn):  # noqa: ARG001
        return AuthContext(
            user_id="user-1",
            role="operator",
            auth_type="user",
            team_id="team-1",
            home_team_id="team-1",
        )

    async def start_turn(db, *, attempt: int, task_id: str, **kwargs):  # noqa: ARG001
        assert attempt == 1
        assert task_id == "task-1"
        state["turn"] = replace(state["turn"], status="running", attempt=attempt)
        return state["turn"]

    async def operation_app():
        return object(), platform

    async def messages(turn):  # noqa: ARG001
        return "Hello", []

    monkeypatch.setattr(chat, "get_turn", get_turn)
    monkeypatch.setattr(chat, "_revalidate_principal", revalidate)
    monkeypatch.setattr(chat, "start_turn", start_turn)
    monkeypatch.setattr(chat, "_operation_app", operation_app)
    monkeypatch.setattr(chat, "_execution_messages", messages)
    return state


@pytest.mark.asyncio
async def test_worker_completes_coalesced_turn_without_request_credentials(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    deltas: list[str] = []

    class Platform:
        async def console_reply(self, **kwargs):
            assert kwargs["operation_context"].auth_headers == {}
            assert kwargs["resume"] is None
            kwargs["on_delta"]("Hello")
            kwargs["on_delta"](" world")
            return DanteReply(text="Hello world")

    state = _common(monkeypatch, Platform())

    async def append_event(db, *, event_type: str, payload: dict, **kwargs):  # noqa: ARG001
        assert event_type == "assistant.delta"
        deltas.append(payload["delta"])

    async def complete(db, *, content: str, expected_attempt: int, **kwargs):  # noqa: ARG001
        assert content == "Hello world"
        assert expected_attempt == 1
        state["turn"] = replace(
            state["turn"], status="completed", assistant_message_id="assistant-1"
        )
        return state["turn"]

    monkeypatch.setattr(chat, "append_turn_event", append_event)
    monkeypatch.setattr(chat, "complete_turn", complete)

    result = await _RUN_CHAT_TURN(_ctx(), **_kwargs())

    assert result == {
        "turn_id": "turn-1",
        "status": "completed",
        "assistant_message_id": "assistant-1",
    }
    assert deltas == ["Hello world"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "response",
    [
        {
            "selected_option_ids": ["a", "b"],
            "freeform_text": None,
            "decline": False,
            "cancel": False,
        },
        {
            "selected_option_ids": [],
            "freeform_text": "Compare both parser paths",
            "decline": False,
            "cancel": False,
        },
        {
            "selected_option_ids": [],
            "freeform_text": None,
            "decline": True,
            "cancel": False,
        },
    ],
    ids=["selected", "freeform", "declined"],
)
async def test_worker_resumes_question_answer_with_exact_provider_identity(
    monkeypatch: pytest.MonkeyPatch,
    response: dict[str, Any],
) -> None:
    checkpoint = ChatProviderCheckpoint(
        messages=[
            {"role": "user", "content": "Choose a path"},
            {"role": "assistant", "content": "", "tool_calls": [{"id": "call-resume"}]},
        ],
        tool_steps=3,
        pending_tool_call_id="call-resume",
        metadata={"provider": "test"},
    )
    captured: dict[str, Any] = {}

    class Platform:
        async def console_reply(self, **kwargs):
            captured["resume"] = kwargs["resume"]
            kwargs["on_delta"]("Resumed")
            return DanteReply(text="Resumed")

    state = _common(monkeypatch, Platform())
    state["turn"] = replace(
        state["turn"],
        provider_checkpoint={
            **checkpoint.model_dump(mode="json"),
            "question_continuation": {
                "provider_tool_call_id": "call-resume",
                "response": response,
            },
        },
    )

    async def append_event(db, **kwargs):  # noqa: ARG001
        return None

    async def complete(db, *, expected_attempt: int, **kwargs):  # noqa: ARG001
        assert expected_attempt == 1
        state["turn"] = replace(
            state["turn"], status="completed", assistant_message_id="assistant-resume"
        )
        return state["turn"]

    async def fail(*args, **kwargs):  # noqa: ARG001
        raise AssertionError("a valid persisted answer must not fail resume validation")

    monkeypatch.setattr(chat, "append_turn_event", append_event)
    monkeypatch.setattr(chat, "complete_turn", complete)
    monkeypatch.setattr(chat, "fail_turn", fail)

    result = await _RUN_CHAT_TURN(_ctx(), **_kwargs())

    assert result == {
        "turn_id": "turn-1",
        "status": "completed",
        "assistant_message_id": "assistant-resume",
    }
    resume = captured["resume"]
    assert resume.checkpoint == checkpoint
    assert resume.tool_call_id == "call-resume"
    assert resume.answer == ChatAnswer.model_validate(response)


@pytest.mark.asyncio
async def test_worker_persists_question_and_exits_without_final_text(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    question = ChatQuestion(
        prompt="Choose",
        options=[ChatQuestionOption(id="one", label="One")],
        freeform=False,
    )
    checkpoint = ChatProviderCheckpoint(
        messages=[{"role": "assistant", "content": ""}],
        tool_steps=1,
        pending_tool_call_id="call-1",
    )

    class Platform:
        async def console_reply(self, **kwargs):
            hooks = kwargs["execution_hooks"]
            await hooks.ask_user(question=question, tool_call_id="call-1", checkpoint=checkpoint)
            raise ChatTurnSuspended(
                question=question, tool_call_id="call-1", checkpoint=checkpoint
            )

    _common(monkeypatch, Platform())
    asked = {}

    async def ask(db, **kwargs):  # noqa: ARG001
        asked.update(kwargs)

    async def complete(*args, **kwargs):  # noqa: ARG001
        raise AssertionError("suspended turn must not complete")

    monkeypatch.setattr(chat, "ask_question", ask)
    monkeypatch.setattr(chat, "complete_turn", complete)

    result = await _RUN_CHAT_TURN(_ctx(), **_kwargs())

    assert result == {"turn_id": "turn-1", "status": "waiting_for_user"}
    assert asked["provider_tool_call_id"] == "call-1"
    assert asked["continuation_checkpoint"]["pending_tool_call_id"] == "call-1"


@pytest.mark.asyncio
async def test_worker_honors_authoritative_cancel_not_client_lifetime(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    started = asyncio.Event()

    class Platform:
        async def console_reply(self, **kwargs):  # noqa: ARG001
            started.set()
            await asyncio.Event().wait()
            raise AssertionError("unreachable")

    state = _common(monkeypatch, Platform())

    async def get_turn(db, **kwargs):  # noqa: ARG001
        if started.is_set() and state["turn"].status == "running":
            state["turn"] = replace(state["turn"], status="cancelling")
        return state["turn"]

    async def cancel(db, **kwargs):  # noqa: ARG001
        state["turn"] = replace(state["turn"], status="cancelled")
        return state["turn"]

    monkeypatch.setattr(chat, "get_turn", get_turn)
    monkeypatch.setattr(chat, "cancel_turn", cancel)

    result = await _RUN_CHAT_TURN(_ctx(), **_kwargs())

    assert result == {"turn_id": "turn-1", "status": "cancelled"}


@pytest.mark.asyncio
async def test_worker_fails_closed_when_principal_revalidation_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Platform:
        async def console_reply(self, **kwargs):  # noqa: ARG001
            raise AssertionError("revoked principal must not execute")

    _common(monkeypatch, Platform())

    async def revalidate(turn):  # noqa: ARG001
        raise PermissionError("revoked")

    async def fail(db, **kwargs):  # noqa: ARG001
        return replace(_turn(), status="failed", error="revoked")

    monkeypatch.setattr(chat, "_revalidate_principal", revalidate)
    monkeypatch.setattr(chat, "fail_turn", fail)

    result = await _RUN_CHAT_TURN(_ctx(), **_kwargs())

    assert result == {"turn_id": "turn-1", "status": "failed"}
