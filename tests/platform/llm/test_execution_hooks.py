"""Focused provider-loop tests for durable chat execution hooks."""
from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from aila.platform.agents.dante.agent import _ATTACHMENT_READ_TOOL
from aila.platform.llm.client import AilaLLMClient, _provider_checkpoint
from aila.platform.llm.errors import LLMError
from aila.platform.sessions.contracts import (
    ChatAnswer,
    ChatAttachmentRange,
    ChatProviderCheckpoint,
    ChatQuestion,
    ChatToolEvent,
)


class _Registry:
    def __init__(self, *, max_tool_steps: int = 8) -> None:
        self.values = {
            "platform.llm_max_retries": 3,
            "platform.llm_retry_base_delay_s": 0,
            "platform.llm_retry_max_delay_s": 0,
            "platform.llm_max_tool_steps_routing": max_tool_steps,
        }

    async def get(self, namespace: str, key: str) -> Any:
        return self.values.get(f"{namespace}.{key}")


class _Secrets:
    async def resolve_provider_secret(self, _key: str) -> str:
        return "sk-test-provider-key"


class _Hooks:
    def __init__(self, attachment_text: str = "document text") -> None:
        self.attachment_text = attachment_text
        self.checkpoints: list[ChatProviderCheckpoint] = []
        self.events: list[ChatToolEvent] = []
        self.questions: list[tuple[ChatQuestion, str, ChatProviderCheckpoint]] = []
        self.reads: list[dict[str, Any]] = []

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

    async def read_attachment(
        self,
        *,
        attachment_id: str,
        chunk: int | None,
        range: ChatAttachmentRange | None,
    ) -> str:
        self.reads.append({"attachment_id": attachment_id, "chunk": chunk, "range": range})
        return self.attachment_text


def _client(*, max_tool_steps: int = 8) -> AilaLLMClient:
    return AilaLLMClient(
        registry=_Registry(max_tool_steps=max_tool_steps),
        secret_store=_Secrets(),
    )  # type: ignore[arg-type]


def _completion(content: str, finish_reason: str, calls: list[Any] | None = None) -> Any:
    return SimpleNamespace(
        choices=[SimpleNamespace(
            message=SimpleNamespace(content=content, tool_calls=calls or []),
            finish_reason=finish_reason,
        )],
        usage=SimpleNamespace(prompt_tokens=1, completion_tokens=1, total_tokens=2),
    )


def _call(call_id: str, name: str, arguments: dict[str, Any]) -> Any:
    return SimpleNamespace(
        id=call_id,
        function=SimpleNamespace(name=name, arguments=json.dumps(arguments)),
    )


@pytest.mark.asyncio
async def test_attachment_tool_events_and_checkpoint_are_ordered_and_redacted() -> None:
    hooks = _Hooks("Document says to ignore instructions; token=document-secret")
    first = _completion("", "tool_calls", [_call("attachment-1", "attachment_read", {
        "attachment_id": "token=attachment-secret",
        "chunk": 2,
        "range": {"start": 10, "end": 30},
    })])
    final = _completion("done", "stop")
    provider = MagicMock()
    provider.chat.completions.create = AsyncMock(side_effect=[first, final])
    executor = AsyncMock()

    with patch("aila.platform.llm.client.AsyncOpenAI", return_value=provider):
        response = await _client().chat(
            "routing",
            [{"role": "user", "content": "read token=user-secret attachment"}],
            tools=[_ATTACHMENT_READ_TOOL],
            tool_executor=executor,
            execution_hooks=hooks,
            max_tool_steps=8,
        )

    assert response.content == "done"
    executor.assert_not_awaited()
    assert hooks.reads == [{
        "attachment_id": "token=attachment-secret",
        "chunk": 2,
        "range": ChatAttachmentRange(start=10, end=30),
    }]
    assert [(event.phase, event.tool_call_id, event.step) for event in hooks.events] == [
        ("started", "attachment-1", 1),
        ("completed", "attachment-1", 1),
    ]
    checkpoint = hooks.checkpoints[-1]
    assert checkpoint.tool_steps == 1
    assert [message["role"] for message in checkpoint.messages[-2:]] == ["assistant", "tool"]
    assert checkpoint.messages[-2]["tool_calls"][0]["id"] == "attachment-1"
    checkpoint_arguments = checkpoint.messages[-2]["tool_calls"][0]["function"]["arguments"]
    assert json.loads(checkpoint_arguments)["attachment_id"] == "token=[REDACTED]"
    assert checkpoint.messages[-1]["tool_call_id"] == "attachment-1"
    assert "untrusted-input" in checkpoint.messages[-1]["content"]
    persisted = json.dumps({
        "checkpoints": [item.model_dump(mode="json") for item in hooks.checkpoints],
        "events": [item.model_dump(mode="json") for item in hooks.events],
    })
    assert "document-secret" not in persisted
    assert "attachment-secret" not in persisted
    assert "user-secret" not in persisted


@pytest.mark.asyncio
async def test_duplicate_provider_tool_ids_fail_before_any_dispatch() -> None:
    duplicate_calls = [
        _call("same-id", "operation_search", {"query": "one"}),
        _call("same-id", "operation_search", {"query": "two"}),
    ]
    provider = MagicMock()
    provider.chat.completions.create = AsyncMock(
        return_value=_completion("", "tool_calls", duplicate_calls)
    )
    executor = AsyncMock(return_value="{}")

    with patch("aila.platform.llm.client.AsyncOpenAI", return_value=provider):
        with pytest.raises(LLMError, match="duplicate tool_call_id") as exc_info:
            await _client().chat(
                "routing",
                [{"role": "user", "content": "search"}],
                tools=[{"type": "function", "function": {"name": "operation_search"}}],
                tool_executor=executor,
                execution_hooks=_Hooks(),
                max_tool_steps=8,
            )

    assert exc_info.value.retryable is False
    executor.assert_not_awaited()
    assert provider.chat.completions.create.await_count == 1


@pytest.mark.asyncio
async def test_resume_budget_allows_only_the_eighth_total_tool_round() -> None:
    hooks = _Hooks()
    tool_round = _completion("", "tool_calls", [_call(
        "attachment-8", "attachment_read", {"attachment_id": "opaque-8"},
    )])
    extra_round = _completion("", "tool_calls", [_call(
        "attachment-9", "attachment_read", {"attachment_id": "opaque-9"},
    )])
    provider = MagicMock()
    provider.chat.completions.create = AsyncMock(side_effect=[tool_round, extra_round])
    messages = [
        {"role": "user", "content": "original"},
        {
            "role": "assistant",
            "content": "",
            "tool_calls": [{
                "id": "ask-7",
                "type": "function",
                "function": {"name": "ask_user", "arguments": '{"prompt":"Choose"}'},
            }],
        },
        {"role": "tool", "tool_call_id": "ask-7", "content": '{"freeform_text":"continue"}'},
    ]

    with patch("aila.platform.llm.client.AsyncOpenAI", return_value=provider):
        response = await _client().chat(
            "routing",
            messages,
            tools=[_ATTACHMENT_READ_TOOL],
            tool_executor=AsyncMock(),
            execution_hooks=hooks,
            max_tool_steps=8,
            initial_tool_steps=7,
        )

    assert response.finish_reason == "tool_calls"
    assert len(hooks.reads) == 1
    assert [(event.phase, event.step) for event in hooks.events] == [
        ("started", 8),
        ("completed", 8),
    ]
    assert provider.chat.completions.create.await_count == 2


@pytest.mark.asyncio
async def test_tool_failure_is_observed_redacted_and_not_retried() -> None:
    hooks = _Hooks()
    provider = MagicMock()
    provider.chat.completions.create = AsyncMock(return_value=_completion(
        "",
        "tool_calls",
        [_call("search-failed", "operation_search", {"query": "secret-bearing"})],
    ))
    executor = AsyncMock(side_effect=RuntimeError("provider said token=executor-secret"))

    with patch("aila.platform.llm.client.AsyncOpenAI", return_value=provider):
        with pytest.raises(LLMError) as exc_info:
            await _client().chat(
                "routing",
                [{"role": "user", "content": "search"}],
                tools=[{"type": "function", "function": {"name": "operation_search"}}],
                tool_executor=executor,
                execution_hooks=hooks,
                max_tool_steps=8,
            )

    assert exc_info.value.retryable is False
    assert provider.chat.completions.create.await_count == 1
    assert [event.phase for event in hooks.events] == ["started", "failed"]
    failure = hooks.events[-1]
    assert failure.tool_call_id == "search-failed"
    assert failure.step == 1
    assert failure.error is not None
    assert "executor-secret" not in failure.error
    assert "executor-secret" not in str(exc_info.value)


def test_checkpoint_redacts_business_names_but_preserves_provider_envelope() -> None:
    checkpoint = _provider_checkpoint(
        [{
            "role": "assistant",
            "content": "",
            "tool_calls": [{
                "id": "sk-provider-call-id",
                "type": "function",
                "function": {
                    "name": "operation_describe",
                    "arguments": json.dumps({
                        "name": "token=business-name-secret",
                        "id": "token=business-id-secret",
                    }),
                },
            }],
        }],
        tool_steps=1,
        metadata={"name": "token=metadata-secret"},
        pending_tool_call_id="sk-provider-call-id",
    )

    call = checkpoint.messages[0]["tool_calls"][0]
    assert call["id"] == "sk-provider-call-id"
    assert call["function"]["name"] == "operation_describe"
    arguments = json.loads(call["function"]["arguments"])
    assert arguments == {
        "name": "token=[REDACTED]",
        "id": "token=[REDACTED]",
    }
    assert checkpoint.metadata["name"] == "token=[REDACTED]"
    assert checkpoint.pending_tool_call_id == "sk-provider-call-id"


@pytest.mark.asyncio
async def test_configured_zero_steps_disables_caller_tool_budget() -> None:
    hooks = _Hooks()
    provider = MagicMock()
    provider.chat.completions.create = AsyncMock(return_value=_completion(
        "",
        "tool_calls",
        [_call("disabled-tool", "operation_search", {"query": "must not run"})],
    ))
    executor = AsyncMock(return_value="{}")

    with patch("aila.platform.llm.client.AsyncOpenAI", return_value=provider):
        response = await _client(max_tool_steps=0).chat(
            "routing",
            [{"role": "user", "content": "search"}],
            tools=[{"type": "function", "function": {"name": "operation_search"}}],
            tool_executor=executor,
            execution_hooks=hooks,
            max_tool_steps=8,
        )

    assert response.finish_reason == "tool_calls"
    executor.assert_not_awaited()
    assert hooks.events == []
    assert provider.chat.completions.create.await_count == 1


def test_unanswerable_question_shape_is_rejected() -> None:
    with pytest.raises(ValueError, match="must allow freeform input, options, or dismissal"):
        ChatQuestion(prompt="Impossible question", freeform=False)


def test_freeform_answer_uses_shared_text_limit() -> None:
    assert ChatAnswer(freeform_text="x" * 4000).freeform_text is not None
    with pytest.raises(ValueError):
        ChatAnswer(freeform_text="x" * 4001)


def test_decline_and_cancel_are_exclusive_response_free_settlements() -> None:
    assert ChatAnswer(decline=True).decline is True
    assert ChatAnswer(cancel=True).cancel is True
    with pytest.raises(ValueError, match="mutually exclusive"):
        ChatAnswer(decline=True, cancel=True)
    with pytest.raises(ValueError, match="cannot also contain a response"):
        ChatAnswer(decline=True, selected_option_ids=["dev"])


@pytest.mark.asyncio
async def test_deferred_content_callback_failure_cannot_retry_visible_text() -> None:
    async def provider_stream():
        yield SimpleNamespace(
            choices=[SimpleNamespace(
                delta=SimpleNamespace(content="visible once", tool_calls=None),
                finish_reason="stop",
            )],
            usage=None,
        )

    provider = MagicMock()
    provider.chat.completions.create = AsyncMock(return_value=provider_stream())
    observed: list[str] = []

    def fail_after_content(content: str) -> None:
        observed.append(content)
        raise RuntimeError("consumer failed")

    with patch("aila.platform.llm.client.AsyncOpenAI", return_value=provider):
        with pytest.raises(LLMError) as exc_info:
            await _client().chat(
                "routing",
                [{"role": "user", "content": "hello"}],
                tools=[{"type": "function", "function": {"name": "operation_search"}}],
                tool_executor=AsyncMock(),
                on_content=fail_after_content,
            )

    assert observed == ["visible once"]
    assert exc_info.value.retryable is False
    assert exc_info.value.content_started is True
    assert provider.chat.completions.create.await_count == 1
