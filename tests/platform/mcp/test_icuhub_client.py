from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock

import pytest

from aila.platform.mcp.client import McpClient, compact_tool_spec
from aila.platform.mcp.mcp_session import McpRequestContext, McpSession


class PendingSession(McpSession):
    async def request(
        self,
        method: str,
        params: dict[str, Any],
        *,
        timeout: float,
        context: McpRequestContext | None = None,
    ) -> Any:
        assert method == "tools/call"
        assert context is not None
        assert context.method == "tools/call"
        assert params["_meta"]["idempotency_key"] == "stable"
        return {
            "content": [{
                "type": "text",
                "text": (
                    '{"action_id":"a1","state":"pending_approval",'
                    '"correlation_id":"c1"}'
                ),
            }],
            "structuredContent": {
                "action_id": "a1",
                "state": "pending_approval",
                "correlation_id": "c1",
            },
        }

    async def aclose(self) -> None:
        return None


@pytest.mark.asyncio
async def test_client_preserves_action_state_and_annotations() -> None:
    session = PendingSession()
    client = McpClient(
        server_id="icuhub",
        base_url="http://icuhub.test",
        transport="mcp-http",
    )
    client.mcp_session = AsyncMock(return_value=session)  # type: ignore[method-assign]
    context = McpRequestContext(
        method="tools/call",
        meta={"idempotency_key": "stable"},
        replay_safe=False,
    )
    try:
        result = await client.call_tool("jira.create_issue", {}, context=context)
    finally:
        await client.aclose()
    assert result["state"] == "pending_approval"
    assert result["action_id"] == "a1"
    assert result["correlation_id"] == "c1"
    assert result["_mcp_structured"]["state"] == "pending_approval"
    spec = compact_tool_spec({
        "name": "jira.create_issue",
        "inputSchema": {
            "type": "object",
            "properties": {"summary": {"type": "string"}},
        },
        "annotations": {
            "readOnlyHint": False,
            "destructiveHint": False,
            "idempotentHint": True,
            "openWorldHint": True,
        },
    })
    assert spec["inputSchema"]["properties"]["summary"]["type"] == "string"
    assert spec["annotations"]["readOnlyHint"] is False
    assert spec["annotations"]["idempotentHint"] is True
