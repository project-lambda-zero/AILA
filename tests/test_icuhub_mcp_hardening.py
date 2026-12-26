"""Consumer-visible regressions for personal ICUHUB MCP hardening."""
from __future__ import annotations

import asyncio
from collections import OrderedDict
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from typing import Any
from unittest.mock import AsyncMock

import pytest

from aila.platform.mcp import icuhub_gateway as gateway_module
from aila.platform.mcp.client import McpCatalogFetchError, McpClient
from aila.platform.mcp.icuhub_gateway import (
    IcuHubMcpGateway,
    _CATALOG_LOCKS,
    _CATALOGS,
    _SESSION_KEYS,
    _namespace_key,
    invalidate_principal,
    validate_with_schema,
)
from aila.platform.mcp.mcp_session import (
    _SHARED,
    _SHARED_LOCKS,
    McpHttpError,
    McpSession,
    shared_session,
)
from aila.platform.mcp.tool_hash import (
    reset_tool_hash_registry,
    snapshot_tool_hashes,
    verify_or_record_tool_specs,
)
from aila.platform.services.icuhub import (
    IcuHubExecutionPrincipal,
    bind_icuhub_principal,
)


def _principal(suffix: str = "hardening") -> IcuHubExecutionPrincipal:
    return IcuHubExecutionPrincipal(
        user_id=f"user-{suffix}",
        team_id="team-a",
        grant_id=f"grant-{suffix}",
        icuhub_subject=f"subject-{suffix}",
    )


def _key(principal: IcuHubExecutionPrincipal) -> tuple[str, ...]:
    return _namespace_key(
        principal,
        base_url="https://icuhub.example.test",
        client_id="aila",
    )


def _spec(name: str = "connections.query", *, read_only: bool = True) -> dict[str, Any]:
    return {
        "name": name,
        "description": "Execute the governed operation",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "limit": {"type": "number"},
            },
            "additionalProperties": False,
        },
        "outputSchema": None,
        "annotations": {"readOnlyHint": read_only},
    }


class _GatewayClient:
    def __init__(
        self,
        *,
        catalogs: list[Any] | None = None,
        results: list[Any] | None = None,
    ) -> None:
        self.catalogs = list(catalogs or [])
        self.results = list(results or [])
        self.calls: list[dict[str, Any]] = []
        self.closed = 0

    async def list_tool_specs(self, *, context: Any = None) -> list[dict[str, Any]]:
        del context
        payload = self.catalogs.pop(0)
        if isinstance(payload, BaseException):
            raise payload
        return payload

    async def call_tool(
        self,
        tool_name: str,
        arguments: dict[str, Any],
        *,
        context: Any = None,
    ) -> Any:
        self.calls.append({
            "tool_name": tool_name,
            "arguments": arguments,
            "context": context,
        })
        payload = self.results.pop(0)
        if isinstance(payload, BaseException):
            raise payload
        return payload

    async def aclose(self) -> None:
        self.closed += 1


def _install_gateway_client(
    monkeypatch: pytest.MonkeyPatch,
    principal: IcuHubExecutionPrincipal,
    specs: list[dict[str, Any]],
    client: _GatewayClient,
) -> None:
    key = _key(principal)

    async def catalog_for(_principal: IcuHubExecutionPrincipal) -> Any:
        return specs, key

    async def client_for(_principal: IcuHubExecutionPrincipal) -> Any:
        return client, key

    monkeypatch.setattr(
        gateway_module,
        "resolve_icuhub_principal",
        AsyncMock(return_value=principal),
    )
    monkeypatch.setattr(IcuHubMcpGateway, "_catalog_for", staticmethod(catalog_for))
    monkeypatch.setattr(IcuHubMcpGateway, "_client", staticmethod(client_for))


@pytest.mark.asyncio
async def test_catalog_excludes_credential_management_and_secret_schemas(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("catalog-filter")
    safe = _spec("connections.query")
    rotate = _spec("connections.rotate", read_only=False)
    rotate["inputSchema"]["properties"] = {"value": {"type": "string"}}
    token_query = _spec("vendor.queryWithToken")
    token_query["inputSchema"]["properties"] = {
        "access_token": {"type": "string"},
    }
    client = _GatewayClient(catalogs=[[safe, rotate, token_query]])

    async def client_for(_principal: IcuHubExecutionPrincipal) -> Any:
        return client, _key(principal)

    monkeypatch.setattr(IcuHubMcpGateway, "_client", staticmethod(client_for))
    monkeypatch.setattr(
        gateway_module,
        "_ensure_invalidation_listener",
        AsyncMock(),
    )
    reset_tool_hash_registry()
    try:
        specs, _ = await IcuHubMcpGateway()._catalog_for(principal)
    finally:
        _CATALOGS.pop(asyncio.get_running_loop(), None)
        _CATALOG_LOCKS.pop(asyncio.get_running_loop(), None)
        _SESSION_KEYS.pop(asyncio.get_running_loop(), None)
    assert [spec["name"] for spec in specs] == ["connections.query"]


@pytest.mark.asyncio
async def test_secret_arguments_are_rejected_before_principal_or_transport(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    resolve = AsyncMock()
    monkeypatch.setattr(gateway_module, "resolve_icuhub_principal", resolve)
    client_factory = AsyncMock()
    monkeypatch.setattr(IcuHubMcpGateway, "_client", client_factory)

    result = await IcuHubMcpGateway().call(
        "connections.query",
        {"query": {"nested": [{"api_token": "do-not-persist"}]}},
        user_id="user-a",
    )

    assert result["status"] == "error"
    assert result["error_kind"] == "secret_arguments_rejected"
    assert "do-not-persist" not in str(result)
    resolve.assert_not_called()
    client_factory.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("top_level", [True, False])
async def test_pending_approval_survives_output_schema_and_identifiers(
    monkeypatch: pytest.MonkeyPatch,
    top_level: bool,
) -> None:
    principal = _principal(f"pending-{top_level}")
    spec = _spec("connections.block", read_only=False)
    spec["inputSchema"]["properties"]["query"]["pattern"] = "^blocked$"
    spec["outputSchema"] = {
        "type": "object",
        "required": ["result"],
        "properties": {"result": {"type": "object"}},
    }
    if top_level:
        raw = {
            "status": "pending_approval",
            "state": "pending_approval",
            "action_id": "action-top",
            "correlation_id": "corr-top",
        }
    else:
        raw = {
            "status": "ready",
            "_mcp_structured": {
                "state": "pending_approval",
                "action_id": "action-structured",
                "correlation_id": "corr-structured",
            },
        }
    client = _GatewayClient(results=[raw])
    _install_gateway_client(monkeypatch, principal, [spec], client)

    async with bind_icuhub_principal(principal):
        result = await IcuHubMcpGateway().call(
            "connections.block",
            {"query": "blocked"},
            idempotency_namespace="session:message:execution",
        )

    assert result["status"] == "pending_approval"
    assert result["state"] == "pending_approval"
    assert result["pending_approval"] is True
    assert result["action_id"] == ("action-top" if top_level else "action-structured")
    assert result["correlation_id"] == ("corr-top" if top_level else "corr-structured")


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["mystery", "", None])
async def test_unknown_or_missing_mutation_state_fails_closed(
    monkeypatch: pytest.MonkeyPatch,
    state: str | None,
) -> None:
    principal = _principal(f"state-{state}")
    spec = _spec("connections.block", read_only=False)
    structured: dict[str, Any] = {"result": {"accepted": True}}
    if state is not None:
        structured["state"] = state
    client = _GatewayClient(results=[{
        "_mcp_structured": structured,
    }])
    _install_gateway_client(monkeypatch, principal, [spec], client)

    async with bind_icuhub_principal(principal):
        result = await IcuHubMcpGateway().call(
            "connections.block",
            {"query": "x"},
            idempotency_namespace="execution",
        )
    assert result["status"] == "error"
    assert result["error_kind"] == "invalid_response"
    assert result["state"] == "error"


@pytest.mark.asyncio
async def test_exclusive_numeric_constraints_allow_only_open_interval(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for value in (1, 2):
        with pytest.raises(gateway_module.IcuHubSchemaError):
            validate_with_schema(value, {
                "type": "number",
                "exclusiveMinimum": 1,
                "exclusiveMaximum": 2,
            })
    validate_with_schema(1.5, {
        "type": "number",
        "exclusiveMinimum": 1,
        "exclusiveMaximum": 2,
    })
    with pytest.raises(gateway_module.IcuHubSchemaError, match="finite number"):
        validate_with_schema(1.5, {"type": "number", "exclusiveMinimum": "1"})

    # The same constraints are enforced on the consumer-facing gateway path.
    principal = _principal("numeric")
    spec = _spec()
    spec["inputSchema"]["properties"]["limit"] = {
        "type": "number",
        "exclusiveMinimum": 1,
        "exclusiveMaximum": 2,
    }
    client = _GatewayClient()
    _install_gateway_client(monkeypatch, principal, [spec], client)
    async with bind_icuhub_principal(principal):
        result = await IcuHubMcpGateway().call("connections.query", {"limit": 2})
    assert result["error_kind"] == "schema_validation"
    assert client.calls == []


@pytest.mark.asyncio
async def test_catastrophic_pattern_times_out_without_blocking_loop(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("regex")
    spec = _spec()
    spec["inputSchema"]["properties"]["query"] = {
        "type": "string",
        "pattern": "^(a|aa)+$",
    }
    client = _GatewayClient()
    _install_gateway_client(monkeypatch, principal, [spec], client)
    ticks = 0

    async def heartbeat() -> None:
        nonlocal ticks
        while True:
            ticks += 1
            await asyncio.sleep(0.001)

    beat = asyncio.create_task(heartbeat())
    try:
        async with bind_icuhub_principal(principal):
            result = await IcuHubMcpGateway().call(
                "connections.query",
                {"query": "a" * 1000 + "!"},
            )
    finally:
        beat.cancel()
        try:
            await beat
        except asyncio.CancelledError:
            pass
    assert result["status"] == "error"
    assert result["error_kind"] == "schema_validation"
    assert "time limit" in result["error"]
    assert ticks > 0
    assert client.calls == []


@pytest.mark.asyncio
async def test_failed_first_catalog_never_creates_empty_hash_pin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("catalog-recovery")
    key = _key(principal)
    namespace = "\0".join(key)
    pin_key = ("personal", "icuhub", namespace)
    spec = _spec("connections.query")
    client = _GatewayClient(catalogs=[
        McpCatalogFetchError("transport unavailable"),
        [spec],
        [spec],
    ])

    async def client_for(_principal: IcuHubExecutionPrincipal) -> Any:
        return client, key

    monkeypatch.setattr(IcuHubMcpGateway, "_client", staticmethod(client_for))
    monkeypatch.setattr(gateway_module, "_ensure_invalidation_listener", AsyncMock())
    monkeypatch.setattr(gateway_module, "_CATALOG_TTL_SECONDS", 0.0)
    reset_tool_hash_registry()
    gate = IcuHubMcpGateway()
    try:
        with pytest.raises(McpCatalogFetchError):
            await gate._catalog_for(principal)
        assert pin_key not in snapshot_tool_hashes()

        first, _ = await gate._catalog_for(principal)
        second, _ = await gate._catalog_for(principal)
        assert first == second == [spec]
        assert pin_key in snapshot_tool_hashes()
    finally:
        loop = asyncio.get_running_loop()
        _CATALOGS.pop(loop, None)
        _CATALOG_LOCKS.pop(loop, None)
        _SESSION_KEYS.pop(loop, None)
        reset_tool_hash_registry()


@pytest.mark.asyncio
async def test_invalidation_clears_exact_hash_pins_and_is_retryable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("old-pin")
    other = _principal("other-pin")
    key = _key(principal)
    other_key = _key(other)
    old_pin = ("personal", "icuhub", "\0".join(key))
    other_pin = ("personal", "icuhub", "\0".join(other_key))
    verify_or_record_tool_specs(*old_pin[:2], [_spec()], strict=True, namespace=old_pin[2])
    verify_or_record_tool_specs(*other_pin[:2], [_spec()], strict=True, namespace=other_pin[2])
    loop = asyncio.get_running_loop()
    _CATALOGS[loop] = OrderedDict({
        key: gateway_module._CatalogEntry(expires_at=1.0, specs=()),
        other_key: gateway_module._CatalogEntry(expires_at=1.0, specs=()),
    })
    _SESSION_KEYS[loop] = OrderedDict({key: None, other_key: None})
    close = AsyncMock()
    monkeypatch.setattr(gateway_module, "close_shared_session", close)
    try:
        await invalidate_principal(principal)
        await invalidate_principal(principal)
        assert old_pin not in snapshot_tool_hashes()
        assert other_pin in snapshot_tool_hashes()
        assert key not in _CATALOGS[loop]
        assert other_key in _CATALOGS[loop]
        assert close.await_count == 1
    finally:
        _CATALOGS.pop(loop, None)
        _CATALOG_LOCKS.pop(loop, None)
        _SESSION_KEYS.pop(loop, None)
        reset_tool_hash_registry()


@pytest.mark.asyncio
async def test_failed_session_close_remains_retryable() -> None:
    principal = _principal("retry-close")
    key = _key(principal)
    loop = asyncio.get_running_loop()

    class _FlakySession(McpSession):
        def __init__(self) -> None:
            super().__init__()
            self.calls = 0

        async def request(
            self,
            method: str,
            params: dict[str, Any],
            *,
            timeout: float,
            context: Any = None,
        ) -> Any:
            del method, params, timeout, context
            return {}

        async def aclose(self) -> None:
            self.calls += 1
            if self.calls == 1:
                raise OSError("close failed once")

    session = _FlakySession()
    namespace = gateway_module._session_namespace(key)
    session_key = ("mcp-http", key[-1])
    _SESSION_KEYS[loop] = OrderedDict({key: None})
    _CATALOGS[loop] = OrderedDict({
        key: gateway_module._CatalogEntry(expires_at=1.0, specs=()),
    })
    try:
        assert await shared_session(
            namespace=namespace,
            key=session_key,
            factory=lambda: session,
        ) is session
        with pytest.raises(RuntimeError, match="cleanup failed"):
            await invalidate_principal(principal)
        assert key in _SESSION_KEYS[loop]
        assert session.calls == 1

        await invalidate_principal(principal)
        assert key not in _SESSION_KEYS[loop]
        assert session.calls == 2
    finally:
        _SESSION_KEYS.pop(loop, None)
        _CATALOGS.pop(loop, None)
        _CATALOG_LOCKS.pop(loop, None)
        _SHARED.pop(loop, None)
        _SHARED_LOCKS.pop(loop, None)


@pytest.mark.asyncio
async def test_registered_listener_targets_originating_loop(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    loop = asyncio.get_running_loop()
    principal = _principal("cross-loop")
    key = _key(principal)
    registered: list[Any] = []

    async def register(listener: Any) -> Any:
        registered.append(listener)
        return lambda: None

    monkeypatch.setattr(gateway_module, "register_icuhub_invalidation_listener", register)
    monkeypatch.setattr(gateway_module, "close_shared_session", AsyncMock())
    _CATALOGS[loop] = OrderedDict({
        key: gateway_module._CatalogEntry(expires_at=1.0, specs=()),
    })
    _SESSION_KEYS[loop] = OrderedDict({key: None})
    gateway_module._INVALIDATION_UNREGISTER.pop(loop, None)
    try:
        await gateway_module._ensure_invalidation_listener()
        # Invoke the registration from a different OS thread/event loop.  Its
        # completion means cleanup ran on the loop that owns the catalog.
        await asyncio.to_thread(asyncio.run, registered[0](principal))
        assert key not in _CATALOGS[loop]
        assert key not in _SESSION_KEYS[loop]
    finally:
        gateway_module._INVALIDATION_UNREGISTER.pop(loop, None)
        gateway_module._INVALIDATION_LOCKS.pop(loop, None)
        _CATALOGS.pop(loop, None)
        _CATALOG_LOCKS.pop(loop, None)
        _SESSION_KEYS.pop(loop, None)


@pytest.mark.asyncio
async def test_process_listener_recovers_after_transient_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    reconnected = asyncio.Event()

    class _Coordinator:
        def __init__(self) -> None:
            self.calls = 0

        async def listen(self) -> None:
            self.calls += 1
            if self.calls == 1:
                raise OSError("temporary Redis disconnect")
            reconnected.set()
            await asyncio.Future()

    coordinator = _Coordinator()
    monkeypatch.setattr(gateway_module, "icuhub_invalidations", coordinator)
    monkeypatch.setattr(gateway_module, "_INVALIDATION_RETRY_SECONDS", 0.0)
    task = gateway_module.start_icuhub_invalidation_listener()
    try:
        await asyncio.wait_for(reconnected.wait(), timeout=1.0)
        assert coordinator.calls >= 2
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass


class _NativeSession:
    def __init__(self, payload: Any) -> None:
        self.payload = payload

    async def call_tool(self, *_args: Any, **_kwargs: Any) -> Any:
        if isinstance(self.payload, BaseException):
            raise self.payload
        return self.payload


@pytest.mark.asyncio
async def test_native_result_and_error_text_are_scrubbed_at_transport(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    @asynccontextmanager
    async def recorder(**_kwargs: Any) -> AsyncGenerator[dict[str, Any], None]:
        ctx: dict[str, Any] = {}
        yield ctx
        captured.update(ctx)

    client = McpClient(
        server_id="icuhub",
        base_url="https://icuhub.example.test",
        transport="mcp-http",
        recorder=recorder,
    )
    monkeypatch.setattr(
        client,
        "mcp_session",
        AsyncMock(return_value=_NativeSession({
            "content": [{
                "type": "text",
                "text": "Authorization: Bearer abc123 api_token=abcdef",
            }],
            "structuredContent": {
                "state": "ready",
                "result": {"note": "Basic dXNlcjpwYXNz", "safe": "public"},
            },
        })),
    )
    ready = await client.call_tool("connections.query", {})
    assert "abc123" not in str(ready)
    assert "abcdef" not in str(ready)
    assert "dXNlcjpwYXNz" not in str(ready)
    assert "public" in str(ready)

    monkeypatch.setattr(
        client,
        "mcp_session",
        AsyncMock(return_value=_NativeSession(
            McpHttpError("Authorization: Basic abcdef api_token=abcdef"),
        )),
    )
    failed = await client.call_tool("connections.query", {})
    assert failed["status"] == "error"
    assert "abcdef" not in str(failed)
    assert "abcdef" not in str(captured)


class _CatalogSession(McpSession):
    def __init__(self, result: Any) -> None:
        super().__init__()
        self.result = result

    async def request(
        self,
        method: str,
        params: dict[str, Any],
        *,
        timeout: float,
        context: Any = None,
    ) -> Any:
        del method, params, timeout, context
        return self.result

    async def aclose(self) -> None:
        return None


@pytest.mark.asyncio
async def test_native_protocol_failure_is_not_valid_empty_catalog(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = McpClient(
        server_id="icuhub",
        base_url="https://icuhub.example.test",
        transport="mcp-http",
    )
    monkeypatch.setattr(
        client,
        "mcp_session",
        AsyncMock(return_value=_CatalogSession({"tools": None})),
    )
    with pytest.raises(McpCatalogFetchError):
        await client.list_tool_specs()

    monkeypatch.setattr(
        client,
        "mcp_session",
        AsyncMock(return_value=_CatalogSession({"tools": []})),
    )
    assert await client.list_tool_specs() == []
