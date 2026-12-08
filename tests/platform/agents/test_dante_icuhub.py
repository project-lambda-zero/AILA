"""Focused tests for Dante's personal ICUHUB tool path.

All provider, gateway, and prompt seams are in-memory. These tests pin the
request-scope user identity, safe per-turn aliases, bounded tool execution,
typed pending results, and the no-fallback-after-tool-commit invariant.
"""
from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import pytest

import aila.platform.agents.dante.agent as dante_agent
from aila.platform.agents.dante.agent import (
    DanteAgent,
    DanteReply,
    _icuhub_native_tools,
)
from aila.platform.llm.client import LLMResponse
from aila.platform.llm.errors import LLMError
from aila.platform.mcp.icuhub_safety import IcuHubSecretArgumentError


class _DanteClient:
    def __init__(self, payloads: list[Any]) -> None:
        self._payloads = payloads
        self.chat_json_calls: list[dict[str, Any]] = []
        self.chat_calls: list[dict[str, Any]] = []

    async def chat_json(
        self,
        task_type: str,
        messages: list[dict[str, Any]],
        schema: dict[str, Any],
        **kwargs: Any,
    ) -> LLMResponse:
        payload = self._payloads.pop(0)
        self.chat_json_calls.append({
            "task_type": task_type,
            "messages": messages,
            "schema": schema,
            "kwargs": kwargs,
        })
        if isinstance(payload, BaseException):
            raise payload
        return payload

    async def chat(
        self,
        task_type: str,
        messages: list[dict[str, Any]],
        **kwargs: Any,
    ) -> LLMResponse:
        self.chat_calls.append({
            "task_type": task_type,
            "messages": messages,
            "kwargs": kwargs,
        })
        return LLMResponse(content="plain fallback", model="test")


class _Gateway:
    instances: list[_Gateway] = []

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.catalog_payload = [
            {
                "name": "generic_git.read_branch",
                "description": "Read a repository branch",
                "inputSchema": {
                    "type": "object",
                    "properties": {"repository": {"type": "string"}},
                    "required": ["repository"],
                    "additionalProperties": False,
                },
                "annotations": {"readOnlyHint": True},
            }
        ]
        self.call_payloads: list[Any] = [{
            "state": "pending_approval",
            "pending_approval": True,
            "is_error": False,
            "action_id": "approval-1",
            "result": None,
        }, {
            "state": "pending_approval",
            "pending_approval": True,
            "is_error": False,
            "action_id": "approval-1",
            "result": None,
        }]
        _Gateway.instances.append(self)

    async def list_tool_specs(self, **kwargs: Any) -> list[dict[str, Any]]:
        self.calls.append({"method": "list", "kwargs": kwargs})
        return list(self.catalog_payload)

    async def call(self, tool_name: str, arguments: Any, **kwargs: Any) -> dict[str, Any]:
        self.calls.append({
            "method": "call",
            "tool_name": tool_name,
            "arguments": arguments,
            "kwargs": kwargs,
        })
        return self.call_payloads.pop(0)


def _patch_prompt(monkeypatch: pytest.MonkeyPatch) -> None:
    async def empty_context(*_args: Any, **_kwargs: Any) -> str:
        return ""

    async def effective_task_type(task_type: str, *_args: Any, **_kwargs: Any) -> str:
        return task_type

    monkeypatch.setattr(
        dante_agent,
        "_build_investigations_context",
        empty_context,
    )
    monkeypatch.setattr(
        dante_agent,
        "resolve_effective_task_type",
        effective_task_type,
    )
    async def resolve_prompt(*_args: Any, **_kwargs: Any) -> Any:
        return SimpleNamespace(body="Dante prompt", version="test")

    monkeypatch.setattr(
        dante_agent._REGISTRY,
        "resolve",
        resolve_prompt,
    )


@pytest.fixture(autouse=True)
def _gateway_double(monkeypatch: pytest.MonkeyPatch) -> None:
    _Gateway.instances = []
    monkeypatch.setattr(dante_agent, "IcuHubMcpGateway", _Gateway)
    _patch_prompt(monkeypatch)


def test_icuhub_native_tools_use_safe_hash_aliases() -> None:
    tools, aliases = _icuhub_native_tools([
        {
            "name": "forcepoint_dlp.list-policy-v1",
            "description": "List DLP policies",
            "inputSchema": {
                "type": "object",
                "properties": {"scope": {"type": "string"}},
                "additionalProperties": False,
            },
            "annotations": {"readOnlyHint": True, "destructiveHint": False},
        },
    ])
    assert len(tools) == 1
    alias = tools[0]["function"]["name"]
    assert alias.startswith("icuhub_")
    assert alias != "forcepoint_dlp.list-policy-v1"
    assert aliases[alias] == "forcepoint_dlp.list-policy-v1"
    assert tools[0]["function"]["parameters"]["type"] == "object"
    assert "readOnlyHint=True" in tools[0]["function"]["description"]


@pytest.mark.asyncio
async def test_dante_responds_with_bounded_personal_tools_and_typed_pending_result() -> None:
    reply_payload = json.dumps({
        "reply": "Approval is required for the block action.",
        "actions": [],
    })
    client = _DanteClient([LLMResponse(content=reply_payload, model="test")])
    agent = DanteAgent(client=client)  # type: ignore[arg-type]

    reply = await agent.respond(
        query="block that connection",
        history=[],
        session_id="session-1",
        execution_id="message-1",
        user_id="user-1",
        team_id="team-a",
    )
    assert isinstance(reply, DanteReply)
    assert reply.text == "Approval is required for the block action."

    gateway = _Gateway.instances[0]
    assert gateway.calls[0] == {
        "method": "list",
        "kwargs": {"user_id": "user-1", "team_id": "team-a"},
    }
    call = client.chat_json_calls[0]
    assert call["kwargs"]["max_tool_steps"] == 8
    assert call["kwargs"]["tools"] is not None
    executor = call["kwargs"]["tool_executor"]
    assert executor is not None
    alias = call["kwargs"]["tools"][0]["function"]["name"]
    result_text = await executor(alias, {"repository": "org/repo"})
    result = json.loads(result_text)
    assert result["state"] == "pending_approval"
    assert gateway.calls[-1]["tool_name"] == "generic_git.read_branch"
    assert gateway.calls[-1]["kwargs"]["user_id"] == "user-1"
    assert gateway.calls[-1]["kwargs"]["team_id"] == "team-a"
    assert gateway.calls[-1]["kwargs"]["idempotency_namespace"] == "dante:session-1:message-1"


@pytest.mark.asyncio
async def test_dante_executor_preserves_a_stable_per_turn_namespace() -> None:
    client = _DanteClient([LLMResponse(content=json.dumps({
        "reply": "done",
        "actions": [],
    }), model="test")])
    agent = DanteAgent(client=client)  # type: ignore[arg-type]
    await agent.respond(
        query="same request",
        history=[{"role": "assistant", "content": "prior"}],
        session_id="session-1",
        execution_id="message-1",
        user_id="user-1",
        team_id="team-a",
    )
    executor = client.chat_json_calls[0]["kwargs"]["tool_executor"]
    assert executor is not None
    alias = client.chat_json_calls[0]["kwargs"]["tools"][0]["function"]["name"]
    await executor(alias, {})
    await executor(alias, {})
    namespaces = [
        call["kwargs"]["idempotency_namespace"]
        for call in _Gateway.instances[0].calls
        if call["method"] == "call"
    ]
    assert namespaces[0] == namespaces[1]
    assert len(namespaces[0]) > len("dante:")


@pytest.mark.asyncio
async def test_post_attempt_llm_error_reports_mixed_outcomes_without_fallback() -> None:
    interrupted = LLMError(
        "provider rejected response",
        tools_attempted=4,
        tools_ready=1,
        tools_pending=1,
        tools_failed=1,
        tools_unknown=1,
    )
    client = _DanteClient([interrupted])
    agent = DanteAgent(client=client)  # type: ignore[arg-type]

    reply = await agent.respond(
        query="run the action",
        history=[],
        session_id="session-1",
        execution_id="message-1",
        user_id="user-1",
        team_id="team-a",
    )
    assert "1 operation(s) succeeded" in reply.text
    assert "1 operation(s) are pending approval and have not completed" in reply.text
    assert "1 operation(s) failed or were not authorized" in reply.text
    assert "1 operation(s) have an unknown outcome" in reply.text
    assert "operations completed" not in reply.text
    assert "did not replay" in reply.text
    assert client.chat_calls == []
    assert client.chat_json_calls[0]["kwargs"]["tools"] is not None


@pytest.mark.asyncio
async def test_pre_attempt_llm_error_uses_plain_chat_without_tool_replay() -> None:
    client = _DanteClient([
        LLMError("provider rejected strict schema", tools_attempted=0),
        LLMResponse(content=json.dumps({"reply": "plain", "actions": []}), model="test"),
    ])
    agent = DanteAgent(client=client)  # type: ignore[arg-type]
    reply = await agent.respond(
        query="question",
        history=[],
        session_id="session-1",
        execution_id="message-1",
    )
    assert reply.text == "plain fallback"
    assert len(client.chat_calls) == 1
    assert client.chat_calls[0]["kwargs"] == {"team_id": None}


@pytest.mark.asyncio
async def test_identical_conversations_use_execution_scoped_stable_namespaces() -> None:
    async def namespace_for(session_id: str, execution_id: str) -> str:
        client = _DanteClient([LLMResponse(content=json.dumps({
            "reply": "done",
            "actions": [],
        }), model="test")])
        agent = DanteAgent(client=client)  # type: ignore[arg-type]
        await agent.respond(
            query="identical request",
            history=[{"role": "assistant", "content": "identical history"}],
            session_id=session_id,
            execution_id=execution_id,
            user_id="user-1",
            team_id="team-a",
        )
        executor = client.chat_json_calls[0]["kwargs"]["tool_executor"]
        alias = client.chat_json_calls[0]["kwargs"]["tools"][0]["function"]["name"]
        await executor(alias, {})
        gateway = _Gateway.instances[-1]
        return gateway.calls[-1]["kwargs"]["idempotency_namespace"]

    first = await namespace_for("session-a", "message-a")
    retry = await namespace_for("session-a", "message-a")
    other_session = await namespace_for("session-b", "message-b")
    other_execution = await namespace_for("session-a", "message-c")

    assert first == retry
    assert len({first, other_session, other_execution}) == 3


@pytest.mark.asyncio
async def test_personal_executor_rejects_nested_secret_before_gateway() -> None:
    secret = "native-personal-secret"
    client = _DanteClient([LLMResponse(content=json.dumps({
        "reply": "done",
        "actions": [],
    }), model="test")])
    agent = DanteAgent(client=client)  # type: ignore[arg-type]
    await agent.respond(
        query="rotate this",
        history=[],
        session_id="session-1",
        execution_id="message-1",
        user_id="user-1",
        team_id="team-a",
    )
    executor = client.chat_json_calls[0]["kwargs"]["tool_executor"]
    alias = client.chat_json_calls[0]["kwargs"]["tools"][0]["function"]["name"]

    with pytest.raises(IcuHubSecretArgumentError) as excinfo:
        await executor(alias, {"nested": {"password": secret}})

    assert secret not in str(excinfo.value)
    assert [call["method"] for call in _Gateway.instances[-1].calls] == ["list"]
