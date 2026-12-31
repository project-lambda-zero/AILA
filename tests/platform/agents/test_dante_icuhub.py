"""Focused tests for Dante's generic operation and personal ICUHUB paths.

All model, service, and prompt seams are in-memory. Tests pin full caller
identity, generic and direct tool surfaces, bounded execution, server-created proposals,
team filtering, and typed pending/unknown outcomes without replay.
"""
from __future__ import annotations

import json
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any

import pytest
from sqlalchemy import String
from sqlalchemy.dialects import postgresql

import aila.platform.agents.dante.agent as dante_agent
import aila.platform.prompts.seeds as prompt_seeds
from aila.platform.agents.dante.agent import DanteAgent, DanteReply
from aila.platform.llm.client import LLMResponse
from aila.platform.llm.errors import LLMError
from aila.platform.mcp.icuhub_safety import IcuHubSecretArgumentError
from aila.platform.operations.models import (
    McpOperationBinding,
    OperationContext,
    OperationDescriptor,
    OperationProposal,
    OperationResult,
    OperationSearchResult,
)

_BUILD_INVESTIGATIONS_CONTEXT = dante_agent._build_investigations_context


def test_reply_delta_parser_matches_final_text_across_escape_boundaries() -> None:
    deltas: list[str] = []
    parser = dante_agent._ReplyDeltaParser(deltas.append)
    chunks = [
        r'  {"reply":"  Hel',
        r'lo\n wor',
        r'ld \ud83e',
        r'\udde0  "}',
    ]

    for chunk in chunks:
        parser.feed(chunk)

    assert "".join(deltas) == "Hello\n world 🧠"
    assert json.loads("".join(chunks))["reply"].strip() == "".join(deltas)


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


class _OperationService:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.descriptor = OperationDescriptor(
            operation_id="mcp.icuhub.generic_git.read_branch",
            origin="mcp",
            server_id="icuhub",
            summary="Read a repository branch",
            description="Read a repository branch through the personal connection",
            input_schema={
                "type": "object",
                "properties": {"repository": {"type": "string"}},
                "required": ["repository"],
                "additionalProperties": False,
            },
            risk="read",
            delivery="json",
            grant_required=True,
            fingerprint="fingerprint-1",
            binding=McpOperationBinding(
                server_id="icuhub",
                tool_name="generic_git.read_branch",
            ),
        )
        self.result = OperationResult(
            status="pending_approval",
            operation_id=self.descriptor.operation_id,
            data={"action_id": "approval-1"},
        )

    async def search_page(self, query: str, **kwargs: Any) -> OperationSearchResult:
        self.calls.append({"method": "search", "query": query, "kwargs": kwargs})
        return OperationSearchResult(
            items=[self.descriptor],
            total=7,
            module_counts={"icuhub": 7},
            origin_counts={"mcp": 7},
        )

    async def describe(self, operation_id: str, **kwargs: Any) -> OperationDescriptor:
        self.calls.append({
            "method": "describe",
            "operation_id": operation_id,
            "kwargs": kwargs,
        })
        return self.descriptor

    async def invoke(
        self,
        operation_id: str,
        arguments: dict[str, Any],
        **kwargs: Any,
    ) -> OperationResult:
        self.calls.append({
            "method": "invoke",
            "operation_id": operation_id,
            "arguments": arguments,
            "kwargs": kwargs,
        })
        return self.result


def _operation_kwargs(
    service: _OperationService,
    *,
    session_id: str = "session-1",
    execution_id: str = "message-1",
) -> dict[str, Any]:
    context = OperationContext(
        user_id="user-1",
        team_id="team-a",
        role="operator",
        auth_type="user",
        asgi_app=object(),
        auth_headers={"authorization": "Bearer request-scoped"},
        session_id=session_id,
        message_id=execution_id,
        idempotency_key=f"dante:{session_id}:{execution_id}",
    )
    return {"operation_service": service, "operation_context": context}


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
def _prompt_double(monkeypatch: pytest.MonkeyPatch) -> None:
    _patch_prompt(monkeypatch)


@pytest.mark.asyncio
async def test_generic_tools_plus_deterministic_direct_aliases() -> None:
    client = _DanteClient([LLMResponse(content=json.dumps({"reply": "done"}), model="test")])
    service = _OperationService()
    agent = DanteAgent(client=client)  # type: ignore[arg-type]
    await agent.respond(
        query="what can you do?",
        history=[],
        session_id="session-1",
        execution_id="message-1",
        **_operation_kwargs(service),
    )
    call = client.chat_json_calls[0]
    names = [tool["function"]["name"] for tool in call["kwargs"]["tools"]]
    assert names[:3] == ["operation_search", "operation_describe", "operation_invoke"]
    assert len(names) == 4
    direct = call["kwargs"]["tools"][3]
    assert direct["function"]["name"].startswith("aila_generic_git_read_branch_")
    assert len(direct["function"]["name"]) <= 64
    assert service.descriptor.operation_id in direct["function"]["description"]
    assert direct["function"]["parameters"] == service.descriptor.input_schema
    assert call["schema"]["required"] == ["reply"]
    assert "actions" not in call["schema"]["properties"]


@pytest.mark.asyncio
async def test_direct_read_uses_server_alias_and_same_operation_authority() -> None:
    client = _DanteClient([LLMResponse(content=json.dumps({"reply": "done"}), model="test")])
    service = _OperationService()
    service.result = OperationResult(
        status="ready",
        operation_id=service.descriptor.operation_id,
        data={"branch": "main"},
    )
    agent = DanteAgent(client=client)  # type: ignore[arg-type]
    await agent.respond(
        query="read the repository branch",
        history=[],
        session_id="session-1",
        execution_id="message-1",
        **_operation_kwargs(service),
    )
    call = client.chat_json_calls[0]
    alias = call["kwargs"]["tools"][3]["function"]["name"]
    executor = call["kwargs"]["tool_executor"]

    raw = await executor(alias, {"repository": "org/repo"})
    result = json.loads(raw)
    invocation = service.calls[-1]

    assert result["status"] == "ready"
    assert invocation["method"] == "invoke"
    assert invocation["operation_id"] == service.descriptor.operation_id
    assert invocation["arguments"] == {"repository": "org/repo"}
    assert invocation["kwargs"]["confirmed"] is False
    assert getattr(executor, "_aila_icuhub_tool_names")[alias] == service.descriptor.operation_id

    unknown = json.loads(await executor("aila_generic_git_read_branch_000000000000", {}))
    assert unknown["error"]["kind"] == "unknown_tool"
    assert sum(call["method"] == "invoke" for call in service.calls) == 1


@pytest.mark.asyncio
async def test_dante_responds_with_bounded_personal_tools_and_typed_pending_result() -> None:
    reply_payload = json.dumps({"reply": "Approval is required for the block action."})
    client = _DanteClient([LLMResponse(content=reply_payload, model="test")])
    service = _OperationService()
    agent = DanteAgent(client=client)  # type: ignore[arg-type]

    reply = await agent.respond(
        query="block that connection",
        history=[],
        session_id="session-1",
        execution_id="message-1",
        **_operation_kwargs(service),
    )
    assert isinstance(reply, DanteReply)
    assert reply.text == "Approval is required for the block action."

    call = client.chat_json_calls[0]
    assert call["kwargs"]["max_tool_steps"] == 8
    executor = call["kwargs"]["tool_executor"]
    search_result = json.loads(await executor("operation_search", {"query": ""}))
    assert search_result["total"] == 7
    assert search_result["origin_counts"] == {"mcp": 7}
    assert len(search_result["items"]) == 1

    result_text = await executor("operation_invoke", {
        "operation_id": service.descriptor.operation_id,
        "arguments": {"repository": "org/repo"},
    })
    result = json.loads(result_text)
    assert result["state"] == "pending_approval"
    invocation = service.calls[-1]
    assert invocation["operation_id"] == service.descriptor.operation_id
    assert invocation["kwargs"]["confirmed"] is False
    context = invocation["kwargs"]["context"]
    assert context.user_id == "user-1"
    assert context.team_id == "team-a"
    assert context.role == "operator"
    assert context.auth_type == "user"
    assert context.idempotency_key == "dante:session-1:message-1"


@pytest.mark.asyncio
async def test_dante_executor_preserves_a_stable_per_turn_context() -> None:
    client = _DanteClient([LLMResponse(content=json.dumps({"reply": "done"}), model="test")])
    service = _OperationService()
    agent = DanteAgent(client=client)  # type: ignore[arg-type]
    await agent.respond(
        query="same request",
        history=[{"role": "assistant", "content": "prior"}],
        session_id="session-1",
        execution_id="message-1",
        **_operation_kwargs(service),
    )
    executor = client.chat_json_calls[0]["kwargs"]["tool_executor"]
    request = {
        "operation_id": service.descriptor.operation_id,
        "arguments": {"repository": "org/repo"},
    }
    await executor("operation_invoke", request)
    await executor("operation_invoke", request)
    contexts = [
        call["kwargs"]["context"]
        for call in service.calls
        if call["method"] == "invoke"
    ]
    assert contexts[0] is contexts[1]
    assert contexts[0].idempotency_key == "dante:session-1:message-1"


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
    service = _OperationService()
    agent = DanteAgent(client=client)  # type: ignore[arg-type]

    reply = await agent.respond(
        query="run the action",
        history=[],
        session_id="session-1",
        execution_id="message-1",
        **_operation_kwargs(service),
    )
    assert "1 tool call(s) succeeded or were accepted" in reply.text
    assert "1 operation(s) require operator action and have not completed" in reply.text
    assert "1 operation(s) failed, conflicted, or were not authorized" in reply.text
    assert "1 operation(s) have a pending or unknown outcome" in reply.text
    assert "operations completed" not in reply.text
    assert "did not replay" in reply.text
    assert client.chat_calls == []
    assert client.chat_json_calls[0]["kwargs"]["tools"] is not None


@pytest.mark.asyncio
async def test_pre_attempt_llm_error_uses_plain_chat_without_tool_replay() -> None:
    client = _DanteClient([
        LLMError("provider rejected strict schema", tools_attempted=0),
        LLMResponse(content=json.dumps({"reply": "plain"}), model="test"),
    ])
    service = _OperationService()
    agent = DanteAgent(client=client)  # type: ignore[arg-type]
    reply = await agent.respond(
        query="question",
        history=[],
        session_id="session-1",
        execution_id="message-1",
        **_operation_kwargs(service),
    )
    assert reply.text == "plain fallback"
    assert len(client.chat_calls) == 1
    assert client.chat_calls[0]["kwargs"] == {"team_id": "team-a"}


@pytest.mark.asyncio
async def test_identical_conversations_use_execution_scoped_stable_namespaces() -> None:
    async def namespace_for(session_id: str, execution_id: str) -> str:
        client = _DanteClient([LLMResponse(content=json.dumps({"reply": "done"}), model="test")])
        service = _OperationService()
        agent = DanteAgent(client=client)  # type: ignore[arg-type]
        await agent.respond(
            query="identical request",
            history=[{"role": "assistant", "content": "identical history"}],
            session_id=session_id,
            execution_id=execution_id,
            **_operation_kwargs(
                service,
                session_id=session_id,
                execution_id=execution_id,
            ),
        )
        executor = client.chat_json_calls[0]["kwargs"]["tool_executor"]
        await executor("operation_invoke", {
            "operation_id": service.descriptor.operation_id,
            "arguments": {},
        })
        invocation = service.calls[-1]
        return invocation["kwargs"]["context"].idempotency_key

    first = await namespace_for("session-a", "message-a")
    retry = await namespace_for("session-a", "message-a")
    other_session = await namespace_for("session-b", "message-b")
    other_execution = await namespace_for("session-a", "message-c")

    assert first == retry
    assert len({first, other_session, other_execution}) == 3


@pytest.mark.asyncio
async def test_personal_executor_rejects_nested_secret_before_operation_service() -> None:
    secret = "native-personal-secret"
    client = _DanteClient([LLMResponse(content=json.dumps({"reply": "done"}), model="test")])
    service = _OperationService()
    agent = DanteAgent(client=client)  # type: ignore[arg-type]
    await agent.respond(
        query="rotate this",
        history=[],
        session_id="session-1",
        execution_id="message-1",
        **_operation_kwargs(service),
    )
    executor = client.chat_json_calls[0]["kwargs"]["tool_executor"]

    with pytest.raises(IcuHubSecretArgumentError) as excinfo:
        await executor("operation_invoke", {
            "operation_id": service.descriptor.operation_id,
            "arguments": {"nested": {"password": secret}},
        })

    assert secret not in str(excinfo.value)
    assert all(call["method"] != "invoke" for call in service.calls)


@pytest.mark.asyncio
async def test_actions_come_only_from_operation_service_proposals() -> None:
    service = _OperationService()
    proposal = OperationProposal(
        descriptor=service.descriptor,
        arguments={"repository": "org/repo"},
        fingerprint=service.descriptor.fingerprint,
    )
    service.result = OperationResult(
        status="awaiting_confirmation",
        operation_id=service.descriptor.operation_id,
        proposal=proposal,
    )
    client = _DanteClient([LLMResponse(content=json.dumps({
        "reply": "Approval is required.",
        "actions": [{"kind": "operation", "operation_id": "model-invented"}],
    }), model="test")])
    agent = DanteAgent(client=client)  # type: ignore[arg-type]
    pending_reply = await agent.respond(
        query="read then mutate",
        history=[],
        session_id="session-1",
        execution_id="message-1",
        **_operation_kwargs(service),
    )
    executor = client.chat_json_calls[0]["kwargs"]["tool_executor"]
    direct_alias = client.chat_json_calls[0]["kwargs"]["tools"][3]["function"]["name"]
    raw_result = await executor(direct_alias, {"repository": "org/repo"})
    assert json.loads(raw_result)["state"] == "pending_approval"

    # A second identical invocation is deduplicated in the reply actions.
    await executor("operation_invoke", {
        "operation_id": service.descriptor.operation_id,
        "arguments": {"repository": "org/repo"},
    })
    assert pending_reply.text == "Approval is required."
    assert pending_reply.actions == [proposal]
    assert all(
        action.descriptor.operation_id != "model-invented"
        for action in pending_reply.actions
    )


@pytest.mark.asyncio
async def test_describe_and_search_use_valid_bounded_schema_projections() -> None:
    client = _DanteClient([LLMResponse(content=json.dumps({"reply": "done"}), model="test")])
    service = _OperationService()
    service.descriptor.input_schema["$defs"] = {
        "Repository": {
            "type": "object",
            "properties": {"name": {"type": "string", "minLength": 1}},
            "required": ["name"],
        }
    }
    service.descriptor.output_schema = {
        "type": "object",
        "properties": {
            f"field_{index}": {
                "type": "object",
                "description": "Forcepoint incident model " + ("x" * 200),
                "properties": {"nested": {"type": "string"}},
            }
            for index in range(500)
        },
        "$defs": {
            f"Definition{index}": {"type": "object", "description": "y" * 1000}
            for index in range(50)
        },
    }
    agent = DanteAgent(client=client)  # type: ignore[arg-type]
    await agent.respond(
        query="describe DLP incidents",
        history=[],
        session_id="session-1",
        execution_id="message-1",
        **_operation_kwargs(service),
    )
    executor = client.chat_json_calls[0]["kwargs"]["tool_executor"]

    described_raw = await executor("operation_describe", {
        "operation_id": service.descriptor.operation_id,
    })
    described = json.loads(described_raw)
    searched = json.loads(await executor("operation_search", {"query": "DLP"}))

    assert len(described_raw) <= 32 * 1024
    assert described["input_schema"] == service.descriptor.input_schema
    assert described["output_schema_index"]["complete_schema_included"] is False
    assert described["output_schema_index"]["byte_count"] > 32 * 1024
    assert "output_schema" not in described
    assert "input_schema" not in searched["items"][0]
    assert "output_schema" not in searched["items"][0]
    assert searched["catalog_complete"] is True


@pytest.mark.asyncio
async def test_investigation_context_uses_full_module_names_and_database_totals(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class _Result:
        def __init__(self, rows: list[Any]) -> None:
            self._rows = rows

        def all(self) -> list[Any]:
            return self._rows

    class _DB:
        async def exec(self, statement: Any) -> _Result:
            sql = str(statement)
            if "FROM vr_investigations" in sql:
                return _Result([(
                    "vr-1", "running", "VR title", "question", "strategy", "target-1",
                    "Target", "binary", "ready", 3,
                )])
            if "FROM malware_investigations" in sql:
                return _Result([("mw-1", "running", "MW title", "Target", "binary", 4)])
            if "FROM forensics_investigations" in sql:
                return _Result([("for-1", "running", "Question", 4)])
            raise AssertionError("Unexpected investigation query")

    @asynccontextmanager
    async def _scope() -> AsyncGenerator[Any, None]:
        yield _DB()

    monkeypatch.setattr(dante_agent, "async_session_scope", _scope)

    context = await _BUILD_INVESTIGATIONS_CONTEXT()

    assert "3 vulnerability research + 4 malware analysis + 4 digital forensics = 11 investigations" in context
    assert "Vulnerability Research Investigations" in context
    assert "Malware Analysis Investigations" in context
    assert "Digital Forensics Investigations" in context
    assert "Vulnerability Research (VR) Investigations" not in context
    assert "Module codes: VR = vulnerability research, MW = malware analysis, FOR = digital forensics." in context


@pytest.mark.asyncio
async def test_investigation_context_applies_typed_team_filter_to_every_query(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    statements: list[str] = []

    class _Result:
        def all(self) -> list[Any]:
            return []

    class _DB:
        async def exec(self, statement: Any) -> _Result:
            statement.compile(dialect=postgresql.dialect())
            assert isinstance(statement._bindparams["team_id"].type, String)
            statements.append(str(statement))
            return _Result()

    @asynccontextmanager
    async def _scope() -> AsyncGenerator[Any, None]:
        yield _DB()

    monkeypatch.setattr(dante_agent, "async_session_scope", _scope)
    await _BUILD_INVESTIGATIONS_CONTEXT(
        query="VR-E8A5",
        team_id="team-a",
    )
    assert len(statements) == 4
    assert all(":team_id" in statement for statement in statements)
    assert "i.team_id = :team_id" in statements[0]
    assert "i.team_id = :team_id" in statements[1]
    assert "i.team_id = :team_id" in statements[2]
    assert "team_id = :team_id" in statements[3]


@pytest.mark.asyncio
async def test_prompt_seed_promotes_generic_operations_over_obsolete_contract(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    alias_changes: list[dict[str, Any]] = []

    class _Store:
        async def register(self, _key: str, _body: str, **_kwargs: Any) -> str:
            return "1.0.9"

        async def resolve(self, key: str, **_kwargs: Any) -> Any:
            body = "obsolete DanteAction contract" if key.endswith("/dante/default") else "current"
            return SimpleNamespace(body=body)

        async def set_alias(self, key: str, alias: str, version: str, **kwargs: Any) -> None:
            alias_changes.append({
                "key": key,
                "alias": alias,
                "version": version,
                "kwargs": kwargs,
            })

    monkeypatch.setattr(prompt_seeds, "PromptVersionStore", _Store)
    seeded = await prompt_seeds.seed_platform_prompts()
    assert seeded == 1
    assert alias_changes == [{
        "key": "platform/base/dante/default",
        "alias": "production",
        "version": "1.0.9",
        "kwargs": {
            "actor": "bootstrap",
            "reason": "generic operation catalog cutover",
        },
    }]
    assert "DanteAction" not in prompt_seeds.DANTE_TEXT
    assert "operation_search" in prompt_seeds.DANTE_TEXT
    assert "unknown" in prompt_seeds.DANTE_TEXT
    assert "Never ask the operator to paste a password" in prompt_seeds.DANTE_TEXT
    assert "`writeOnly: true`" in prompt_seeds.DANTE_TEXT
    assert "one composite domain operation" in prompt_seeds.DANTE_TEXT
    assert "place it automatically into the next relevant proposal" in prompt_seeds.DANTE_TEXT
    assert "copy, paste, or relay a credential or secret handle" in prompt_seeds.DANTE_TEXT
    assert "Directly listed aila_* functions" in prompt_seeds.DANTE_TEXT
    assert dante_agent.DANTE_PROMPT_VERSION == "dante:v5"


@pytest.mark.asyncio
async def test_prompt_seed_promotes_only_known_stock_v4_not_custom_prompt(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    alias_changes: list[dict[str, Any]] = []
    stock_body = "known stock v4"

    class _Store:
        async def register(self, _key: str, _body: str, **_kwargs: Any) -> str:
            return "1.1.0"

        async def resolve(self, key: str, **_kwargs: Any) -> Any:
            body = stock_body if key.endswith("/dante/default") else "current"
            return SimpleNamespace(body=body)

        async def set_alias(self, key: str, alias: str, version: str, **kwargs: Any) -> None:
            alias_changes.append({"key": key, "alias": alias, "version": version, "kwargs": kwargs})

    monkeypatch.setattr(prompt_seeds, "PromptVersionStore", _Store)
    monkeypatch.setattr(
        prompt_seeds,
        "_STOCK_DANTE_V4_SHA256",
        prompt_seeds.hashlib.sha256(stock_body.encode()).hexdigest(),
    )
    assert await prompt_seeds.seed_platform_prompts() == 1
    assert alias_changes[0]["key"] == "platform/base/dante/default"

    stock_body = "operator-customized production prompt"
    alias_changes.clear()
    assert await prompt_seeds.seed_platform_prompts() == 0
    assert alias_changes == []
