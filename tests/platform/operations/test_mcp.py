"""Contract tests for live MCP catalog operations and personal ICUHUB access."""
from __future__ import annotations

import copy
import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI

from aila.platform.mcp import icuhub_gateway as gateway_module
from aila.platform.mcp.icuhub_gateway import IcuHubMcpGateway
from aila.platform.mcp.mcp_session import McpRequestContext
from aila.platform.mcp.tool_hash import reset_tool_hash_registry
from aila.platform.operations import mcp as mcp_module
from aila.platform.operations.errors import (
    OperationCatalogDriftError,
    OperationCatalogUnavailableError,
)
from aila.platform.operations.mcp import McpOperationProvider
from aila.platform.operations.models import McpOperationBinding, OperationContext
from aila.platform.operations.service import OperationService
from aila.platform.services.icuhub import (
    IcuHubDeploymentIdentity,
    IcuHubExecutionPrincipal,
    IcuHubGrantInactiveError,
    IcuHubGrantNotFoundError,
    IcuHubGrantRequiredError,
    IcuHubIssuedToken,
    IcuHubUnavailableError,
)


def _principal(suffix: str = "operations") -> IcuHubExecutionPrincipal:
    return IcuHubExecutionPrincipal(
        user_id=f"user-{suffix}",
        team_id="team-a",
        grant_id=f"grant-{suffix}",
        icuhub_subject=f"subject-{suffix}",
    )


def _context(principal: IcuHubExecutionPrincipal, **changes: Any) -> OperationContext:
    values = {
        "user_id": principal.user_id,
        "team_id": principal.team_id,
        "role": "operator",
        "auth_type": "user",
        "session_id": "session-1",
        "message_id": "message-1",
    }
    values.update(changes)
    return OperationContext(**values)


def _spec(
    name: str,
    *,
    read_only: bool = True,
    destructive: bool = False,
    output_schema: dict[str, Any] | None = None,
) -> dict[str, Any]:
    spec: dict[str, Any] = {
        "name": name,
        "description": f"Connection-scoped operation {name}",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "title": {"type": "string", "minLength": 1},
            },
            "additionalProperties": False,
        },
        "annotations": {
            "readOnlyHint": read_only,
            "destructiveHint": destructive,
            "idempotentHint": read_only,
            "openWorldHint": True,
        },
        "_meta": {"connection": name.split(".", maxsplit=1)[0]},
    }
    if output_schema is not None:
        spec["outputSchema"] = output_schema
    return spec


class _Catalog:
    def __init__(self, rows: list[Any] | None = None) -> None:
        self.rows = list(rows or [])
        self.calls: list[dict[str, Any]] = []

    async def list_instances(self, **kwargs: Any) -> list[Any]:
        self.calls.append(kwargs)
        return copy.deepcopy(self.rows)


class _Gateway:
    def __init__(
        self,
        specs: list[dict[str, Any]],
        responses: list[dict[str, Any]] | None = None,
    ) -> None:
        self.specs = specs
        self.responses = list(responses or [])
        self.list_calls: list[dict[str, Any]] = []
        self.calls: list[dict[str, Any]] = []
        self.closed = 0
        self.identity = IcuHubDeploymentIdentity(
            base_url="https://icuhub.example.test/",
            client_id=" aila-test ",
        )
        self.identity_calls = 0

    async def deployment_identity(self) -> IcuHubDeploymentIdentity:
        self.identity_calls += 1
        return self.identity

    async def list_tool_specs(self, **kwargs: Any) -> list[dict[str, Any]]:
        self.list_calls.append(kwargs)
        return copy.deepcopy(self.specs)

    async def call(self, tool_name: str, arguments: dict[str, Any], **kwargs: Any) -> dict[str, Any]:
        self.calls.append({"tool_name": tool_name, "arguments": arguments, **kwargs})
        if self.responses:
            return copy.deepcopy(self.responses.pop(0))
        return {"status": "ready", "state": "ready", "result": {}, "is_error": False}

    async def aclose(self) -> None:
        self.closed += 1


def _provider(
    monkeypatch: pytest.MonkeyPatch,
    principal: IcuHubExecutionPrincipal,
    gateway: Any,
) -> tuple[McpOperationProvider, AsyncMock]:
    resolve = AsyncMock(return_value=principal)
    monkeypatch.setattr(mcp_module, "resolve_icuhub_principal", resolve)
    monkeypatch.setattr(mcp_module, "SERVER_SPECS", {})
    return (
        McpOperationProvider(
            gateway_factory=lambda: gateway,
            instance_catalog=_Catalog(),
        ),
        resolve,
    )


def _operation_service(provider: McpOperationProvider) -> OperationService:
    platform = SimpleNamespace(
        runtime=SimpleNamespace(
            module_registry=SimpleNamespace(modules=[], capability_profiles=lambda: []),
            tool_registry=SimpleNamespace(keys=[]),
        ),
    )
    service = OperationService(platform, FastAPI())
    service.mcp_provider = provider
    return service


@pytest.mark.asyncio
async def test_no_personal_link_discovers_no_icuhub_operations(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("no-link")
    gateway = _Gateway([_spec("jira.cases.search")])
    provider, resolve = _provider(monkeypatch, principal, gateway)
    resolve.side_effect = IcuHubGrantRequiredError("not linked")

    assert await provider.list_operations(_context(principal)) == []
    assert gateway.list_calls == []


@pytest.mark.asyncio
async def test_api_key_cannot_discover_or_invoke_personal_or_configured_tools(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("api-key")
    gateway = _Gateway([_spec("jira.cases.search")])
    provider, resolve = _provider(monkeypatch, principal, gateway)
    descriptor = (await provider.list_operations(_context(principal)))[0]
    api_context = _context(principal, auth_type="api_key", role="admin")
    calls_before = list(gateway.calls)
    resolve_before = resolve.await_count

    result = await provider.invoke(descriptor, {}, api_context, "chat:api-key")
    service = _operation_service(provider)
    core_result = await service.invoke(
        descriptor.operation_id,
        {},
        context=api_context,
    )

    assert result.status == "denied"
    assert core_result.status == "denied"
    assert result.error is not None and result.error.kind == "interactive_user_required"
    assert await provider.list_operations(api_context) == []
    assert gateway.calls == calls_before
    assert resolve.await_count == resolve_before


@pytest.mark.asyncio
async def test_read_preserves_connection_name_schema_annotations_and_executes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("read")
    spec = _spec("jira-prod.cases.search")
    spec["_meta"] = {
        "connection": "legacy-untrusted-shape",
        "icuhub": {
            "connection": {
                "kind": "jira",
                "slug": "jira-prod",
                "display_name": "Production Jira",
                "manifest_version": "1.2.3",
                "health_status": "healthy",
            },
            "capability_tags": ["cases", "search"],
            "search_keywords": ["issue investigation"],
            "intent_examples": ["Find the current case"],
            "tenant_id": "must-not-be-indexed",
        },
    }
    gateway = _Gateway(
        [spec],
        [{"status": "ready", "state": "ready", "result": {"items": ["CASE-1"]}}],
    )
    provider, _ = _provider(monkeypatch, principal, gateway)

    descriptor = (await provider.list_operations(_context(principal)))[0]
    result = await provider.invoke(
        descriptor,
        {"query": "CASE-1"},
        _context(principal),
        "chat:read",
    )

    assert descriptor.operation_id == "mcp:icuhub:jira-prod.cases.search"
    assert isinstance(descriptor.binding, McpOperationBinding)
    assert descriptor.binding.tool_name == "jira-prod.cases.search"
    assert descriptor.input_schema == spec["inputSchema"]
    assert descriptor.provider_state["spec"]["annotations"] == spec["annotations"]
    expected_identity = {
        "base_url": "https://icuhub.example.test",
        "client_id": "aila-test",
    }
    assert descriptor.provider_state["server_binding"] == expected_identity
    assert gateway.list_calls[0]["expected_identity"].model_dump(mode="json") == expected_identity
    assert len(descriptor.fingerprint) == 64
    assert int(descriptor.fingerprint, 16) >= 0
    assert descriptor.risk == "read" and descriptor.approval == "never"
    assert descriptor.connection is not None
    assert descriptor.connection.kind == "jira"
    assert descriptor.connection.display_name == "Production Jira"
    assert descriptor.capability_tags == ["cases", "search"]
    assert descriptor.examples == ["Find the current case"]
    assert descriptor.provider_state["search_keywords"] == ["issue investigation"]
    assert "tenant_id" not in descriptor.model_dump_json()
    assert descriptor.grant_required is True
    assert "provider_state" not in descriptor.model_dump()
    assert result.status == "ready"
    assert result.data["result"] == {"items": ["CASE-1"]}
    assert gateway.calls[0]["refresh_catalog"] is True
    assert gateway.calls[0]["expected_spec"]["name"] == spec["name"]
    assert gateway.calls[0]["expected_identity"].model_dump(mode="json") == expected_identity
    assert gateway.closed == 2


@pytest.mark.asyncio
async def test_create_case_requires_confirmation_policy_and_runs_once_with_namespace(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("create")
    spec = _spec("jira-prod.cases.create", read_only=False)
    gateway = _Gateway(
        [spec],
        [{
            "status": "completed",
            "state": "completed",
            "action_id": "action-1",
            "result": {"case_id": "CASE-9"},
        }],
    )
    provider, _ = _provider(monkeypatch, principal, gateway)
    service = _operation_service(provider)
    context = _context(principal, idempotency_key="request-action-1")
    operation_id = "mcp:icuhub:jira-prod.cases.create"

    pending = await service.invoke(
        operation_id,
        {"title": "Investigate alert"},
        context=context,
    )

    assert pending.status == "awaiting_confirmation"
    assert pending.proposal is not None
    descriptor = pending.proposal.descriptor
    assert descriptor.risk == "external"
    assert descriptor.approval == "consequential"
    assert descriptor.required_role == "operator"
    assert descriptor.idempotency_required is True
    assert gateway.calls == []

    unbound = await provider.invoke(
        descriptor,
        {"title": "Investigate alert"},
        context,
        "chat:missing-approved-grant",
    )
    assert unbound.status == "conflict"
    assert unbound.error is not None and unbound.error.kind == "approved_grant_required"
    assert gateway.calls == []

    result = await service.invoke(
        operation_id,
        {"title": "Investigate alert"},
        context=replace(context, icuhub_grant_id=principal.grant_id),
        confirmed=True,
        expected_fingerprint=pending.proposal.fingerprint,
    )

    assert result.status == "completed"
    assert result.data["result"] == {"case_id": "CASE-9"}
    assert len(gateway.calls) == 1
    assert len(gateway.calls[0]["idempotency_namespace"]) == 64


@pytest.mark.asyncio
async def test_destructive_ticket_delete_always_requires_confirmation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("destructive")
    spec = _spec(
        "jira-prod.tickets.delete",
        read_only=False,
        destructive=True,
    )
    gateway = _Gateway(
        [spec],
        [{"status": "completed", "state": "completed", "result": {"deleted": True}}],
    )
    provider, _ = _provider(monkeypatch, principal, gateway)
    service = _operation_service(provider)
    context = _context(principal, idempotency_key="request-delete-1")
    operation_id = "mcp:icuhub:jira-prod.tickets.delete"

    pending = await service.invoke(
        operation_id,
        {"title": "TICKET-1"},
        context=context,
    )

    assert pending.status == "awaiting_confirmation"
    assert pending.proposal is not None
    assert pending.proposal.descriptor.risk == "destructive"
    assert pending.proposal.descriptor.approval == "always"
    assert gateway.calls == []

    result = await service.invoke(
        operation_id,
        {"title": "TICKET-1"},
        context=replace(context, icuhub_grant_id=principal.grant_id),
        confirmed=True,
        expected_fingerprint=pending.proposal.fingerprint,
    )
    assert result.status == "completed"
    assert len(gateway.calls) == 1


@pytest.mark.asyncio
async def test_revoked_or_replaced_grant_is_denied_before_transport(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("revoked")
    gateway = _Gateway([_spec("jira-prod.cases.search")])
    provider, resolve = _provider(monkeypatch, principal, gateway)
    descriptor = (await provider.list_operations(_context(principal)))[0]
    resolve.side_effect = IcuHubGrantNotFoundError("superseded")

    result = await provider.invoke(descriptor, {}, _context(principal), "chat:revoked")

    assert result.status == "denied"
    assert result.error is not None and result.error.kind == "grant_revoked"
    assert gateway.calls == []
    assert resolve.call_args is not None
    assert resolve.call_args.kwargs == {
        "team_id": principal.team_id,
        "grant_id": principal.grant_id,
    }


@pytest.mark.asyncio
async def test_context_grant_must_match_descriptor_before_reauthorization(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("grant-mismatch")
    gateway = _Gateway([_spec("jira-prod.cases.search")])
    provider, resolve = _provider(monkeypatch, principal, gateway)
    descriptor = (await provider.list_operations(_context(principal)))[0]
    resolve.reset_mock()

    result = await provider.invoke(
        descriptor,
        {},
        _context(principal, icuhub_grant_id="grant-someone-else"),
        "chat:grant-mismatch",
    )

    assert result.status == "conflict"
    assert result.error is not None and result.error.kind == "grant_binding_mismatch"
    resolve.assert_not_awaited()
    assert gateway.calls == []


@pytest.mark.asyncio
async def test_relink_between_proposal_and_confirmation_never_substitutes_new_grant(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    old_principal = _principal("relink-old")
    new_principal = IcuHubExecutionPrincipal(
        user_id=old_principal.user_id,
        team_id=old_principal.team_id,
        grant_id="grant-relink-new",
        icuhub_subject="subject-relink-new",
    )
    gateway = _Gateway(
        [_spec("jira-prod.cases.create", read_only=False)],
        [{"status": "completed", "state": "completed", "result": {"case_id": "CASE-X"}}],
    )
    provider, resolve = _provider(monkeypatch, old_principal, gateway)
    service = _operation_service(provider)
    initial_context = _context(old_principal, idempotency_key="request-relink")
    operation_id = "mcp:icuhub:jira-prod.cases.create"

    pending = await service.invoke(
        operation_id,
        {"title": "bound to the original grant"},
        context=initial_context,
    )
    assert pending.proposal is not None
    assert pending.proposal.descriptor.provider_state["grant_id"] == old_principal.grant_id

    confirmation_grants: list[str | None] = []

    async def relinked(
        user_id: str,
        *,
        team_id: str | None = None,
        grant_id: str | None = None,
    ) -> IcuHubExecutionPrincipal:
        assert user_id == old_principal.user_id
        assert team_id == old_principal.team_id
        confirmation_grants.append(grant_id)
        if grant_id is None:
            return new_principal
        if grant_id == old_principal.grant_id:
            raise IcuHubGrantNotFoundError("the original grant was replaced")
        if grant_id == new_principal.grant_id:
            return new_principal
        raise IcuHubGrantNotFoundError("unknown grant")

    resolve.side_effect = relinked
    result = await service.invoke(
        operation_id,
        {"title": "bound to the original grant"},
        context=replace(initial_context, icuhub_grant_id=old_principal.grant_id),
        confirmed=True,
        expected_fingerprint=pending.proposal.fingerprint,
    )

    assert result.status in {"denied", "conflict"}
    assert result.error is not None
    assert result.error.kind in {"grant_revoked", "grant_inactive", "grant_binding_mismatch"}
    assert confirmation_grants
    assert set(confirmation_grants) == {old_principal.grant_id}
    assert gateway.calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("field", "changed_value"),
    [
        ("base_url", "https://two.example.test/"),
        ("client_id", "other-client"),
    ],
)
async def test_personal_deployment_change_conflicts_without_tool_call(
    monkeypatch: pytest.MonkeyPatch,
    field: str,
    changed_value: str,
) -> None:
    principal = _principal(f"deployment-{field}")
    spec = _spec("jira-prod.cases.create", read_only=False)
    gateway = _Gateway([spec])
    provider, _ = _provider(monkeypatch, principal, gateway)
    service = _operation_service(provider)
    context = _context(principal, idempotency_key=f"request-deployment-{field}")
    operation_id = "mcp:icuhub:jira-prod.cases.create"

    pending = await service.invoke(
        operation_id,
        {"title": "bound deployment"},
        context=context,
    )
    assert pending.proposal is not None
    reviewed = pending.proposal.descriptor
    assert reviewed.provider_state["server_binding"] == {
        "base_url": "https://icuhub.example.test",
        "client_id": "aila-test",
    }
    values = gateway.identity.model_dump(mode="json")
    values[field] = changed_value
    gateway.identity = IcuHubDeploymentIdentity(**values)

    confirmed = await service.invoke(
        operation_id,
        {"title": "bound deployment"},
        context=replace(context, icuhub_grant_id=principal.grant_id),
        confirmed=True,
        expected_fingerprint=pending.proposal.fingerprint,
    )
    direct = await provider.invoke(
        reviewed,
        {"title": "bound deployment"},
        replace(context, icuhub_grant_id=principal.grant_id),
        "chat:deployment-drift",
    )

    assert confirmed.status == "conflict"
    assert confirmed.error is not None
    assert confirmed.error.kind == "fingerprint_mismatch"
    assert direct.status == "conflict"
    assert direct.error is not None and direct.error.kind == "deployment_drift"
    assert gateway.calls == []


@pytest.mark.asyncio
async def test_schema_drift_requires_a_new_proposal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("drift")
    spec = _spec("jira-prod.cases.create", read_only=False)
    gateway = _Gateway(
        [spec],
        [{
            "status": "error",
            "state": "error",
            "error": "schema changed",
            "error_kind": "schema_drift",
            "is_error": True,
        }],
    )
    provider, _ = _provider(monkeypatch, principal, gateway)
    descriptor = (await provider.list_operations(_context(principal)))[0]

    result = await provider.invoke(
        descriptor,
        {"title": "new case"},
        _context(principal, icuhub_grant_id=principal.grant_id),
        "chat:drift",
    )

    assert result.status == "conflict"
    assert result.error is not None and result.error.kind == "schema_drift"
    assert gateway.calls[0]["refresh_catalog"] is True
    assert gateway.calls[0]["expected_spec"] == descriptor.provider_state["spec"]


@pytest.mark.asyncio
async def test_confirmation_fingerprint_detects_annotation_only_drift(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("annotation-drift")
    spec = _spec("jira-prod.cases.create", read_only=False)
    gateway = _Gateway([spec])
    provider, _ = _provider(monkeypatch, principal, gateway)
    service = _operation_service(provider)
    context = _context(principal, idempotency_key="request-annotation-drift")
    operation_id = "mcp:icuhub:jira-prod.cases.create"

    pending = await service.invoke(
        operation_id,
        {"title": "unchanged public schema"},
        context=context,
    )
    assert pending.proposal is not None
    gateway.specs[0]["annotations"]["idempotentHint"] = True

    result = await service.invoke(
        operation_id,
        {"title": "unchanged public schema"},
        context=replace(context, icuhub_grant_id=principal.grant_id),
        confirmed=True,
        expected_fingerprint=pending.proposal.fingerprint,
    )

    assert result.status == "conflict"
    assert result.error is not None and result.error.kind == "fingerprint_mismatch"
    assert gateway.calls == []


@pytest.mark.asyncio
async def test_gateway_expected_spec_blocks_drift_before_mutation_transport(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("gateway-drift")
    original = _spec("jira-prod.cases.create", read_only=False)
    changed = copy.deepcopy(original)
    changed["inputSchema"]["properties"]["title"]["maxLength"] = 40
    monkeypatch.setattr(
        gateway_module,
        "current_icuhub_call_principal",
        AsyncMock(return_value=principal),
    )
    catalog = AsyncMock(return_value=([changed], ("namespace",)))
    gateway = IcuHubMcpGateway()
    monkeypatch.setattr(gateway, "_catalog_for", catalog)
    client = AsyncMock()
    monkeypatch.setattr(gateway, "_client", AsyncMock(return_value=(client, ("namespace",))))

    result = await gateway.call(
        original["name"],
        {"title": "new case"},
        idempotency_namespace="chat:drift",
        refresh_catalog=True,
        expected_spec=original,
    )

    assert result["error_kind"] == "schema_drift"
    assert catalog.await_args.kwargs["refresh"] is True
    client.call_tool.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["pending", "pending_approval"])
async def test_nonterminal_icuhub_states_remain_nonterminal(
    monkeypatch: pytest.MonkeyPatch,
    state: str,
) -> None:
    principal = _principal(state)
    spec = _spec("jira-prod.cases.create", read_only=False)
    gateway = _Gateway(
        [spec],
        [{"status": state, "state": state, "action_id": "action-7", "result": None}],
    )
    provider, _ = _provider(monkeypatch, principal, gateway)
    descriptor = (await provider.list_operations(_context(principal)))[0]

    result = await provider.invoke(
        descriptor,
        {"title": "pending case"},
        _context(principal, icuhub_grant_id=principal.grant_id),
        f"chat:{state}",
    )

    assert result.status == state
    assert result.error is None
    assert result.data["action_id"] == "action-7"
    assert len(gateway.calls) == 1


@pytest.mark.asyncio
async def test_failed_action_is_failed_but_unknown_outcome_is_never_replayed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("outcomes")
    spec = _spec("jira-prod.cases.create", read_only=False)
    gateway = _Gateway(
        [spec],
        [
            {
                "status": "error",
                "state": "error",
                "error": "ICUHUB action failed",
                "error_kind": "action_failed",
                "is_error": True,
            },
            {
                "status": "error",
                "state": "error",
                "error": "unknown action state",
                "error_kind": "invalid_response",
                "is_error": True,
            },
        ],
    )
    provider, _ = _provider(monkeypatch, principal, gateway)
    descriptor = (await provider.list_operations(_context(principal)))[0]

    approved_context = _context(principal, icuhub_grant_id=principal.grant_id)
    failed = await provider.invoke(
        descriptor, {"title": "one"}, approved_context, "chat:failed",
    )
    unknown = await provider.invoke(
        descriptor, {"title": "two"}, approved_context, "chat:unknown",
    )

    assert failed.status == "failed"
    assert failed.error is not None and failed.error.kind == "action_failed"
    assert unknown.status == "unknown"
    assert unknown.error is not None and unknown.error.retryable is False
    assert unknown.error.details == {"outcome": "unknown", "automatic_replay": False}
    assert len(gateway.calls) == 2


@pytest.mark.asyncio
async def test_secret_arguments_are_rejected_and_results_are_sanitized(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("secrets")
    jwt = "eyJhbGciOiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl"
    spec = _spec("jira-prod.cases.search")
    gateway = _Gateway(
        [spec],
        [{
            "status": "ready",
            "state": "ready",
            "result": {
                "access_token": "vendor-secret",
                "nested": {"Authorization": "Bearer another-secret"},
                "text": jwt,
            },
        }],
    )
    provider, _ = _provider(monkeypatch, principal, gateway)
    descriptor = (await provider.list_operations(_context(principal)))[0]

    rejected = await provider.invoke(
        descriptor,
        {"access_token": "caller-supplied-secret"},
        _context(principal),
        "chat:secret-rejected",
    )
    result = await provider.invoke(descriptor, {}, _context(principal), "chat:secret-read")
    encoded = json.dumps(result.model_dump(mode="json"))

    assert rejected.status == "failed"
    assert rejected.error is not None and rejected.error.kind == "secret_arguments_rejected"
    assert "caller-supplied-secret" not in json.dumps(rejected.model_dump(mode="json"))
    assert result.status == "ready"
    assert "vendor-secret" not in encoded
    assert "another-secret" not in encoded
    assert jwt not in encoded
    assert len(gateway.calls) == 1


@pytest.mark.asyncio
async def test_secret_write_text_never_receives_a_durable_proposal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("secret-proposal")
    gateway = _Gateway([_spec("jira-prod.cases.create", read_only=False)])
    provider, _ = _provider(monkeypatch, principal, gateway)
    service = _operation_service(provider)

    result = await service.invoke(
        "mcp:icuhub:jira-prod.cases.create",
        {"title": "Bearer proposal-secret"},
        context=_context(principal, idempotency_key="request-secret"),
    )

    assert result.status == "failed"
    assert result.proposal is None
    assert result.error is not None and result.error.kind == "secret_arguments_rejected"
    assert "proposal-secret" not in json.dumps(result.model_dump(mode="json"))
    assert gateway.calls == []


@pytest.mark.asyncio
async def test_single_use_tokens_stay_inside_real_gateway_during_provider_flow(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("single-use")
    spec = _spec(
        "jira-prod.cases.create",
        read_only=False,
        output_schema={
            "type": "object",
            "properties": {"case_id": {"type": "string"}},
            "required": ["case_id"],
            "additionalProperties": False,
        },
    )
    issued: list[IcuHubIssuedToken] = []
    authorization_headers: list[str] = []
    list_calls: list[McpRequestContext] = []
    tool_calls: list[dict[str, Any]] = []

    class _Broker:
        async def deployment_identity(self) -> Any:
            return SimpleNamespace(
                base_url="https://icuhub.example.test",
                client_id="aila-test",
            )

        async def issue(
            self,
            call_principal: IcuHubExecutionPrincipal,
            *,
            audience: str,
            scope: str,
            expected_identity: IcuHubDeploymentIdentity | None = None,
        ) -> IcuHubIssuedToken:
            assert call_principal == principal
            assert audience == "icuhub-mcp"
            assert expected_identity == IcuHubDeploymentIdentity(
                base_url="https://icuhub.example.test",
                client_id="aila-test",
            )
            token = IcuHubIssuedToken(
                access_token=f"single-use-token-{len(issued)}",
                expires_at=datetime.now(UTC) + timedelta(minutes=4),
                expires_in=240,
                scope=scope,
                grant_id=call_principal.grant_id,
                subject=call_principal.icuhub_subject,
            )
            issued.append(token)
            return token

    class _Client:
        def __init__(self, **kwargs: Any) -> None:
            self._authorize = kwargs["authorization_provider"]

        async def _authorization(self, context: McpRequestContext) -> None:
            headers = await self._authorize(context)
            authorization_headers.append(headers["Authorization"])

        async def list_tool_specs(self, *, context: McpRequestContext) -> list[dict[str, Any]]:
            await self._authorization(context)
            list_calls.append(context)
            return copy.deepcopy([spec])

        async def call_tool(
            self,
            tool_name: str,
            arguments: dict[str, Any],
            *,
            context: McpRequestContext,
        ) -> dict[str, Any]:
            await self._authorization(context)
            tool_calls.append({
                "tool_name": tool_name,
                "arguments": arguments,
                "context": context,
            })
            return {
                "status": "completed",
                "state": "completed",
                "action_id": "action-single-use",
                "result": {"case_id": "CASE-10"},
                "_mcp_structured": {"case_id": "CASE-10"},
            }

        async def aclose(self) -> None:
            return None

    broker = _Broker()
    monkeypatch.setattr(gateway_module, "IcuHubTokenBroker", lambda: broker)
    monkeypatch.setattr(gateway_module, "McpClient", _Client)
    monkeypatch.setattr(gateway_module, "_ensure_invalidation_listener", AsyncMock())
    monkeypatch.setattr(gateway_module, "verify_or_record_tool_specs", lambda *_a, **_k: None)
    monkeypatch.setattr(
        gateway_module,
        "resolve_icuhub_principal",
        AsyncMock(return_value=principal),
    )
    gateway = IcuHubMcpGateway()
    provider, _ = _provider(monkeypatch, principal, gateway)
    context = _context(principal)

    descriptor = (await provider.list_operations(context))[0]
    assert descriptor.output_schema == spec["outputSchema"]
    result = await provider.invoke(
        descriptor,
        {"title": "single use"},
        replace(context, icuhub_grant_id=principal.grant_id),
        "chat:single-use",
    )

    assert result.status == "completed"
    assert len(list_calls) == 2
    assert len(tool_calls) == 1
    assert tool_calls[0]["context"].replay_safe is False
    assert tool_calls[0]["context"].meta["idempotency_key"]
    assert len(authorization_headers) == 3
    assert len(set(authorization_headers)) == 3
    assert len(issued) == 3
    serialized = json.dumps(result.model_dump(mode="json"))
    assert all(token.access_token not in serialized for token in issued)


def _real_gateway_provider(
    monkeypatch: pytest.MonkeyPatch,
    principal: IcuHubExecutionPrincipal,
    specs: list[dict[str, Any]],
    results: list[dict[str, Any]] | None = None,
    *,
    verify_hashes: bool = False,
) -> tuple[McpOperationProvider, IcuHubMcpGateway, SimpleNamespace, AsyncMock]:
    state = SimpleNamespace(
        identity=IcuHubDeploymentIdentity(
            base_url="https://icuhub.example.test/",
            client_id="aila-test",
        ),
        identity_error=None,
        catalog_error=None,
        specs=copy.deepcopy(specs),
        results=copy.deepcopy(results or []),
        list_calls=[],
        tool_calls=[],
        client_urls=[],
    )

    class _Broker:
        async def deployment_identity(self) -> IcuHubDeploymentIdentity:
            if state.identity_error is not None:
                raise state.identity_error
            return state.identity

    class _Client:
        def __init__(self, **kwargs: Any) -> None:
            state.client_urls.append(kwargs["base_url"])

        async def list_tool_specs(self, *, context: McpRequestContext) -> list[dict[str, Any]]:
            state.list_calls.append(context)
            if state.catalog_error is not None:
                raise state.catalog_error
            return copy.deepcopy(state.specs)

        async def call_tool(
            self,
            tool_name: str,
            arguments: dict[str, Any],
            *,
            context: McpRequestContext,
        ) -> dict[str, Any]:
            state.tool_calls.append({
                "tool_name": tool_name,
                "arguments": arguments,
                "context": context,
            })
            if not state.results:
                raise AssertionError("unexpected ICUHUB tool call")
            return copy.deepcopy(state.results.pop(0))

        async def aclose(self) -> None:
            return None

    broker = _Broker()
    monkeypatch.setattr(gateway_module, "IcuHubTokenBroker", lambda: broker)
    monkeypatch.setattr(gateway_module, "McpClient", _Client)
    monkeypatch.setattr(gateway_module, "_ensure_invalidation_listener", AsyncMock())
    if not verify_hashes:
        monkeypatch.setattr(
            gateway_module,
            "verify_or_record_tool_specs",
            lambda *_args, **_kwargs: None,
        )
    gateway = IcuHubMcpGateway()
    provider, resolve = _provider(monkeypatch, principal, gateway)
    monkeypatch.setattr(gateway_module, "resolve_icuhub_principal", resolve)
    return provider, gateway, state, resolve


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "state",
    ["ready", "completed", "accepted", "failed", "cancelled", "denied", "conflict"],
)
async def test_real_gateway_and_provider_preserve_every_terminal_state(
    monkeypatch: pytest.MonkeyPatch,
    state: str,
) -> None:
    principal = _principal(f"real-terminal-{state}")
    spec = _spec("jira-prod.cases.create", read_only=False)
    provider, _, transport, _ = _real_gateway_provider(
        monkeypatch,
        principal,
        [spec],
        [{
            "status": state,
            "state": state,
            "action_id": f"action-{state}",
            "result": {"state": state},
        }],
    )
    service = _operation_service(provider)
    context = _context(principal, idempotency_key=f"request-real-{state}")
    operation_id = "mcp:icuhub:jira-prod.cases.create"
    pending = await service.invoke(
        operation_id,
        {"title": "terminal state"},
        context=context,
    )
    assert pending.proposal is not None

    result = await service.invoke(
        operation_id,
        {"title": "terminal state"},
        context=replace(context, icuhub_grant_id=principal.grant_id),
        confirmed=True,
        expected_fingerprint=pending.proposal.fingerprint,
    )

    assert result.status == state
    assert (result.error is not None) == (
        state in {"failed", "cancelled", "denied", "conflict"}
    )
    assert len(transport.tool_calls) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("field", "changed_value"),
    [
        ("base_url", "https://two.example.test/"),
        ("client_id", "other-client"),
    ],
)
async def test_real_gateway_provider_deployment_change_never_dispatches(
    monkeypatch: pytest.MonkeyPatch,
    field: str,
    changed_value: str,
) -> None:
    principal = _principal(f"real-deployment-{field}")
    spec = _spec("jira-prod.cases.create", read_only=False)
    provider, _, transport, _ = _real_gateway_provider(monkeypatch, principal, [spec])
    service = _operation_service(provider)
    context = _context(principal, idempotency_key=f"request-real-deployment-{field}")
    operation_id = "mcp:icuhub:jira-prod.cases.create"
    pending = await service.invoke(
        operation_id,
        {"title": "reviewed deployment"},
        context=context,
    )
    assert pending.proposal is not None
    values = transport.identity.model_dump(mode="json")
    values[field] = changed_value
    transport.identity = IcuHubDeploymentIdentity(**values)

    result = await service.invoke(
        operation_id,
        {"title": "reviewed deployment"},
        context=replace(context, icuhub_grant_id=principal.grant_id),
        confirmed=True,
        expected_fingerprint=pending.proposal.fingerprint,
    )

    assert result.status == "conflict"
    assert result.error is not None and result.error.kind == "fingerprint_mismatch"
    assert transport.tool_calls == []


@pytest.mark.asyncio
async def test_real_gateway_strict_hash_drift_is_conflict_not_revocation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("real-strict-drift")
    spec = _spec("jira-prod.cases.create", read_only=False)
    reset_tool_hash_registry()
    provider, _, transport, _ = _real_gateway_provider(
        monkeypatch,
        principal,
        [spec],
        verify_hashes=True,
    )
    service = _operation_service(provider)
    context = _context(principal, idempotency_key="request-real-strict-drift")
    operation_id = "mcp:icuhub:jira-prod.cases.create"
    try:
        pending = await service.invoke(
            operation_id,
            {"title": "strict drift"},
            context=context,
        )
        assert pending.proposal is not None
        transport.specs[0]["inputSchema"]["properties"]["title"]["maxLength"] = 40
        approved = replace(context, icuhub_grant_id=principal.grant_id)
        with pytest.raises(OperationCatalogDriftError):
            await provider.list_operations(approved, strict=True)

        result = await service.invoke(
            operation_id,
            {"title": "strict drift"},
            context=approved,
            confirmed=True,
            expected_fingerprint=pending.proposal.fingerprint,
        )

        assert result.status == "conflict"
        assert result.error is not None
        assert result.error.kind != "grant_inactive"
        assert transport.tool_calls == []
    finally:
        reset_tool_hash_registry()


@pytest.mark.asyncio
@pytest.mark.parametrize("outage_location", ["broker", "catalog"])
async def test_real_gateway_strict_outage_is_not_revocation(
    monkeypatch: pytest.MonkeyPatch,
    outage_location: str,
) -> None:
    principal = _principal(f"real-strict-outage-{outage_location}")
    spec = _spec("jira-prod.cases.create", read_only=False)
    provider, _, transport, _ = _real_gateway_provider(monkeypatch, principal, [spec])
    service = _operation_service(provider)
    context = _context(
        principal,
        idempotency_key=f"request-real-strict-outage-{outage_location}",
    )
    operation_id = "mcp:icuhub:jira-prod.cases.create"
    pending = await service.invoke(
        operation_id,
        {"title": "strict outage"},
        context=context,
    )
    assert pending.proposal is not None
    if outage_location == "broker":
        transport.identity_error = IcuHubUnavailableError("broker offline")
    else:
        transport.catalog_error = IcuHubUnavailableError("catalog offline")
    approved = replace(context, icuhub_grant_id=principal.grant_id)

    assert await provider.list_operations(approved) == []
    with pytest.raises(OperationCatalogUnavailableError):
        await provider.list_operations(approved, strict=True)
    result = await service.invoke(
        operation_id,
        {"title": "strict outage"},
        context=approved,
        confirmed=True,
        expected_fingerprint=pending.proposal.fingerprint,
    )

    assert result.status == "failed"
    assert result.error is not None
    assert result.error.kind == "authorization_unavailable"
    assert result.error.kind != "grant_inactive"
    assert transport.tool_calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure",
    [
        IcuHubGrantNotFoundError("revoked"),
        IcuHubGrantInactiveError("inactive"),
    ],
)
async def test_real_gateway_strict_actual_revocation_is_denied_without_dispatch(
    monkeypatch: pytest.MonkeyPatch,
    failure: Exception,
) -> None:
    principal = _principal(f"real-revocation-{type(failure).__name__}")
    spec = _spec("jira-prod.cases.create", read_only=False)
    provider, _, transport, resolve = _real_gateway_provider(monkeypatch, principal, [spec])
    service = _operation_service(provider)
    context = _context(principal, idempotency_key=f"request-{type(failure).__name__}")
    operation_id = "mcp:icuhub:jira-prod.cases.create"
    pending = await service.invoke(
        operation_id,
        {"title": "actual revocation"},
        context=context,
    )
    assert pending.proposal is not None
    resolve.side_effect = failure
    approved = replace(context, icuhub_grant_id=principal.grant_id)

    assert await provider.list_operations(approved, strict=True) == []
    result = await service.invoke(
        operation_id,
        {"title": "actual revocation"},
        context=approved,
        confirmed=True,
        expected_fingerprint=pending.proposal.fingerprint,
    )

    assert result.status == "denied"
    assert result.error is not None and result.error.kind == "grant_inactive"
    assert transport.tool_calls == []


@pytest.mark.asyncio
async def test_other_mcp_servers_use_existing_bridge_and_require_operator_user(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("generic")
    live_spec = _spec("records.search")
    live_spec["inputSchema"]["properties"]["action"] = {"type": "string"}
    row = SimpleNamespace(
        id="instance-generic",
        name="vendor",
        transport="http",
        endpoint="https://vendor.example.test",
        capability_tags="[]",
        module_scope=None,
        team_id=principal.team_id,
        approved_hash=mcp_module._approved_catalog_hash([live_spec]),
    )

    class _Bridge:
        def __init__(self) -> None:
            self.list_calls = 0
            self.invocations: list[dict[str, Any]] = []
            self.closed = 0
            resolved = SimpleNamespace(
                url="https://vendor.example.test",
                instance_id=None,
            )
            self._client = SimpleNamespace(
                resolve=AsyncMock(return_value=resolved),
                _effective_transport=AsyncMock(return_value="http"),
            )

        async def list_tool_specs(self) -> list[dict[str, Any]]:
            self.list_calls += 1
            spec = _spec("records.search")
            spec["inputSchema"]["properties"]["action"] = {"type": "string"}
            return [spec]

        async def invoke_tool(
            self,
            action: str,
            arguments: dict[str, Any],
        ) -> dict[str, Any]:
            self.invocations.append({"tool_name": action, "arguments": arguments})
            return {"status": "ready", "result": {"items": ["record-1"]}}

        async def aclose(self) -> None:
            self.closed += 1

    bridges: list[_Bridge] = []

    def bridge_factory(server_id: str, *, module_id: str) -> _Bridge:
        assert (server_id, module_id) == ("vendor", "platform")
        bridge = _Bridge()
        bridges.append(bridge)
        return bridge

    monkeypatch.setattr(mcp_module, "SERVER_SPECS", {"rea": object()})
    monkeypatch.setattr(
        mcp_module,
        "resolve_icuhub_principal",
        AsyncMock(side_effect=IcuHubGrantRequiredError("not linked")),
    )
    provider = McpOperationProvider(
        bridge_factory=bridge_factory,
        instance_catalog=_Catalog([row]),
    )
    context = _context(principal)

    descriptors = await provider.list_operations(context)
    result = await provider.invoke(
        descriptors[0],
        {"query": "record", "action": "nested-action"},
        context,
        "chat:generic",
    )

    assert descriptors[0].operation_id == "mcp:vendor:records.search"
    assert descriptors[0].required_role == "operator"
    assert "vendor.example.test" not in json.dumps(descriptors[0].model_dump(mode="json"))
    assert result.status == "ready"
    assert bridges[-1].invocations == [{
        "tool_name": "records.search",
        "arguments": {"query": "record", "action": "nested-action"},
    }]
    assert await provider.list_operations(replace(context, role="reader")) == []
    assert all(bridge.closed == 1 for bridge in bridges[:2])


@pytest.mark.asyncio
async def test_generic_server_endpoint_edit_requires_fresh_approval_without_disclosure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("endpoint-drift")
    original_endpoint = "https://operator:endpoint-secret@one.example.test"
    live_spec = _spec("records.create", read_only=False)
    row = SimpleNamespace(
        id="instance-1",
        name="vendor",
        transport="http",
        endpoint=original_endpoint,
        capability_tags="[]",
        module_scope=None,
        team_id=principal.team_id,
        approved_hash=mcp_module._approved_catalog_hash([live_spec]),
    )

    class _Bridge:
        def __init__(self) -> None:
            self.invocations: list[dict[str, Any]] = []
            self.closed = 0

        async def list_tool_specs(self) -> list[dict[str, Any]]:
            return [_spec("records.create", read_only=False)]

        async def invoke_tool(
            self,
            action: str,
            arguments: dict[str, Any],
        ) -> dict[str, Any]:
            self.invocations.append({"tool_name": action, "arguments": arguments})
            return {"status": "completed", "state": "completed", "result": {"id": "R-1"}}

        async def aclose(self) -> None:
            self.closed += 1

    bridges: list[_Bridge] = []

    def bridge_factory(server_id: str, *, module_id: str) -> _Bridge:
        assert (server_id, module_id) == ("vendor", "platform")
        bridge = _Bridge()
        bridges.append(bridge)
        return bridge

    monkeypatch.setattr(mcp_module, "SERVER_SPECS", {})
    monkeypatch.setattr(
        mcp_module,
        "resolve_icuhub_principal",
        AsyncMock(side_effect=IcuHubGrantRequiredError("not linked")),
    )
    provider = McpOperationProvider(
        bridge_factory=bridge_factory,
        instance_catalog=_Catalog([row]),
    )
    service = _operation_service(provider)
    context = _context(principal, idempotency_key="request-endpoint-drift")
    operation_id = "mcp:vendor:records.create"

    pending = await service.invoke(
        operation_id,
        {"title": "new record"},
        context=context,
    )
    assert pending.proposal is not None
    public_proposal = json.dumps(pending.model_dump(mode="json"))
    assert original_endpoint not in public_proposal
    assert "endpoint-secret" not in public_proposal
    row.endpoint = "https://two.example.test"

    result = await service.invoke(
        operation_id,
        {"title": "new record"},
        context=context,
        confirmed=True,
        expected_fingerprint=pending.proposal.fingerprint,
    )

    assert result.status == "conflict"
    assert result.error is not None and result.error.kind == "fingerprint_mismatch"
    assert not bridges[-1].invocations
    public_result = json.dumps(result.model_dump(mode="json"))
    assert original_endpoint not in public_result
    assert row.endpoint not in public_result
    assert "endpoint-secret" not in public_result


@pytest.mark.asyncio
async def test_static_builtin_open_path_never_reaches_generic_bridge(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("builtin-denied")
    bridges: list[Any] = []

    def bridge_factory(server_id: str, *, module_id: str) -> Any:
        bridges.append((server_id, module_id))
        raise AssertionError("static built-ins must not be constructed for generic chat")

    row = SimpleNamespace(
        id="rea-approved-but-targetful",
        name="rea",
        transport="stdio",
        endpoint="stdio://rea",
        capability_tags="[]",
        module_scope="vr",
        team_id=principal.team_id,
        approved_hash="a" * 64,
    )
    monkeypatch.setattr(mcp_module, "SERVER_SPECS", {"rea": object()})
    monkeypatch.setattr(
        mcp_module,
        "resolve_icuhub_principal",
        AsyncMock(side_effect=IcuHubGrantRequiredError("not linked")),
    )
    provider = McpOperationProvider(
        bridge_factory=bridge_factory,
        instance_catalog=_Catalog([row]),
    )
    service = _operation_service(provider)
    context = _context(principal)

    assert await provider.list_operations(context) == []
    result = await service.invoke(
        "mcp:vr:rea:open_binary",
        {"path": "C:/outside/investigation.exe"},
        context=context,
    )

    assert result.status == "failed"
    assert result.error is not None and result.error.kind == "not_found"
    assert bridges == []


@pytest.mark.asyncio
async def test_no_op_is_completed_while_raw_action_state_is_preserved(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("no-op")
    spec = _spec("jira-prod.cases.create", read_only=False)
    gateway = _Gateway(
        [spec],
        [{
            "status": "no_op",
            "state": "no_op",
            "action_id": "action-no-op",
            "result": {"changed": False},
            "is_error": False,
        }],
    )
    provider, _resolve = _provider(monkeypatch, principal, gateway)
    approved = replace(_context(principal), icuhub_grant_id=principal.grant_id)
    descriptor = (await provider.list_operations(approved))[0]

    result = await provider.invoke(
        descriptor,
        {"title": "already present"},
        approved,
        "chat:no-op",
    )

    assert result.status == "completed"
    assert result.error is None
    assert result.data["status"] == "no_op"
    assert result.data["state"] == "no_op"
    assert result.data["action_id"] == "action-no-op"


@pytest.mark.asyncio
async def test_sensitive_replay_safe_read_requires_confirmation_not_mutation_idempotency(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("sensitive-export")
    spec = _spec("dlp-prod.export_incident_query")
    spec["_meta"] = {"icuhub": {"risk": "sensitive"}}
    gateway = _Gateway([spec])
    provider, _resolve = _provider(monkeypatch, principal, gateway)
    service = _operation_service(provider)
    context = _context(principal)
    descriptor = (await provider.list_operations(context))[0]

    assert descriptor.risk == "sensitive"
    assert descriptor.approval == "always"
    assert descriptor.required_role == "operator"
    assert descriptor.provider_state["replay_safe"] is True
    assert descriptor.idempotency_required is False
    pending = await service.invoke(
        descriptor.operation_id,
        {"query": "snapshot"},
        context=context,
    )

    assert pending.status == "awaiting_confirmation"
    assert pending.proposal is not None
    assert gateway.calls == []


@pytest.mark.asyncio
async def test_large_result_has_explicit_incomplete_continuation_not_fake_success(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("bounded-result")
    gateway = _Gateway(
        [_spec("dlp-prod.investigate_incidents")],
        [{
            "status": "ready",
            "state": "ready",
            "result": {
                "snapshot_id": "snapshot-1",
                "coverage": {"complete": True, "records": 50000},
                "page": {"offset": 0, "limit": 50, "next_offset": 50},
                "incidents": [{"id": str(index), "body": "x" * 1000} for index in range(100)],
            },
            "is_error": False,
        }],
    )
    provider, _resolve = _provider(monkeypatch, principal, gateway)
    descriptor = (await provider.list_operations(_context(principal)))[0]

    result = await provider.invoke(
        descriptor,
        {"query": "today"},
        _context(principal),
        "chat:bounded",
    )

    assert result.status == "ready"
    assert result.completeness is not None
    assert result.completeness.complete is False
    assert result.completeness.reason == "result_truncated"
    assert result.completeness.continuation == {
        "operation": "read_incident_page",
        "snapshot_id": "snapshot-1",
        "offset": 50,
        "limit": 50,
    }
    assert result.data["result"]["complete"] is False
    assert result.data["result"]["coverage"]["records"] == 50000
    assert json.loads(json.dumps(result.model_dump(mode="json")))


@pytest.mark.asyncio
async def test_search_health_distinguishes_denied_and_sick_personal_catalogs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("health")
    gateway = _Gateway([_spec("jira.cases.search")])
    provider, resolve = _provider(monkeypatch, principal, gateway)
    resolve.side_effect = IcuHubGrantInactiveError("revoked")

    denied, denied_issues = await provider.list_operations_with_health(_context(principal))

    assert denied == []
    assert [issue.kind for issue in denied_issues] == ["denied"]
    assert denied_issues[0].source == "mcp:icuhub"

    resolve.side_effect = None
    resolve.return_value = principal

    async def _fail_list(**_kwargs: Any) -> list[dict[str, Any]]:
        raise RuntimeError("catalog backend failed")

    gateway.list_tool_specs = _fail_list
    unavailable, unavailable_issues = await provider.list_operations_with_health(
        _context(principal)
    )

    assert unavailable == []
    assert [issue.kind for issue in unavailable_issues] == ["unavailable"]
    assert unavailable_issues[0].source == "mcp:icuhub"


@pytest.mark.asyncio
async def test_real_gateway_then_provider_preserves_large_snapshot_continuation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = _principal("gateway-composition")
    spec = _spec("dlp-prod.investigate_incidents")
    typed_result = {
        "kind": "icuhub.forcepoint.incident_investigation.v1",
        "query_plan": {
            "kind": "icuhub.forcepoint.incident_query_plan.v1",
            "effective_start": "2026-12-30T00:00:00Z",
            "effective_end": "2026-12-31T00:00:00Z",
            "timezone": "UTC",
            "manager_timezone": "UTC",
        },
        "query_hash": "query-hash-1",
        "coverage": {
            "complete": True,
            "reason": None,
            "records": 300,
            "invalid_records": 0,
            "time_field": "incident_time",
            "manager_timezone": "UTC",
            "derived_by": "icuhub",
        },
        "snapshot_id": "snapshot-real-gateway",
        "expires_at": "2026-12-30T01:00:00Z",
        "page": {"offset": 0, "limit": 50, "total": 300, "next_offset": 50},
        "incidents": [
            {
                "id": str(index),
                "body": "x" * 1000,
                "access_token": "must-be-redacted-before-bounding",
            }
            for index in range(300)
        ],
    }
    normalized = await gateway_module._normalize_tool_result(
        {"status": "ready", "state": "ready", "_mcp_structured": typed_result},
        spec,
    )

    assert len(json.dumps(normalized)) <= 256 * 1024
    assert normalized["result"]["complete"] is False
    assert normalized["result"]["truncated"] is True
    assert normalized["result"]["coverage"]["records"] == 300
    assert normalized["result"]["page"]["next_offset"] == 50
    assert normalized["result"]["snapshot_id"] == "snapshot-real-gateway"
    assert normalized["result"]["continuation"] == {
        "operation": "read_incident_page",
        "snapshot_id": "snapshot-real-gateway",
        "offset": 50,
        "limit": 50,
        "expected_query_hash": "query-hash-1",
    }
    assert "must-be-redacted-before-bounding" not in json.dumps(normalized)

    gateway = _Gateway([spec], [normalized])
    provider, _resolve = _provider(monkeypatch, principal, gateway)
    descriptor = (await provider.list_operations(_context(principal)))[0]
    result = await provider.invoke(
        descriptor,
        {"query": "today"},
        _context(principal),
        "chat:gateway-composition",
    )

    assert result.status == "ready"
    assert result.completeness is not None
    assert result.completeness.complete is False
    assert result.completeness.continuation == normalized["result"]["continuation"]
    assert result.data["result"]["coverage"]["invalid_records"] == 0
    assert result.data["result"]["query_plan"]["effective_start"] == "2026-12-30T00:00:00Z"
    assert len(json.dumps(result.model_dump(mode="json"))) <= 64 * 1024
