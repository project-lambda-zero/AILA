from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock

import pytest

from aila.platform.agents.prompt_sections import render_available_tools_section
from aila.platform.mcp import icuhub_gateway as gateway_module
from aila.platform.mcp.client import compact_tool_spec
from aila.platform.mcp.icuhub_gateway import IcuHubMcpGateway
from aila.platform.mcp.tool_hash import compute_tool_specs_hash
from aila.platform.services.icuhub import IcuHubExecutionPrincipal


@pytest.mark.asyncio
async def test_request_scoped_icuhub_catalog_renders_schema_and_annotations(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    specs = [
        compact_tool_spec({
            "name": "generic_git.read_branch",
            "description": "Read one branch",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "repository": {"type": "string", "description": "Repository"},
                },
                "required": ["repository"],
            },
            "annotations": {"readOnlyHint": True, "destructiveHint": False},
            "_meta": {"correlation": "urn:icuhub:test"},
        }),
        compact_tool_spec({
            "name": "generic_git.create_branch",
            "description": "Create one branch",
            "inputSchema": {"type": "object", "properties": {}},
            "annotations": {"readOnlyHint": False, "destructiveHint": False},
        }),
    ]
    principal = IcuHubExecutionPrincipal(
        user_id="user-1",
        team_id="team-1",
        grant_id="grant-1",
        icuhub_subject="subject-1",
    )

    async def catalog_for(
        _principal: IcuHubExecutionPrincipal, **_kwargs: Any,
    ) -> tuple[list[dict[str, Any]], tuple[str, ...]]:
        assert _principal == principal
        return specs, ("request-scoped",)

    monkeypatch.setattr(
        gateway_module,
        "current_icuhub_call_principal",
        AsyncMock(return_value=principal),
    )
    monkeypatch.setattr(
        IcuHubMcpGateway,
        "_catalog_for",
        staticmethod(catalog_for),
    )

    visible = await IcuHubMcpGateway().list_tool_specs()
    assert visible[0]["_meta"] == {"correlation": "urn:icuhub:test"}
    rendered = render_available_tools_section(
        "source_repo",
        {"icuhub": visible},
        applicable_servers={"icuhub"},
        applicable_servers_for_kind=lambda _: {"icuhub"},
    )
    assert (
        "`icuhub.generic_git.read_branch(repository: string [required])` [read-only]"
        in rendered
    )
    assert "`icuhub.generic_git.create_branch()` [governed-action]" in rendered


def test_annotation_and_schema_drift_change_tool_hash() -> None:
    base = {
        "name": "generic_git.read_branch",
        "description": "Read one branch",
        "params": [],
        "required": [],
        "inputSchema": {"type": "object"},
        "annotations": {"readOnlyHint": True},
    }
    write = {**base, "annotations": {"readOnlyHint": False}}
    schema = {
        **base,
        "inputSchema": {
            "type": "object",
            "properties": {"repository": {"type": "string"}},
        },
    }
    assert compute_tool_specs_hash([base]) != compute_tool_specs_hash([write])
    assert compute_tool_specs_hash([base]) != compute_tool_specs_hash([schema])
