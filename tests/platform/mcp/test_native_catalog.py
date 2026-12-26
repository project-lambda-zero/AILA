from __future__ import annotations

from types import SimpleNamespace

import pytest

from aila.api.routers import mcp_instances


class Bridge:
    def __init__(self) -> None:
        self._resolved = None
        self.closed = False

    async def list_tool_specs(self) -> list[dict[str, object]]:
        return [{
            "name": "jira.list_issues",
            "inputSchema": {"type": "object"},
            "annotations": {"readOnlyHint": True},
        }]

    async def aclose(self) -> None:
        self.closed = True


@pytest.mark.asyncio
async def test_catalog_live_probe_binds_native_row_and_hash_includes_annotations(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bridge = Bridge()
    monkeypatch.setattr(mcp_instances, "make_bridge", lambda *args, **kwargs: bridge)
    row = SimpleNamespace(
        id="instance-1",
        name="custom_native",
        endpoint="http://127.0.0.1:8080",
        module_scope="vr",
        transport="mcp-http",
    )
    specs = await mcp_instances._fetch_live_specs(row)
    assert specs[0]["name"] == "jira.list_issues"
    assert bridge._resolved is not None
    assert bridge._resolved.instance_id == "instance-1"
    assert bridge._resolved.transport == "mcp-http"
    assert bridge.closed is True
    changed = [{**specs[0], "annotations": {"readOnlyHint": False}}]
    assert mcp_instances._canonical_schema_hash(specs) != mcp_instances._canonical_schema_hash(changed)
    changed_schema = [{
        **specs[0],
        "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}}},
    }]
    assert mcp_instances._canonical_schema_hash(specs) != mcp_instances._canonical_schema_hash(changed_schema)
