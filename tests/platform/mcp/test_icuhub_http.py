from __future__ import annotations

import json

import httpx
import pytest

from aila.platform.mcp.mcp_session import McpHttpSession, McpRequestContext


@pytest.mark.asyncio
async def test_icuhub_http_refreshes_auth_and_preserves_metadata_sse_and_rehandshake() -> None:
    requests: list[tuple[str, dict[str, object]]] = []
    authorization_headers: list[str] = []
    authorized_methods: list[str] = []
    initialize_count = 0
    refuse_once = True

    async def authorize(context: McpRequestContext) -> dict[str, str]:
        authorized_methods.append(context.method)
        return {"Authorization": f"Bearer token-{len(authorized_methods)}"}

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal initialize_count, refuse_once
        authorization_headers.append(request.headers["Authorization"])
        message = json.loads(request.content)
        method = str(message["method"])
        requests.append((method, message))
        if method == "tools/call":
            assert request.headers["X-Correlation-Id"] == "investigation-1"
        if method == "initialize":
            initialize_count += 1
            return httpx.Response(
                200,
                headers={"Mcp-Session-Id": "session-1"},
                json={
                    "jsonrpc": "2.0",
                    "id": message["id"],
                    "result": {
                        "protocolVersion": "2025-06-18",
                        "capabilities": {"tools": {}},
                    },
                },
            )
        if method == "notifications/initialized":
            return httpx.Response(202)
        if method == "tools/list" and refuse_once:
            refuse_once = False
            return httpx.Response(400, json={"error": "stale session"})
        if method == "tools/list":
            result = {
                "tools": [{
                    "name": "jira.list_issues",
                    "inputSchema": {"type": "object"},
                }],
            }
            payload = {"jsonrpc": "2.0", "id": message["id"], "result": result}
            return httpx.Response(
                200,
                headers={"Content-Type": "text/event-stream"},
                text=f"data: {json.dumps(payload)}\n\n",
            )
        result: dict[str, object] = {}
        if method == "tools/call":
            result = {
                "content": [{
                    "type": "text",
                    "text": '{"action_id":"a1","state":"pending_approval"}',
                }],
                "structuredContent": {
                    "action_id": "a1",
                    "state": "pending_approval",
                    "correlation_id": "investigation-1",
                },
            }
        return httpx.Response(
            200,
            json={"jsonrpc": "2.0", "id": message.get("id"), "result": result},
        )

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    session = McpHttpSession(
        "http://icuhub.test",
        authorization_provider=authorize,
        client_factory=lambda: http,
    )
    try:
        tools = await session.list_tools(
            timeout=5,
            context=McpRequestContext(
                method="tools/list",
                correlation_id="investigation-1",
            ),
        )
        assert tools[0]["name"] == "jira.list_issues"
        context = McpRequestContext(
            method="tools/call",
            scope="operations:execute",
            meta={
                "idempotency_key": "call-1",
                "correlation_id": "investigation-1",
                "branch_id": "b1",
                "turn": 3,
            },
            replay_safe=False,
            correlation_id="investigation-1",
        )
        result = await session.call_tool(
            "jira.create_issue", {"summary": "x"}, timeout=5, context=context,
        )
        assert result["structuredContent"]["state"] == "pending_approval"
        assert await session.request(
            "ping",
            {},
            timeout=5,
            context=McpRequestContext(
                method="ping", correlation_id="investigation-1",
            ),
        ) == {}
    finally:
        await session.aclose()

    assert initialize_count == 2
    methods = [method for method, _ in requests]
    assert methods.count("initialize") == 2
    assert methods.count("notifications/initialized") == 2
    assert len(authorization_headers) == len(requests)
    assert len(set(authorization_headers)) == len(requests)
    assert authorized_methods[:2] == ["initialize", "notifications/initialized"]
    call = next(message for method, message in requests if method == "tools/call")
    params = call["params"]
    assert isinstance(params, dict)
    assert params["_meta"] == context.meta
    assert all("Authorization" not in json.dumps(message) for _, message in requests)
