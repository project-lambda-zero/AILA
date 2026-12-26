from __future__ import annotations

from typing import Any

import pytest

from aila.platform.agents.prompt_sections import render_available_tools_section
from aila.platform.mcp import icuhub_tools
from aila.platform.mcp.tool_authority import authorized_tools_snapshot, is_tool_authorized
from aila.platform.mcp.tool_hash import compute_tool_specs_hash


class Bridge:
    def __init__(self, specs: list[dict[str, Any]]) -> None:
        self.specs = specs

    async def list_tool_specs(self) -> list[dict[str, Any]]:
        return self.specs


class Registry:
    allow_writes = False

    async def get(self, namespace: str, key: str) -> bool:
        assert (namespace, key) == ("platform", "icuhub_mcp_allow_writes")
        return self.allow_writes


def specs() -> list[dict[str, Any]]:
    return [
        {"name": "jira.list_issues", "description": "List", "annotations": {"readOnlyHint": True}},
        {"name": "jira.create_issue", "description": "Create", "annotations": {"readOnlyHint": False}},
        {"name": "unknown.operation", "description": "Unknown", "annotations": {}},
    ]


@pytest.mark.asyncio
async def test_dynamic_authority_defaults_to_reads_then_replaces_on_write_opt_in(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(icuhub_tools, "make_bridge", lambda *args, **kwargs: Bridge(specs()))
    monkeypatch.setattr(icuhub_tools, "ConfigRegistry", Registry)
    Registry.allow_writes = False
    visible = await icuhub_tools.fetch_icuhub_agent_tools("vr")
    assert [spec["name"] for spec in visible] == ["jira.list_issues"]
    assert authorized_tools_snapshot("vr", "icuhub") == frozenset({"jira.list_issues"})
    assert is_tool_authorized("vr", "icuhub", "jira.create_issue") is False

    Registry.allow_writes = True
    visible = await icuhub_tools.fetch_icuhub_agent_tools("vr")
    assert len(visible) == 3
    assert is_tool_authorized("vr", "icuhub", "jira.create_issue") is True

    Registry.allow_writes = False
    await icuhub_tools.fetch_icuhub_agent_tools("vr")
    assert is_tool_authorized("vr", "icuhub", "jira.create_issue") is False


def test_live_only_dotted_icuhub_tools_render_with_annotations() -> None:
    rendered = render_available_tools_section(
        "source_repo",
        {"icuhub": [
            {"name": "jira.list_issues", "params": [{"name": "project", "type": "string", "required": True}], "annotations": {"readOnlyHint": True}},
            {"name": "jira.create_issue", "params": [], "annotations": {"readOnlyHint": False}},
        ]},
        applicable_servers=set(),
        applicable_servers_for_kind=lambda _: set(),
    )
    assert "`icuhub.jira.list_issues(project: string [required])` [read-only]" in rendered
    assert "`icuhub.jira.create_issue()` [governed-action]" in rendered


def test_annotation_and_schema_drift_change_tool_hash() -> None:
    base = {"name": "jira.list_issues", "description": "List", "params": [], "required": [], "input_schema": {"type": "object"}, "annotations": {"readOnlyHint": True}}
    write = {**base, "annotations": {"readOnlyHint": False}}
    schema = {**base, "input_schema": {"type": "object", "properties": {"limit": {"type": "integer"}}}}
    assert compute_tool_specs_hash([base]) != compute_tool_specs_hash([write])
    assert compute_tool_specs_hash([base]) != compute_tool_specs_hash([schema])
