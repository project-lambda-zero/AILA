"""Dante ask_user suspension and exact provider-checkpoint resume tests."""
from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

import aila.platform.agents.dante.agent as dante_agent
from aila.platform.agents.dante.agent import DanteAgent
from aila.platform.llm.client import AilaLLMClient, LLMResponse
from aila.platform.operations.models import (
    OperationContext,
    OperationDescriptor,
    OperationProposal,
    ToolOperationBinding,
)
from aila.platform.sessions.contracts import (
    ChatAnswer,
    ChatProviderCheckpoint,
    ChatQuestion,
    ChatToolEvent,
    ChatTurnResume,
    ChatTurnSuspended,
)


class _Registry:
    async def get(self, namespace: str, key: str) -> Any:
        values = {
            "platform.llm_max_retries": 1,
            "platform.llm_retry_base_delay_s": 0,
            "platform.llm_retry_max_delay_s": 0,
            "platform.llm_max_tool_steps_routing": 8,
        }
        return values.get(f"{namespace}.{key}")


class _Secrets:
    async def resolve_provider_secret(self, _key: str) -> str:
        return "sk-test-provider-key"


class _Hooks:
    def __init__(self) -> None:
        self.checkpoints: list[ChatProviderCheckpoint] = []
        self.events: list[ChatToolEvent] = []
        self.questions: list[tuple[ChatQuestion, str, ChatProviderCheckpoint]] = []

    async def on_checkpoint(self, checkpoint: ChatProviderCheckpoint) -> None:
        self.checkpoints.append(checkpoint)

    async def on_tool_event(self, event: ChatToolEvent) -> None:
        self.events.append(event)

    async def ask_user(
        self,
        *,
        question: ChatQuestion,
        tool_call_id: str,
        checkpoint: ChatProviderCheckpoint,
    ) -> None:
        self.questions.append((question, tool_call_id, checkpoint))

    async def read_attachment(self, **_kwargs: Any) -> str:
        raise AssertionError("attachment_read was not requested")


def _completion(content: str, finish_reason: str, calls: list[Any] | None = None) -> Any:
    return SimpleNamespace(
        choices=[SimpleNamespace(
            message=SimpleNamespace(content=content, tool_calls=calls or []),
            finish_reason=finish_reason,
        )],
        usage=SimpleNamespace(prompt_tokens=1, completion_tokens=1, total_tokens=2),
    )


def _operation_context() -> OperationContext:
    return OperationContext(
        user_id="user-1",
        team_id="team-1",
        role="operator",
        auth_type="user",
        asgi_app=object(),
        session_id="session-1",
        message_id="turn-1",
        idempotency_key="dante:session-1:turn-1",
    )


@pytest.fixture(autouse=True)
def _prompt_double(monkeypatch: pytest.MonkeyPatch) -> None:
    async def resolve_prompt(*_args: Any, **_kwargs: Any) -> Any:
        return SimpleNamespace(body="Dante prompt", version="test")

    async def empty_context(*_args: Any, **_kwargs: Any) -> str:
        return ""

    async def effective_task_type(task_type: str, *_args: Any, **_kwargs: Any) -> str:
        return task_type

    monkeypatch.setattr(dante_agent._REGISTRY, "resolve", resolve_prompt)
    monkeypatch.setattr(dante_agent, "_build_investigations_context", empty_context)
    monkeypatch.setattr(dante_agent, "resolve_effective_task_type", effective_task_type)


@pytest.mark.asyncio
async def test_ask_user_suspends_without_fake_reply_and_resumes_exact_conversation() -> None:
    question_call = SimpleNamespace(
        id="ask-original",
        function=SimpleNamespace(name="ask_user", arguments=json.dumps({
            "prompt": "Which environment?",
            "options": [
                {"id": "token=option-secret", "label": "Development", "description": "Disposable"},
                {"id": "prod", "label": "Production"},
            ],
            "freeform": False,
            "dismissible": True,
        })),
    )
    provider = MagicMock()
    provider.chat.completions.create = AsyncMock(side_effect=[
        _completion("", "tool_calls", [question_call]),
        _completion(json.dumps({"reply": "Continuing with development."}), "stop"),
    ])
    client = AilaLLMClient(registry=_Registry(), secret_store=_Secrets())  # type: ignore[arg-type]
    agent = DanteAgent(client=client)
    hooks = _Hooks()

    with patch("aila.platform.llm.client.AsyncOpenAI", return_value=provider):
        with pytest.raises(ChatTurnSuspended) as suspended:
            await agent.respond(
                query="Set up the target",
                history=[],
                session_id="session-1",
                execution_id="turn-1",
                operation_service=SimpleNamespace(),  # type: ignore[arg-type]
                operation_context=_operation_context(),
                execution_hooks=hooks,
            )

        checkpoint = suspended.value.checkpoint
        assert suspended.value.tool_call_id == "ask-original"
        assert suspended.value.question.prompt == "Which environment?"
        assert hooks.questions == [(suspended.value.question, "ask-original", checkpoint)]
        assert checkpoint.pending_tool_call_id == "ask-original"
        assert checkpoint.tool_steps == 1
        assert checkpoint.messages[-1]["tool_calls"][0]["id"] == "ask-original"
        saved_question = json.loads(
            checkpoint.messages[-1]["tool_calls"][0]["function"]["arguments"]
        )
        assert saved_question["options"][0]["id"] == "token=[REDACTED]"
        assert suspended.value.question.options[0].id == "token=option-secret"
        assert "option-secret" not in json.dumps(checkpoint.model_dump(mode="json"))
        assert not any(
            message.get("role") == "tool" and message.get("tool_call_id") == "ask-original"
            for message in checkpoint.messages
        )
        assert [(event.phase, event.tool_call_id) for event in hooks.events] == [
            ("started", "ask-original"),
        ]
        assert provider.chat.completions.create.await_count == 1

        resume = ChatTurnResume(
            checkpoint=checkpoint,
            tool_call_id="ask-original",
            answer=ChatAnswer(selected_option_ids=["token=option-secret"]),
        )
        reply = await agent.respond(
            query="this prose must not rebuild the provider conversation",
            history=[{"role": "user", "content": "nor should this history"}],
            session_id="session-1",
            execution_id="turn-1",
            operation_service=SimpleNamespace(),  # type: ignore[arg-type]
            operation_context=_operation_context(),
            execution_hooks=hooks,
            resume=resume,
        )

    assert reply.text == "Continuing with development."
    last_provider_call = provider.chat.completions.create.await_args
    assert last_provider_call is not None
    resumed_request = last_provider_call.kwargs
    resumed_messages = resumed_request["messages"]
    expected_messages = checkpoint.model_copy(deep=True).messages
    expected_messages.append({
        "role": "tool",
        "tool_call_id": "ask-original",
        "content": '{"selected_option_ids":["token=[REDACTED]"],"decline":false,"cancel":false}',
    })
    assert [
        message for message in resumed_messages if message.get("role") != "system"
    ] == [
        message for message in expected_messages if message.get("role") != "system"
    ]
    assert resumed_messages[-1]["role"] == "tool"
    assert resumed_messages[-1]["tool_call_id"] == "ask-original"
    assert sum(
        message.get("role") == "tool" and message.get("tool_call_id") == "ask-original"
        for message in resumed_messages
    ) == 1
    serialized_request = json.dumps(resumed_messages)
    assert "this prose must not rebuild" not in serialized_request
    assert "nor should this history" not in serialized_request
    assert "option-secret" not in serialized_request
    assert resumed_messages[-2]["tool_calls"][0]["function"]["arguments"].find(
        "token=[REDACTED]"
    ) >= 0


@pytest.mark.asyncio
async def test_run_id_is_forwarded_only_when_supplied() -> None:
    client = SimpleNamespace(
        chat_json=AsyncMock(return_value=LLMResponse(
            content=json.dumps({"reply": "done"}),
            model="test",
        )),
        chat=AsyncMock(),
    )
    agent = DanteAgent(client=client)  # type: ignore[arg-type]

    await agent.respond(
        query="hello",
        history=[],
        session_id="session-1",
        execution_id="turn-1",
        operation_service=SimpleNamespace(),  # type: ignore[arg-type]
        operation_context=_operation_context(),
        run_id="turn-1",
    )

    call = client.chat_json.await_args
    assert call is not None
    assert call.kwargs["run_id"] == "turn-1"
    assert "execution_hooks" not in call.kwargs
    assert "initial_tool_steps" not in call.kwargs
    assert [tool["function"]["name"] for tool in call.kwargs["tools"]] == [
        "operation_search",
        "operation_describe",
        "operation_invoke",
    ]
    client.chat.assert_not_awaited()


@pytest.mark.asyncio
async def test_resume_never_rehydrates_redacted_proposals_as_actions() -> None:
    descriptor = OperationDescriptor(
        operation_id="tool.example.mutate",
        origin="tool",
        summary="Mutate through a trusted operation",
        binding=ToolOperationBinding(tool_key="example.mutate"),
        fingerprint="trusted-fingerprint",
    )
    redacted_proposal = OperationProposal(
        descriptor=descriptor,
        arguments={"repository": "[REDACTED]", "name": "token=altered"},
        fingerprint=descriptor.fingerprint,
    ).model_dump(mode="json")
    checkpoint = ChatProviderCheckpoint(
        messages=[
            {"role": "system", "content": "Dante prompt"},
            {"role": "user", "content": "original question"},
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [{
                    "id": "ask-pending",
                    "type": "function",
                    "function": {
                        "name": "ask_user",
                        "arguments": '{"prompt":"Continue?"}',
                    },
                }],
            },
        ],
        tool_steps=1,
        pending_tool_call_id="ask-pending",
        metadata={"proposals": [redacted_proposal]},
    )
    client = SimpleNamespace(
        chat_json=AsyncMock(return_value=LLMResponse(
            content=json.dumps({"reply": "continued"}),
            model="test",
        )),
        chat=AsyncMock(),
    )
    service = SimpleNamespace(invoke=AsyncMock())
    agent = DanteAgent(client=client)  # type: ignore[arg-type]

    reply = await agent.respond(
        query="ignored on resume",
        history=[],
        session_id="session-1",
        execution_id="turn-1",
        operation_service=service,  # type: ignore[arg-type]
        operation_context=_operation_context(),
        execution_hooks=_Hooks(),
        resume=ChatTurnResume(
            checkpoint=checkpoint,
            tool_call_id="ask-pending",
            answer=ChatAnswer(freeform_text="continue"),
        ),
    )

    assert reply.text == "continued"
    assert reply.actions == []
    service.invoke.assert_not_awaited()
