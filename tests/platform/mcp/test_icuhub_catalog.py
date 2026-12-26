from __future__ import annotations

from types import SimpleNamespace
from typing import Any, ClassVar

import pytest

from aila.api.routers import mcp_instances
from aila.platform.mcp import registry as registry_module
from aila.platform.mcp.registry import McpRegistryServiceBase


class Bridge:
    def __init__(self) -> None:
        self._resolved = None
        self.closed = False

    async def list_tool_specs(self) -> list[dict[str, Any]]:
        return [{"name": "jira.list_issues", "annotations": {"readOnlyHint": True}}]

    async def aclose(self) -> None:
        self.closed = True


@pytest.mark.asyncio
async def test_catalog_live_probe_binds_native_row_and_hash_includes_annotations(monkeypatch: pytest.MonkeyPatch) -> None:
    bridge = Bridge()
    monkeypatch.setattr(mcp_instances, "make_bridge", lambda *args, **kwargs: bridge)
    row = SimpleNamespace(
        id="instance-1", name="icuhub", endpoint="http://127.0.0.1:8080",
        module_scope="vr", transport="mcp-http",
    )
    specs = await mcp_instances._fetch_live_specs(row)
    assert specs[0]["name"] == "jira.list_issues"
    assert bridge._resolved is not None
    assert bridge._resolved.instance_id == "instance-1"
    assert bridge._resolved.transport == "mcp-http"
    assert bridge.closed is True
    changed = [{**specs[0], "annotations": {"readOnlyHint": False}}]
    assert mcp_instances._canonical_schema_hash(specs) != mcp_instances._canonical_schema_hash(changed)


class Service(McpRegistryServiceBase):
    _module_id: ClassVar[str] = "vr"
    _servers: ClassVar[tuple[dict[str, str], ...]] = ()

    async def _resolved_url(self, spec: dict[str, str]) -> tuple[str, str]:
        return spec["default_url"], "default"


@pytest.mark.asyncio
async def test_registry_native_probe_uses_live_bridge_tools(monkeypatch: pytest.MonkeyPatch) -> None:
    bridge = Bridge()
    monkeypatch.setattr(registry_module, "make_bridge", lambda *args, **kwargs: bridge)
    result = await Service()._probe({
        "id": "icuhub", "name": "icuhub", "description": "ICUHUB",
        "default_url": "http://127.0.0.1:8080", "env_var": "ICUHUB_URL",
        "config_key": "icuhub_base_url", "transport": "mcp-http",
    })
    assert result["status"] == "reachable"
    assert result["tools"] == ["jira.list_issues"]
    assert result["tool_count"] == 1
