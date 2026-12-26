"""Focused guards for ICUHUB-compatible native tool calls.

The first test pins that a structured-output fallback never starts a second
tool loop after an executor has been attempted. The second pins the explicit
per-call tool-step ceiling Dante relies on.
"""
from __future__ import annotations

import asyncio
import json
from contextlib import nullcontext
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest

import aila.platform.llm.client as llm_client_module
from aila.platform.llm.client import AilaLLMClient, LLMResponse, _CallState
from aila.platform.llm.config import LLMRouting
from aila.platform.llm.errors import LLMError
from aila.platform.mcp.icuhub_safety import IcuHubSecretArgumentError


def _client(max_tool_steps: int) -> AilaLLMClient:
    client = object.__new__(AilaLLMClient)
    client._config = SimpleNamespace(  # type: ignore[attr-defined]
        registry=None,
        is_disabled=AsyncMock(return_value=False),
        resolve_routing=AsyncMock(return_value=LLMRouting(
            model_id="test/model",
            base_url="http://llm.test",
            api_key="key",
            max_tokens=256,
            temperature=0.0,
            max_tool_steps=max_tool_steps,
            task_type="routing",
        )),
    )
    return client


def _patch_span(monkeypatch: pytest.MonkeyPatch) -> None:
    class _Span:
        def set_attribute(self, *_args: Any, **_kwargs: Any) -> None:
            return None

    monkeypatch.setattr(
        llm_client_module,
        "gen_ai_span",
        lambda *_args, **_kwargs: nullcontext(_Span()),
    )
    monkeypatch.setattr(
        llm_client_module,
        "_annotate_llm_span",
        lambda *_args, **_kwargs: None,
    )


@pytest.mark.asyncio
async def test_chat_json_structured_fallback_is_blocked_after_tool_attempt(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _patch_span(monkeypatch)
    client = _client(max_tool_steps=8)
    call = AsyncMock(side_effect=[LLMError(
        "provider rejected strict schema after one attempted tool",
        retryable=False,
        tools_attempted=1,
        tools_ready=1,
    )])
    monkeypatch.setattr(client, "_call_with_retry", call)
    schema = {
        "title": "OpenResult",
        "type": "object",
        "properties": {
            "observables": {"type": "object"},
        },
        "required": ["observables"],
    }
    with pytest.raises(LLMError, match="attempted"):
        await client.chat_json("routing", [{"role": "user", "content": "x"}], schema)
    assert call.await_count == 1


@pytest.mark.asyncio
async def test_per_call_tool_step_override_bounds_unconfigured_routing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _patch_span(monkeypatch)
    client = _client(max_tool_steps=0)
    seen: list[LLMRouting] = []

    async def fake_call(*, routing: LLMRouting, **_kwargs: Any) -> LLMResponse:
        seen.append(routing)
        return LLMResponse(content="ok", model=routing.model_id)

    monkeypatch.setattr(client, "_call_with_retry", fake_call)
    await client.chat("routing", [{"role": "user", "content": "x"}], max_tool_steps=8)
    await client.chat("routing", [{"role": "user", "content": "x"}], max_tool_steps=64)
    assert [routing.max_tool_steps for routing in seen] == [8, 16]


@pytest.mark.asyncio
async def test_configured_tool_step_cap_still_limits_explicit_override(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _patch_span(monkeypatch)
    client = _client(max_tool_steps=2)
    seen: list[LLMRouting] = []

    async def fake_call(*, routing: LLMRouting, **_kwargs: Any) -> LLMResponse:
        seen.append(routing)
        return LLMResponse(content="ok", model=routing.model_id)

    monkeypatch.setattr(client, "_call_with_retry", fake_call)
    await client.chat("routing", [{"role": "user", "content": "x"}], max_tool_steps=8)
    assert seen[0].max_tool_steps == 2


def _choice_with_tool(arguments: dict[str, Any]) -> Any:
    call = SimpleNamespace(
        id="call-1",
        function=SimpleNamespace(
            name="icuhub_alias",
            arguments=json.dumps(arguments),
        ),
    )
    return SimpleNamespace(
        message=SimpleNamespace(content="", tool_calls=[call]),
        finish_reason="tool_calls",
    )


@pytest.mark.asyncio
async def test_native_secret_arguments_are_rejected_before_prompt_or_log(
    caplog: pytest.LogCaptureFixture,
) -> None:
    secret = "native-boundary-secret"
    client = _client(max_tool_steps=2)
    executor = AsyncMock(return_value='{"state":"ready"}')
    setattr(executor, "_aila_icuhub_tool_names", {"icuhub_alias": "generic_git.read_branch"})
    messages = [{"role": "user", "content": "start"}]

    with pytest.raises(IcuHubSecretArgumentError):
        await client._tool_loop(
            client=SimpleNamespace(),
            routing=LLMRouting(
                model_id="test/model", base_url="http://llm.test", api_key="key",
                max_tokens=256, temperature=0.0, max_tool_steps=2, task_type="routing",
            ),
            messages=messages,
            response_format=None,
            tools=[],
            tool_executor=executor,
            initial_choice=_choice_with_tool({"nested": {"api_token": secret}}),
            initial_usage={},
            call_state=_CallState(),
        )

    executor.assert_not_awaited()
    assert messages == [{"role": "user", "content": "start"}]
    assert secret not in caplog.text


@pytest.mark.asyncio
async def test_timeout_is_unknown_attempted_and_blocks_later_replay() -> None:
    client = _client(max_tool_steps=1)
    state = _CallState()

    async def slow_executor(*_args: Any, **_kwargs: Any) -> str:
        await asyncio.sleep(1)
        return '{"state":"ready"}'

    setattr(slow_executor, "_aila_icuhub_tool_names", {"icuhub_alias": "generic_git.read_branch"})
    sent: list[dict[str, Any]] = []

    async def final_completion(**kwargs: Any) -> Any:
        sent.append(kwargs)
        return SimpleNamespace(
            usage=None,
            choices=[SimpleNamespace(
                message=SimpleNamespace(content="done", tool_calls=None),
                finish_reason="stop",
            )],
        )

    provider = SimpleNamespace(
        chat=SimpleNamespace(completions=SimpleNamespace(create=final_completion))
    )
    await client._tool_loop(
        client=provider,
        routing=LLMRouting(
            model_id="test/model", base_url="http://llm.test", api_key="key",
            max_tokens=256, temperature=0.0, max_tool_steps=1, task_type="routing",
            tool_timeout_s=0.001,
        ),
        messages=[],
        response_format=None,
        tools=[{"type": "function", "function": {"name": "icuhub_alias"}}],
        tool_executor=slow_executor,
        initial_choice=_choice_with_tool({"repository": "org/repo"}),
        initial_usage={},
        call_state=state,
    )

    assert state.tools_attempted == 1
    assert state.tools_unknown == 1
    assert state.tools_ready == 0
    assert client._attempt_gate_blocks_retry(state, RuntimeError("later"), 0, "test/model")
    error = client._wrap_non_retryable_after_attempt(RuntimeError("later"), state)
    assert error.tools_attempted == 1
    assert error.tools_unknown == 1
    assert "tool_timeout" in json.dumps(sent)


def test_call_state_distinguishes_ready_pending_failed_and_unknown() -> None:
    state = _CallState()
    for result in (
        '{"state":"ready"}',
        '{"state":"pending_approval"}',
        '{"state":"error","is_error":true}',
        "transport returned no typed outcome",
    ):
        state.start_tool()
        state.record_result(result)

    assert state.error_kwargs() == {
        "tools_attempted": 4,
        "tools_ready": 1,
        "tools_pending": 1,
        "tools_failed": 1,
        "tools_unknown": 1,
    }
