from __future__ import annotations

import json

import httpx
import pytest

from aila.platform.mcp.mcp_session import McpHttpSession, McpRequestContext


@pytest.mark.asyncio
async def test_icuhub_http_authenticates_every_rpc_metadata_sse_rehandshake_and_delete() -> None:
    requests: list[tuple[str, dict[str, object]]] = []
    initialize_count = 0
    refuse_once = True

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal initialize_count, refuse_once
        assert request.headers["Authorization"] == "Bearer live-token"
        assert request.headers["X-Correlation-Id"] == "investigation-1"
        if request.method == "DELETE":
            requests.append(("DELETE", {}))
            return httpx.Response(200)
        if request.method == "GET":
            return httpx.Response(
                200,
                headers={"Content-Type": "text/event-stream"},
                text='data: {"jsonrpc":"2.0","method":"notifications/message","params":{}}\n\n',
            )
        message = json.loads(request.content)
        method = str(message["method"])
        requests.append((method, message))
        if method == "initialize":
            initialize_count += 1
            return httpx.Response(
                200,
                headers={"Mcp-Session-Id": "session-1"},
                json={"jsonrpc": "2.0", "id": message["id"], "result": {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}}},
            )
        if method == "notifications/initialized":
            return httpx.Response(202)
        if method == "tools/list" and refuse_once:
            refuse_once = False
            return httpx.Response(400, json={"error": "stale session"})
        if method == "tools/list":
            return httpx.Response(
                200,
                headers={"Content-Type": "text/event-stream"},
                text=f'data: {json.dumps({"jsonrpc": "2.0", "id": message["id"], "result": {"tools": [{"name": "jira.list_issues", "inputSchema": {"type": "object"}}]}})}\n\n',
            )
        result: dict[str, object] = {}
        if method == "tools/call":
            result = {
                "content": [{"type": "text", "text": '{"action_id":"a1","state":"pending_approval"}'}],
                "structuredContent": {"action_id": "a1", "state": "pending_approval", "correlation_id": "investigation-1"},
            }
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": message.get("id"), "result": result})

    transport = httpx.MockTransport(handler)
    http = httpx.AsyncClient(transport=transport)
    context = McpRequestContext(
        headers={"Authorization": "Bearer live-token", "X-Correlation-Id": "investigation-1"},
        meta={"idempotency_key": "call-1", "correlation_id": "investigation-1", "branch_id": "b1", "turn": 3},
        http_client=http,
    )

    async def close_context() -> McpRequestContext:
        return McpRequestContext(
            headers=context.headers,
            http_client=httpx.AsyncClient(transport=transport),
            close_http_client=True,
        )

    session = McpHttpSession("http://icuhub.test")
    session._close_context_factory = close_context
    try:
        tools = await session.list_tools(timeout=5, context=context)
        assert tools[0]["name"] == "jira.list_issues"
        result = await session.call_tool("jira.create_issue", {"summary": "x"}, timeout=5, context=context)
        assert result["structuredContent"]["state"] == "pending_approval"
        assert await session.request("ping", {}, timeout=5, context=context) == {}
        events = [event async for event in session.listen(timeout=5, context=context)]
        assert events[0]["method"] == "notifications/message"
    finally:
        await session.aclose()
        await http.aclose()

    assert initialize_count == 2
    methods = [method for method, _ in requests]
    assert methods.count("initialize") == 2
    assert methods.count("notifications/initialized") == 2
    assert methods[-1] == "DELETE"
    call = next(message for method, message in requests if method == "tools/call")
    assert call["params"]["_meta"] == context.meta
    for method, message in requests:
        if method == "tools/call":
            assert "Authorization" not in json.dumps(message)
