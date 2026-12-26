from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest
from pydantic import SecretStr

from aila.platform.mcp.client import McpClient, ResolvedInstance, compact_tool_spec
from aila.platform.mcp.mcp_session import McpRequestContext, McpSession
from aila.platform.mcp.middleware import icuhub as middleware_module
from aila.platform.mcp.middleware.icuhub import IcuHubMiddleware
from aila.platform.mcp.server_specs import SERVER_SPECS
from aila.platform.services.icuhub import ICUHUBSettings


def settings(*, allow_writes: bool = False, credential: bool = True) -> ICUHUBSettings:
    return ICUHUBSettings(
        enabled=True,
        mcp_enabled=True,
        mcp_allow_writes=allow_writes,
        credential=SecretStr("token") if credential else None,
        credential_configured=credential,
        credential_source="secret_store" if credential else "none",
    )


class FakeClient:
    def __init__(self) -> None:
        self._timeout = 60.0
        self.contexts: list[McpRequestContext | None] = []
        self.calls: list[tuple[str, dict[str, Any], McpRequestContext | None]] = []
        self.invalidated = False

    async def resolve(self) -> ResolvedInstance:
        return ResolvedInstance(url="http://127.0.0.1:8080", source="config")

    def invalidate_base_url(self) -> None:
        self.invalidated = True

    async def mcp_session(self) -> object:
        return object()

    def invalidate_spec_cache(self) -> None:
        pass

    async def list_tool_specs(self, *, context: McpRequestContext | None = None) -> list[dict[str, Any]]:
        self.contexts.append(context)
        return [
            {"name": "jira.list_issues", "annotations": {"readOnlyHint": True}},
            {"name": "jira.create_issue", "annotations": {"readOnlyHint": False, "destructiveHint": False}},
        ]

    async def call_tool(
        self, action: str, payload: dict[str, Any], *, context: McpRequestContext | None = None,
    ) -> dict[str, Any]:
        self.calls.append((action, payload, context))
        return {"status": "ready", "result": {"ok": True}}


def install_settings(monkeypatch: pytest.MonkeyPatch, resolved: ICUHUBSettings) -> None:
    async def resolve() -> ICUHUBSettings:
        return resolved

    def build(_: ICUHUBSettings) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(200)))

    monkeypatch.setattr(middleware_module, "resolve_icuhub_settings", resolve)
    monkeypatch.setattr(middleware_module, "build_icuhub_http_client", build)


@pytest.mark.asyncio
async def test_middleware_read_call_propagates_context_without_leaking_reserved_kwargs(monkeypatch: pytest.MonkeyPatch) -> None:
    install_settings(monkeypatch, settings())
    client = FakeClient()
    middleware = IcuHubMiddleware(spec=SERVER_SPECS["icuhub"], module_id="vr")
    result = await middleware.forward(client, "jira.list_issues", {  # type: ignore[arg-type]
        "project": "SEC",
        "_aila_call_id": "call-1",
        "_aila_investigation_id": "inv-1",
        "_aila_branch_id": "branch-1",
        "_aila_turn": 4,
    })
    assert result["status"] == "ready"
    action, payload, context = client.calls[0]
    assert action == "jira.list_issues"
    assert payload == {"project": "SEC"}
    assert context is not None
    assert context.headers["Authorization"] == "Bearer token"
    assert context.headers["X-Correlation-Id"] == "inv-1"
    assert context.meta == {
        "idempotency_key": "call-1",
        "correlation_id": "inv-1",
        "branch_id": "branch-1",
        "turn": 4,
    }


@pytest.mark.asyncio
async def test_middleware_denies_write_until_explicitly_enabled(monkeypatch: pytest.MonkeyPatch) -> None:
    client = FakeClient()
    middleware = IcuHubMiddleware(spec=SERVER_SPECS["icuhub"], module_id="vr")
    install_settings(monkeypatch, settings(allow_writes=False))
    denied = await middleware.forward(client, "jira.create_issue", {"_aila_call_id": "stable"})  # type: ignore[arg-type]
    assert denied["status"] == "error"
    assert "writes are disabled" in denied["error"]
    assert client.calls == []

    install_settings(monkeypatch, settings(allow_writes=True))
    allowed = await middleware.forward(client, "jira.create_issue", {"_aila_call_id": "stable"})  # type: ignore[arg-type]
    assert allowed["status"] == "ready"
    assert allowed["idempotency_key"] == "stable"
    assert client.calls[0][2].meta["idempotency_key"] == "stable"


@pytest.mark.asyncio
async def test_middleware_missing_credential_is_not_an_empty_healthy_catalog(monkeypatch: pytest.MonkeyPatch) -> None:
    install_settings(monkeypatch, settings(credential=False))
    client = FakeClient()
    middleware = IcuHubMiddleware(spec=SERVER_SPECS["icuhub"], module_id="vr")
    result = await middleware.forward(client, "jira.list_issues", {})  # type: ignore[arg-type]
    assert result["status"] == "not_configured"
    with pytest.raises(RuntimeError, match="not configured"):
        await middleware.list_tool_specs(client)  # type: ignore[arg-type]


class PendingSession(McpSession):
    def __init__(self) -> None:
        super().__init__()
        self.context: McpRequestContext | None = None

    async def request(
        self, method: str, params: dict[str, Any], *, timeout: float,
        context: McpRequestContext | None = None,
    ) -> Any:
        self.context = context
        assert method == "tools/call"
        assert params["_meta"]["idempotency_key"] == "stable"
        return {
            "content": [{"type": "text", "text": '{"action_id":"a1","state":"pending_approval","correlation_id":"c1"}'}],
            "structuredContent": {"action_id": "a1", "state": "pending_approval", "correlation_id": "c1"},
        }

    async def aclose(self) -> None:
        pass


@pytest.mark.asyncio
async def test_client_preserves_pending_approval_and_annotations() -> None:
    session = PendingSession()
    client = McpClient(server_id="icuhub", base_url="http://icuhub.test", transport="mcp-http")
    client.mcp_session = AsyncMock(return_value=session)  # type: ignore[method-assign]
    context = McpRequestContext(meta={"idempotency_key": "stable"})
    result = await client.call_tool("jira.create_issue", {}, context=context)
    assert result["status"] == "pending_approval"
    assert result["state"] == "pending_approval"
    assert result["action_id"] == "a1"
    assert result["correlation_id"] == "c1"
    spec = compact_tool_spec({
        "name": "jira.create_issue",
        "inputSchema": {"type": "object", "properties": {"summary": {"type": "string"}}},
        "annotations": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": True, "openWorldHint": True},
    })
    assert spec["input_schema"]["properties"]["summary"]["type"] == "string"
    assert spec["annotations"]["readOnlyHint"] is False
    assert spec["annotations"]["idempotentHint"] is True
