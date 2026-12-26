"""Coverage audit for the catalog built from the real application and runtime.

The inventories in this test come independently from ``app.routes``, registered
module capability profiles, and ``ToolRegistry.keys``.  The catalog must account
for every one of those current operations, not merely agree with its own report.
"""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute
from starlette.routing import Mount, Route, WebSocketRoute

from aila.api.app import create_app
from aila.config import _build_settings
from aila.platform.operations import (
    HttpOperationBinding,
    ModuleActionOperationBinding,
    OperationBinding,
    OperationContext,
    OperationDescriptor,
    OperationService,
    ToolOperationBinding,
)
from aila.platform.operations.policy import http_schema_contains_sensitive_data
from aila.platform.runtime import AILAPlatform

# Current module HTTP baseline: 248 method+path operations across these modules.
_EXPECTED_MODULE_HTTP_COUNTS = {
    "vulnerability": 12,
    "vr": 117,
    "malware": 77,
    "forensics": 41,
    "hello_world": 1,
}

# These include the forensics tools that were previously absent from capability
# profiles.  They must nevertheless remain generic catalog operations because
# they are present in the real ToolRegistry.
_EXPECTED_FORENSICS_TOOLS = frozenset(
    {
        "forensics.evidence_intake",
        "forensics.artifact_query",
        "forensics.dissect_runner",
        "forensics.volatility_runner",
        "forensics.tshark_runner",
        "forensics.strings_runner",
        "forensics.script_executor",
        "forensics.ghidra_runner",
        "forensics.zeek_runner",
        "forensics.yara_runner",
        "forensics.registry_viewer",
        "forensics.carving_runner",
        "forensics.dd_runner",
    }
)

# Read, durable-task, investigation, streaming-download, and reference-module
# representatives.  A missing route or an unexpected exclusion fails the audit.
_REPRESENTATIVE_HTTP_OPERATIONS = (
    ("GET", "/vulnerability/findings", None),
    ("POST", "/vulnerability/reports/{run_id}/pdf", "task"),
    ("POST", "/vr/targets/{target_id}/analyze", "task"),
    ("GET", "/vr/investigations/{investigation_id}", None),
    ("POST", "/malware/targets", None),
    ("POST", "/malware/investigations", None),
    ("GET", "/malware/investigations/{investigation_id}", None),
    ("POST", "/forensics/projects/{project_id}/full-analysis", None),
    (
        "GET",
        "/forensics/projects/{project_id}/writeups/{writeup_id}.md",
        "stream",
    ),
    ("GET", "/hello_world/status", None),
    ("POST", "/pentest/live/campaigns", "task"),
    ("POST", "/pentest/live/traffic/credentials", "json"),
)


@dataclass(frozen=True, slots=True)
class _ExpectedOperation:
    source: str
    origin: str
    module_id: str
    operation_id: str | None
    binding: OperationBinding | None


def _module_for_path(path: str, prefixes: list[tuple[str, str]]) -> str:
    for prefix, module_id in prefixes:
        if path == prefix or path.startswith(prefix + "/"):
            return module_id
    return "platform"


def _http_operation_id(
    route: APIRoute,
    method: str,
    openapi: dict,
) -> str:
    path_document = openapi.get("paths", {}).get(route.path_format, {})
    document = path_document.get(method.lower(), {})
    document_operation_id = (
        document.get("operationId") if isinstance(document, dict) else None
    )
    operation_id = str(document_operation_id or route.unique_id)
    if len(route.methods or ()) > 1:
        operation_id = f"{operation_id}_{method.lower()}"
    return f"http:{operation_id}"


def _route_inventory(
    platform: AILAPlatform, app: FastAPI
) -> list[_ExpectedOperation]:
    """Enumerate the actual mounted route table without using the catalog."""

    prefixes = sorted(
        {
            (spec.prefix.rstrip("/") or "/", module.module_id)
            for module in platform.runtime.module_registry.modules
            for spec in module.route_specs()
        },
        key=lambda item: len(item[0]),
        reverse=True,
    )
    openapi = app.openapi()
    inventory: list[_ExpectedOperation] = []
    for route in app.routes:
        if isinstance(route, APIRoute):
            module_id = _module_for_path(route.path, prefixes)
            for method in sorted(route.methods or ()):
                inventory.append(
                    _ExpectedOperation(
                        source=f"{method} {route.path}",
                        origin="http",
                        module_id=module_id,
                        operation_id=_http_operation_id(route, method, openapi),
                        binding=HttpOperationBinding(method=method, path=route.path_format),
                    )
                )
            continue
        if isinstance(route, WebSocketRoute):
            path = route.path
            source = f"WEBSOCKET {path}"
        elif isinstance(route, Route):
            path = route.path
            methods = ",".join(sorted(route.methods or ())) or "ROUTE"
            source = f"{methods} {path}"
        elif isinstance(route, Mount):
            path = route.path
            source = f"MOUNT {path}"
        else:
            # An unknown Starlette route type has no legitimate silent default.
            inventory.append(
                _ExpectedOperation(
                    source=f"ROUTE {route!r}",
                    origin="route",
                    module_id="platform",
                    operation_id=None,
                    binding=None,
                )
            )
            continue
        inventory.append(
            _ExpectedOperation(
                source=source,
                origin="route",
                module_id=_module_for_path(path, prefixes),
                operation_id=None,
                binding=None,
            )
        )
    return inventory


def _module_action_inventory(
    platform: AILAPlatform,
) -> list[_ExpectedOperation]:
    """Enumerate runtime profiles directly from the initialized registry."""

    return [
        _ExpectedOperation(
            source=f"module_action {profile.action_id}",
            origin="module_action",
            module_id=profile.module_id,
            operation_id=f"module:{profile.action_id}",
            binding=ModuleActionOperationBinding(action_id=profile.action_id),
        )
        for profile in platform.runtime.module_registry.capability_profiles()
    ]


def _tool_inventory(platform: AILAPlatform) -> list[_ExpectedOperation]:
    """Enumerate every direct registry key, including profile-omitted tools."""

    return [
        _ExpectedOperation(
            source=f"tool {key}",
            origin="tool",
            module_id=key.split(".", maxsplit=1)[0] if "." in key else "platform",
            operation_id=f"tool:{key}",
            binding=ToolOperationBinding(tool_key=key),
        )
        for key in platform.runtime.tool_registry.keys
    ]


def _assert_complete_static_coverage(
    service: OperationService,
    expected_operations: list[_ExpectedOperation],
) -> set[str]:
    """Compare the full static map against the independent inventories."""

    expected_by_source = {item.source: item for item in expected_operations}
    assert len(expected_by_source) == len(expected_operations), (
        "Independent inventory contains duplicate source identifiers"
    )

    exclusions = {}
    for exclusion in service.coverage_report.exclusions:
        assert exclusion.reason.strip(), f"Empty exclusion reason: {exclusion.source}"
        assert exclusion.source not in exclusions, (
            f"Operation has multiple exclusion records: {exclusion.source}"
        )
        exclusions[exclusion.source] = exclusion

    assert set(exclusions) <= set(expected_by_source), (
        "Catalog excludes operations absent from the real app/runtime: "
        f"{sorted(set(exclusions) - set(expected_by_source))}"
    )
    for source, exclusion in exclusions.items():
        expected = expected_by_source[source]
        assert exclusion.origin == expected.origin, source
        assert exclusion.module_id == expected.module_id, source

    # Search is intentionally capped at 100 items, so full coverage must compare
    # the service's complete static map. Public search/describe is checked below.
    actual_static = service._static
    expected_discoverable_ids: list[str] = []
    for expected in expected_operations:
        exclusion = exclusions.get(expected.source)
        if exclusion is not None:
            if expected.operation_id is not None:
                assert expected.operation_id not in actual_static, (
                    f"Excluded operation is also discoverable: {expected.source}"
                )
            continue

        assert expected.operation_id is not None, (
            f"Mounted non-operation route lacks an exclusion: {expected.source}"
        )
        descriptor = actual_static.get(expected.operation_id)
        assert descriptor is not None, (
            f"Real operation is neither discoverable nor excluded: {expected.source}"
        )
        assert descriptor.origin == expected.origin, expected.source
        assert descriptor.module_id == expected.module_id, expected.source
        assert descriptor.binding == expected.binding, expected.source
        expected_discoverable_ids.append(expected.operation_id)

    assert len(expected_discoverable_ids) == len(set(expected_discoverable_ids)), (
        "Independent app/runtime inventory produces duplicate operation IDs"
    )
    assert set(actual_static) == set(expected_discoverable_ids), (
        "Static catalog contains IDs not present in the real app/runtime, or vice versa"
    )
    return set(exclusions)


def _find_http_operation(
    inventory: list[_ExpectedOperation],
    method: str,
    path: str,
) -> _ExpectedOperation:
    binding = HttpOperationBinding(method=method, path=path)
    matches = [item for item in inventory if item.binding == binding]
    assert len(matches) == 1, f"Expected one real mounted route: {method} {path}"
    return matches[0]


async def _assert_searchable_and_describable(
    service: OperationService,
    context: OperationContext,
    expected: _ExpectedOperation,
) -> OperationDescriptor:
    assert expected.operation_id is not None
    matches = await service.search(
        expected.operation_id,
        context=context,
        module_id=expected.module_id,
        origin=expected.origin,
        limit=100,
    )
    searched = next(
        (item for item in matches if item.operation_id == expected.operation_id),
        None,
    )
    assert searched is not None, f"Operation is not searchable: {expected.source}"

    described = await service.describe(expected.operation_id, context=context)
    assert described.binding == expected.binding
    assert described.summary.strip()
    assert described.fingerprint
    assert searched.fingerprint == described.fingerprint
    return described


def test_http_schema_rejects_direct_credential_value_without_write_only() -> None:
    def credential_schema(write_only: bool) -> dict[str, object]:
        return {
            "type": "object",
            "properties": {
                "credential_imports": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "target": {
                                "type": "object",
                                "properties": {
                                    "kind": {
                                        "type": "string",
                                        "enum": ["ip", "cidr", "domain", "url"],
                                    },
                                    "value": {"type": "string"},
                                    "include_subdomains": {"type": "boolean"},
                                },
                                "additionalProperties": False,
                            },
                            "value": {
                                "type": "string",
                                "writeOnly": write_only,
                            },
                        },
                        "additionalProperties": False,
                    },
                }
            },
            "additionalProperties": False,
        }

    assert http_schema_contains_sensitive_data(credential_schema(False)) is True
    assert http_schema_contains_sensitive_data(credential_schema(True)) is False


def test_http_schema_sensitive_marker_is_truthy_and_unconditional() -> None:
    opaque_config = {
        "type": "object",
        "properties": {
            "config": {
                "type": "object",
                "additionalProperties": {"type": "string"},
                "x-aila-sensitive": True,
            }
        },
    }
    assert http_schema_contains_sensitive_data(opaque_config) is True
    opaque_config["properties"]["config"]["x-aila-sensitive"] = False
    assert http_schema_contains_sensitive_data(opaque_config) is False
    assert http_schema_contains_sensitive_data({
        "type": "string",
        "writeOnly": True,
        "x-aila-sensitive": "opaque",
    }) is True


@pytest.mark.asyncio
async def test_real_application_catalog_has_complete_current_coverage(
    test_db: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Every real route, runtime action, and direct tool is accounted for."""

    del test_db  # Fixture activation supplies the isolated real test database.
    monkeypatch.setenv("AILA_PLATFORM_LLM_REQUIRE_CONFIGURED_PRICING", "false")
    _build_settings.cache_clear()
    app = create_app()
    platform = AILAPlatform()

    try:
        await platform._ensure_initialized()
        app.state.platform = platform
        # Build the independent current-state inventories before constructing the
        # service, and deliberately install no live MCP operation provider.
        route_inventory = _route_inventory(platform, app)
        module_action_inventory = _module_action_inventory(platform)
        tool_inventory = _tool_inventory(platform)
        service = OperationService(platform, app)
        assert service.mcp_provider is None

        report = service.coverage_report
        assert report.unclassified == ()
        assert report.duplicates == ()
        assert report.complete
        assert report.route_total == len(route_inventory)
        assert report.module_action_total == len(module_action_inventory)
        assert report.tool_total == len(tool_inventory)

        actual_module_http_counts = Counter(
            item.module_id for item in route_inventory if item.origin == "http"
        )
        assert {
            module_id: actual_module_http_counts[module_id]
            for module_id in _EXPECTED_MODULE_HTTP_COUNTS
        } == _EXPECTED_MODULE_HTTP_COUNTS

        excluded_sources = _assert_complete_static_coverage(
            service,
            [*route_inventory, *module_action_inventory, *tool_inventory],
        )
        exclusions = {item.source: item for item in report.exclusions}
        for source in (
            "POST /pentest/live/notifications/channels",
            "PATCH /pentest/live/notifications/channels/{channel_id}",
        ):
            assert source in excluded_sources
            assert exclusions[source].reason == "credential_or_secret_input_schema"
        context = OperationContext(
            user_id="real-catalog-audit",
            team_id=None,
            role="admin",
            auth_type="user",
            asgi_app=app,
        )

        for method, path, expected_delivery in _REPRESENTATIVE_HTTP_OPERATIONS:
            expected = _find_http_operation(route_inventory, method, path)
            assert expected.source not in excluded_sources, (
                f"Critical route unexpectedly excluded: {expected.source}"
            )
            descriptor = await _assert_searchable_and_describable(
                service, context, expected
            )
            if expected_delivery is not None:
                assert descriptor.delivery == expected_delivery, expected.source
            if path == "/pentest/live/campaigns":
                assert descriptor.idempotency_supported
                assert descriptor.idempotency_required

        tools_by_key = {
            item.binding.tool_key: item
            for item in tool_inventory
            if isinstance(item.binding, ToolOperationBinding)
        }
        assert _EXPECTED_FORENSICS_TOOLS <= set(tools_by_key)
        for tool_key in sorted(_EXPECTED_FORENSICS_TOOLS):
            expected = tools_by_key[tool_key]
            assert expected.source not in excluded_sources, (
                f"Forensics tool unexpectedly excluded: {tool_key}"
            )
            await _assert_searchable_and_describable(service, context, expected)
    finally:
        try:
            if platform._runtime is not None:
                await platform.runtime.runtime_model.aclose()
        finally:
            monkeypatch.undo()
            _build_settings.cache_clear()
