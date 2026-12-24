"""Focused tests for personal, request-scoped ICUHUB MCP access.

These tests use production gateway seams with in-memory doubles only. No ICUHUB
server, Redis, vendor credential, or live MCP process is required.
"""
from __future__ import annotations

import asyncio
from collections import OrderedDict
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock

import pytest

from aila.platform.mcp import icuhub_gateway as gateway_module
from aila.platform.mcp.icuhub_gateway import (
    _CATALOG_LOCKS,
    _CATALOGS,
    _SESSION_KEYS,
    IcuHubMcpGateway,
    _namespace_key,
    current_icuhub_call_principal,
    invalidate_principal,
)
from aila.platform.mcp.mcp_session import (
    _SHARED,
    _SHARED_LOCKS,
    McpSession,
    shared_session,
)
from aila.platform.services.icuhub import (
    IcuHubDeploymentIdentity,
    IcuHubExecutionPrincipal,
    IcuHubGrantInactiveError,
    IcuHubGrantRequiredError,
    IcuHubIssuedToken,
    bind_icuhub_principal,
)


def _principal(suffix: str, *, team_id: str | None = "team-a") -> IcuHubExecutionPrincipal:
    return IcuHubExecutionPrincipal(
        user_id=f"user-{suffix}",
        team_id=team_id,
        grant_id=f"grant-{suffix}",
        icuhub_subject=f"icuhub-subject-{suffix}",
    )


class _FakeClient:
    def __init__(self, calls: list[dict[str, Any]], payloads: list[Any]) -> None:
        self.calls = calls
        self._payloads = payloads
        self.closed = 0

    async def call_tool(self, tool_name: str, arguments: dict[str, Any], context: Any = None) -> Any:
        self.calls.append({
            "tool_name": tool_name,
            "arguments": arguments,
            "context": context,
        })
        payload = self._payloads.pop(0)
        if isinstance(payload, BaseException):
            raise payload
        return payload

    async def aclose(self) -> None:
        self.closed += 1


def _spec(
    name: str,
    *,
    required: list[str] | None = None,
    read_only: bool = True,
) -> dict[str, Any]:
    return {
        "name": name,
        "description": f"operation {name}",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "minLength": 1},
                "limit": {"type": "integer", "minimum": 1, "maximum": 100},
            },
            "required": required or [],
            "additionalProperties": False,
        },
        "annotations": {
            "readOnlyHint": read_only,
            "destructiveHint": not read_only,
            "idempotentHint": read_only,
            "openWorldHint": True,
        },
        "_meta": {"correlation": "urn:icuhub:test"},
    }


@pytest.mark.asyncio
async def test_call_principal_revalidates_bound_and_explicit_user(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("one")
    seen: list[tuple[str | None, str | None, str | None]] = []

    async def resolve(
        user_id: str,
        *,
        team_id: str | None = None,
        grant_id: str | None = None,
    ) -> IcuHubExecutionPrincipal:
        seen.append((user_id, team_id, grant_id))
        assert (user_id, team_id, grant_id) == (
            principal.user_id,
            principal.team_id,
            principal.grant_id,
        )
        return principal

    monkeypatch.setattr(gateway_module, "resolve_icuhub_principal", resolve)
    async with bind_icuhub_principal(principal):
        assert await current_icuhub_call_principal() == principal
        assert await current_icuhub_call_principal(user_id=principal.user_id) == principal
    assert seen == [
        (principal.user_id, principal.team_id, principal.grant_id),
        (principal.user_id, principal.team_id, principal.grant_id),
    ]

    async with bind_icuhub_principal(principal):
        with pytest.raises(gateway_module.IcuHubPrincipalError, match="does not match"):
            await current_icuhub_call_principal(user_id="other-user")


@pytest.mark.asyncio
async def test_no_link_returns_no_catalog_and_no_tools(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def resolve(*_args: Any, **_kwargs: Any) -> Any:
        raise IcuHubGrantRequiredError("No personal ICUHUB grant is linked")

    client_created = False

    class _UnexpectedClient:
        def __init__(self, *_args: Any, **_kwargs: Any) -> None:
            nonlocal client_created
            client_created = True

    monkeypatch.setattr(gateway_module, "resolve_icuhub_principal", resolve)
    monkeypatch.setattr(gateway_module, "McpClient", _UnexpectedClient)
    gate = IcuHubMcpGateway()
    assert await gate.list_tool_specs() == []
    result = await gate.call("connection.operation", {})
    assert result["state"] == "error"
    assert result["error_kind"] == "grant_required"
    assert client_created is False


@pytest.mark.asyncio
async def test_inactive_bound_grant_is_not_silently_treated_as_unlinked(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("inactive")
    monkeypatch.setattr(
        gateway_module,
        "resolve_icuhub_principal",
        AsyncMock(side_effect=IcuHubGrantInactiveError("grant is inactive")),
    )
    async with bind_icuhub_principal(principal):
        result = await IcuHubMcpGateway().call("connection.query", {})
    assert result["state"] == "error"
    assert result["error_kind"] == "grant_inactive"
    assert result["is_error"] is True


@pytest.mark.asyncio
async def test_schema_rejection_is_local_and_honest(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("schema")
    spec = _spec("connection.read")
    namespace_key = _namespace_key(
        principal,
        base_url="https://icuhub.example.test",
        client_id="aila",
    )

    async def catalog_for(_principal: IcuHubExecutionPrincipal) -> Any:
        return [spec], namespace_key

    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(gateway_module, "resolve_icuhub_principal", AsyncMock(return_value=principal))
    monkeypatch.setattr(
        IcuHubMcpGateway,
        "_catalog_for",
        staticmethod(catalog_for),
    )
    monkeypatch.setattr(
        IcuHubMcpGateway,
        "_client",
        AsyncMock(side_effect=AssertionError("transport must not be reached")),
    )

    async with bind_icuhub_principal(principal):
        result = await IcuHubMcpGateway().call(
            "connection.read",
            {"query": "", "limit": 0},
        )
    assert result["state"] == "error"
    assert result["error_kind"] == "schema_validation"
    assert calls == []


@pytest.mark.asyncio
async def test_pending_action_is_not_success_and_idempotency_key_is_stable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("pending")
    spec = _spec("connection.block", required=["ip"], read_only=False)
    spec["inputSchema"]["properties"]["ip"] = {"type": "string"}
    namespace_key = _namespace_key(
        principal,
        base_url="https://icuhub.example.test",
        client_id="aila",
    )
    payload = {
        "_mcp_structured": {
            "action_id": "action-1",
            "state": "pending_approval",
            "correlation_id": "corr-1",
        }
    }
    client = _FakeClient(calls=[], payloads=[payload, payload])

    async def catalog_for(_principal: IcuHubExecutionPrincipal) -> Any:
        return [spec], namespace_key

    monkeypatch.setattr(gateway_module, "resolve_icuhub_principal", AsyncMock(return_value=principal))
    monkeypatch.setattr(IcuHubMcpGateway, "_catalog_for", staticmethod(catalog_for))
    monkeypatch.setattr(
        IcuHubMcpGateway,
        "_client",
        AsyncMock(return_value=(client, namespace_key)),
    )

    async with bind_icuhub_principal(principal):
        gate = IcuHubMcpGateway()
        first = await gate.call(
            "connection.block",
            {"ip": "10.0.0.1"},
            idempotency_namespace="forensics:inv:branch:3",
        )
        second = await gate.call(
            "connection.block",
            {"ip": "10.0.0.1"},
            idempotency_namespace="forensics:inv:branch:3",
        )

    assert first["state"] == "pending_approval"
    assert first["pending_approval"] is True
    assert first["is_error"] is False
    assert first["action_id"] == "action-1"
    assert second == first
    keys = [call["context"].meta["idempotency_key"] for call in client.calls]
    assert keys[0] == keys[1]
    assert keys[0].startswith("aila-")
    assert len(keys[0]) == len("aila-") + 64
    assert client.closed == 2
    assert all(
        call["context"].replay_safe is False and call["context"].correlation_id
        for call in client.calls
    )


@pytest.mark.asyncio
async def test_read_result_is_ready_and_secret_free(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("ready")
    spec = _spec("connection.read")
    namespace_key = _namespace_key(
        principal,
        base_url="https://icuhub.example.test",
        client_id="aila",
    )
    raw_result = {
        "_mcp_structured": {
            "result": {
                "token": "eyJhbGciOiJIUzI1NiJ9.payload.signature",
                "access_token": "not-secret-but-redacted",
                "items": ["public-result"],
            }
        }
    }
    client = _FakeClient(calls=[], payloads=[raw_result])

    async def catalog_for(_principal: IcuHubExecutionPrincipal) -> Any:
        return [spec], namespace_key

    monkeypatch.setattr(gateway_module, "resolve_icuhub_principal", AsyncMock(return_value=principal))
    monkeypatch.setattr(IcuHubMcpGateway, "_catalog_for", staticmethod(catalog_for))
    monkeypatch.setattr(
        IcuHubMcpGateway,
        "_client",
        AsyncMock(return_value=(client, namespace_key)),
    )

    async with bind_icuhub_principal(principal):
        result = await IcuHubMcpGateway().call(
            "connection.read",
            {"query": "public", "limit": 10},
        )
    encoded = str(result)
    assert result["state"] == "ready"
    assert result["pending_approval"] is False
    assert result["result"]["items"] == ["public-result"]
    assert "eyJhbGci" not in encoded
    assert "not-secret-but-redacted" not in encoded
    assert client.calls[0]["context"].replay_safe is True
    assert client.calls[0]["context"].meta == {}


@pytest.mark.asyncio
async def test_catalog_scope_exposes_connection_operations_and_preserves_execute_scopes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Exercise the production catalog path with scope-gated MCP transport behavior."""
    principal = _principal("catalog-scope")
    issued_scopes: list[str] = []
    spec = _spec("archer.search_content")

    class _Broker:
        async def deployment_identity(self) -> IcuHubDeploymentIdentity:
            return IcuHubDeploymentIdentity(
                base_url="https://icuhub.example.test",
                client_id="aila",
            )

        async def issue(
            self,
            _principal: IcuHubExecutionPrincipal,
            *,
            audience: str,
            scope: str,
        ) -> IcuHubIssuedToken:
            assert audience == "icuhub-mcp"
            issued_scopes.append(scope)
            return IcuHubIssuedToken(
                access_token=f"token-{len(issued_scopes)}",
                expires_at=datetime.now(UTC) + timedelta(minutes=4),
                expires_in=240,
                scope=scope,
                grant_id=principal.grant_id,
                subject=principal.icuhub_subject,
            )

    class _Client:
        def __init__(self, **kwargs: Any) -> None:
            self._authorize = kwargs["authorization_provider"]

        async def list_tool_specs(self, *, context: Any) -> list[dict[str, Any]]:
            await self._authorize(context)
            # Mirror the MCP server's scope check so the assertion exercises
            # tools/list gating rather than merely inspecting the constant.
            if "connections:read" not in context.scope.split():
                return []
            return [spec]

        async def aclose(self) -> None:
            return None

    monkeypatch.setattr(gateway_module, "IcuHubTokenBroker", lambda: _Broker())
    monkeypatch.setattr(gateway_module, "McpClient", _Client)
    monkeypatch.setattr(gateway_module, "_ensure_invalidation_listener", AsyncMock())
    monkeypatch.setattr(gateway_module, "verify_or_record_tool_specs", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(gateway_module, "resolve_icuhub_principal", AsyncMock(return_value=principal))

    async with bind_icuhub_principal(principal):
        specs = await IcuHubMcpGateway().list_tool_specs()

    assert [item["name"] for item in specs] == ["archer.search_content"]
    assert len(issued_scopes) == 1
    assert set(issued_scopes[0].split()) == {
        "connections:read",
        "operations:execute",
        "actions:execute",
    }


@pytest.mark.asyncio
async def test_fresh_token_is_issued_for_each_http_authorization(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("token")
    issued: list[IcuHubIssuedToken] = []

    class _Broker:
        async def deployment_identity(self) -> Any:
            return type(
                "Identity",
                (),
                {"base_url": "https://icuhub.example.test", "client_id": "aila"},
            )()

        async def issue(
            self,
            _principal: IcuHubExecutionPrincipal,
            *,
            audience: str,
            scope: str,
        ) -> IcuHubIssuedToken:
            token = IcuHubIssuedToken(
                access_token=f"token-{len(issued)}",
                expires_at=datetime.now(UTC) + timedelta(minutes=4),
                expires_in=240,
                scope=scope,
                grant_id=principal.grant_id,
                subject=principal.icuhub_subject,
            )
            issued.append(token)
            return token

    captured: dict[str, Any] = {}

    class _Client:
        def __init__(self, **kwargs: Any) -> None:
            captured.update(kwargs)

    monkeypatch.setattr(gateway_module, "IcuHubTokenBroker", lambda: _Broker())
    monkeypatch.setattr(gateway_module, "McpClient", _Client)
    _, key_a = await IcuHubMcpGateway()._client(principal)
    headers_a = await captured["authorization_provider"](
        type("Context", (), {"scope": "operations:execute actions:execute"})()
    )
    _, key_b = await IcuHubMcpGateway()._client(principal)
    assert key_a == key_b
    headers_b = await captured["authorization_provider"](
        type("Context", (), {"scope": "operations:execute actions:execute"})()
    )

    assert headers_a == {"Authorization": "Bearer token-0"}
    assert headers_b == {"Authorization": "Bearer token-1"}
    assert len(issued) == 2


@pytest.mark.asyncio
async def test_session_and_catalog_names_are_partitioned_by_full_principal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: list[str] = []

    class _Broker:
        async def deployment_identity(self) -> Any:
            return type(
                "Identity",
                (),
                {"base_url": "https://icuhub.example.test", "client_id": "aila"},
            )()

    class _Client:
        def __init__(self, **kwargs: Any) -> None:
            captured.append(kwargs["session_namespace"])

    monkeypatch.setattr(gateway_module, "IcuHubTokenBroker", lambda: _Broker())
    monkeypatch.setattr(gateway_module, "McpClient", _Client)

    first = _principal("same")
    second = IcuHubExecutionPrincipal(
        user_id=first.user_id,
        team_id=first.team_id,
        grant_id="grant-new-after-relink",
        icuhub_subject=first.icuhub_subject,
    )
    await IcuHubMcpGateway()._client(first)
    await IcuHubMcpGateway()._client(first)
    await IcuHubMcpGateway()._client(second)
    assert len(captured) == 3
    assert captured[0] == captured[1]
    assert captured[0] != captured[2]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("field", "changed_value"),
    [
        ("base_url", "https://two.example.test"),
        ("client_id", "other-client"),
    ],
)
async def test_expected_identity_blocks_deployment_switch_between_catalog_and_dispatch(
    monkeypatch: pytest.MonkeyPatch,
    field: str,
    changed_value: str,
) -> None:
    principal = _principal(f"deployment-switch-{field}")
    expected = IcuHubDeploymentIdentity(
        base_url="https://one.example.test/",
        client_id="reviewed-client",
    )
    changed_values = expected.model_dump(mode="json")
    changed_values[field] = changed_value
    changed = IcuHubDeploymentIdentity(**changed_values)
    identities = [expected, changed]
    clients: list[dict[str, Any]] = []
    tool_calls: list[dict[str, Any]] = []
    spec = _spec("connection.block", read_only=False)

    class _Broker:
        async def deployment_identity(self) -> IcuHubDeploymentIdentity:
            return identities.pop(0)

    class _Client:
        def __init__(self, **kwargs: Any) -> None:
            clients.append(kwargs)

        async def list_tool_specs(self, *, context: Any) -> list[dict[str, Any]]:
            return [spec]

        async def call_tool(
            self,
            tool_name: str,
            arguments: dict[str, Any],
            *,
            context: Any,
        ) -> dict[str, Any]:
            tool_calls.append({"tool_name": tool_name, "arguments": arguments})
            return {"status": "completed", "state": "completed"}

        async def aclose(self) -> None:
            return None

    monkeypatch.setattr(gateway_module, "IcuHubTokenBroker", lambda: _Broker())
    monkeypatch.setattr(gateway_module, "McpClient", _Client)
    monkeypatch.setattr(gateway_module, "_ensure_invalidation_listener", AsyncMock())
    monkeypatch.setattr(
        gateway_module,
        "verify_or_record_tool_specs",
        lambda *_args, **_kwargs: None,
    )
    monkeypatch.setattr(
        gateway_module,
        "resolve_icuhub_principal",
        AsyncMock(return_value=principal),
    )

    async with bind_icuhub_principal(principal):
        result = await IcuHubMcpGateway().call(
            spec["name"],
            {"query": "blocked"},
            idempotency_namespace="reviewed-execution",
            refresh_catalog=True,
            expected_spec=spec,
            expected_identity=expected,
        )

    assert result["error_kind"] == "deployment_drift"
    assert result["outcome"] == "not_attempted"
    assert tool_calls == []
    assert len(clients) == 1
    assert clients[0]["base_url"] == "https://one.example.test"
    assert identities == []


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["denied", "cancelled", "conflict"])
async def test_explicit_structured_terminal_errors_keep_their_state(state: str) -> None:
    result = await gateway_module._normalize_tool_result(
        {
            "status": "error",
            "_mcp_structured": {
                "state": state,
                "action_id": f"action-{state}",
                "result": {"reason": "bounded"},
            },
        },
        _spec("connection.block", read_only=False),
    )

    assert result["status"] == state
    assert result["state"] == state
    assert result["is_error"] is True
    assert result["error_kind"] == state
    assert result["action_id"] == f"action-{state}"


@pytest.mark.asyncio
async def test_invalidation_removes_matching_grant_across_execution_teams_only(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    loop = asyncio.get_running_loop()
    principal = _principal("old")
    other_team = IcuHubExecutionPrincipal(
        user_id=principal.user_id,
        team_id="team-b",
        grant_id=principal.grant_id,
        icuhub_subject=principal.icuhub_subject,
    )
    other = _principal("other")
    key = _namespace_key(principal, base_url="https://icuhub.example.test", client_id="aila")
    other_team_key = _namespace_key(
        other_team, base_url="https://icuhub.example.test", client_id="aila"
    )
    other_key = _namespace_key(other, base_url="https://icuhub.example.test", client_id="aila")
    assert key != other_team_key
    _CATALOGS[loop] = OrderedDict({
        key: gateway_module._CatalogEntry(expires_at=1.0, specs=()),
        other_team_key: gateway_module._CatalogEntry(expires_at=1.0, specs=()),
        other_key: gateway_module._CatalogEntry(expires_at=1.0, specs=()),
    })
    _SESSION_KEYS[loop] = OrderedDict({key: None, other_team_key: None, other_key: None})
    closed: list[tuple[str, tuple[str, ...]]] = []

    async def close(*, namespace: str, key: tuple[str, ...]) -> None:
        closed.append((namespace, key))

    monkeypatch.setattr(gateway_module, "close_shared_session", close)
    try:
        await invalidate_principal(principal)
        assert key not in _CATALOGS[loop]
        assert key not in _SESSION_KEYS[loop]
        assert other_team_key not in _CATALOGS[loop]
        assert other_team_key not in _SESSION_KEYS[loop]
        assert other_key in _CATALOGS[loop]
        assert other_key in _SESSION_KEYS[loop]
        assert len(closed) == 2
        assert {item[0] for item in closed} == {
            gateway_module._session_namespace(key),
            gateway_module._session_namespace(other_team_key),
        }
        assert {item[1] for item in closed} == {("mcp-http", "https://icuhub.example.test")}
    finally:
        _CATALOGS.pop(loop, None)
        _CATALOG_LOCKS.pop(loop, None)
        _SESSION_KEYS.pop(loop, None)


@pytest.mark.asyncio
async def test_output_schema_violation_is_rejected_without_success(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("output-schema")
    spec = _spec("connection.read")
    spec["outputSchema"] = {
        "type": "object",
        "properties": {
            "result": {
                "type": "object",
                "properties": {"count": {"type": "integer"}},
                "required": ["count"],
                "additionalProperties": False,
            }
        },
        "required": ["result"],
        "additionalProperties": False,
    }
    namespace_key = _namespace_key(
        principal,
        base_url="https://icuhub.example.test",
        client_id="aila",
    )
    client = _FakeClient(calls=[], payloads=[{
        "_mcp_structured": {"result": {"count": "not-an-integer"}},
    }])

    async def catalog_for(_principal: IcuHubExecutionPrincipal) -> Any:
        return [spec], namespace_key

    monkeypatch.setattr(gateway_module, "resolve_icuhub_principal", AsyncMock(return_value=principal))
    monkeypatch.setattr(IcuHubMcpGateway, "_catalog_for", staticmethod(catalog_for))
    monkeypatch.setattr(
        IcuHubMcpGateway,
        "_client",
        AsyncMock(return_value=(client, namespace_key)),
    )

    async with bind_icuhub_principal(principal):
        result = await IcuHubMcpGateway().call("connection.read", {"query": "x"})
    assert result["state"] == "error"
    assert result["error_kind"] == "invalid_response"
    assert result["is_error"] is True
    assert "$.result.count" in result["error"]
    assert "JSON type" in result["error"]
    assert "not-an-integer" not in result["error"]


@pytest.mark.asyncio
async def test_gateway_registers_grant_invalidation_listener(monkeypatch: pytest.MonkeyPatch) -> None:
    registered: list[Any] = []
    unregistered = False

    async def register(listener: Any) -> Any:
        registered.append(listener)

        def unregister() -> None:
            nonlocal unregistered
            unregistered = True

        return unregister

    monkeypatch.setattr(
        gateway_module,
        "register_icuhub_invalidation_listener",
        register,
    )
    loop = asyncio.get_running_loop()
    gateway_module._INVALIDATION_UNREGISTER.pop(loop, None)
    try:
        await gateway_module._ensure_invalidation_listener()
        assert len(registered) == 1
        assert callable(registered[0])
        await gateway_module._ensure_invalidation_listener()
        assert registered == [registered[0]]
    finally:
        gateway_module._INVALIDATION_UNREGISTER.pop(loop, None)
        gateway_module._INVALIDATION_LOCKS.pop(loop, None)
    assert unregistered is False


@pytest.mark.asyncio
async def test_shared_session_lru_really_closes_evicted_sessions() -> None:
    loop = asyncio.get_running_loop()
    _SHARED.pop(loop, None)
    _SHARED_LOCKS.pop(loop, None)
    closed: list[str] = []

    class _Session(McpSession):
        def __init__(self, name: str) -> None:
            super().__init__()
            self.name = name

        async def request(
            self,
            method: str,
            params: dict[str, Any],
            *,
            timeout: float,
            context: Any = None,
        ) -> Any:
            raise AssertionError(f"unexpected request: {method} {params!r}")

        async def aclose(self) -> None:
            closed.append(self.name)

    try:
        session = await shared_session(
            namespace="icuhub-test",
            key=("first",),
            factory=lambda: _Session("first"),
            capacity=2,
        )
        assert await shared_session(
            namespace="icuhub-test",
            key=("first",),
            factory=lambda: _Session("replacement"),
            capacity=2,
        ) is session
        await shared_session(
            namespace="icuhub-test",
            key=("second",),
            factory=lambda: _Session("second"),
            capacity=2,
        )
        await shared_session(
            namespace="icuhub-test",
            key=("third",),
            factory=lambda: _Session("third"),
            capacity=2,
        )
        assert closed == ["first"]
    finally:
        _SHARED.pop(loop, None)
        _SHARED_LOCKS.pop(loop, None)
