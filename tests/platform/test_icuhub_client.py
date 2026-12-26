from __future__ import annotations

import hashlib
import json
from collections.abc import Awaitable, Callable
from pathlib import Path
from unittest.mock import AsyncMock

import httpx
import pytest
from pydantic import SecretStr

from aila.platform.contracts.icuhub import (
    ApprovalDecision,
    ConnectionCreate,
    ConnectionUpdate,
    PolicyRuleCreate,
    PolicyRulePatch,
    RouteCreate,
    RoutePatch,
    SourceArchiveRequest,
    SyncRequest,
)
from aila.platform.services.icuhub import (
    ICUHUBClient,
    ICUHUBError,
    ICUHUBSettings,
    ROUTE_COVERAGE,
)

EXPECTED_ROUTES = {
    "POST /hooks/{endpoint_id}",
    "GET /healthz",
    "GET /readyz",
    "GET /openapi.json",
    "GET /v1/actions/{action_id}",
    "GET /v1/approvals",
    "POST /v1/approvals/{approval_id}/approve",
    "POST /v1/approvals/{approval_id}/decision",
    "POST /v1/approvals/{approval_id}/reject",
    "GET /v1/audit",
    "GET /v1/audit/verify",
    "GET /v1/cases/{case_id}/evidence-export",
    "GET /v1/connections",
    "POST /v1/connections",
    "DELETE /v1/connections/{connection_id}",
    "GET /v1/connections/{connection_id}",
    "PATCH /v1/connections/{connection_id}",
    "PUT /v1/connections/{connection_id}/credential",
    "POST /v1/connections/{connection_id}/health",
    "GET /v1/connections/{connection_id}/operations",
    "POST /v1/connections/{connection_id}/operations/{name}",
    "POST /v1/connections/{connection_id}/reports",
    "POST /v1/connections/{connection_id}/source-archive",
    "PUT /v1/connections/{connection_id}/secrets/{field}",
    "POST /v1/connections/{connection_id}/sync",
    "POST /v1/connections/{connection_id}/webhooks",
    "GET /v1/connectors",
    "GET /v1/findings",
    "GET /v1/policy/rules",
    "POST /v1/policy/rules",
    "DELETE /v1/policy/rules/{rule_id}",
    "PATCH /v1/policy/rules/{rule_id}",
    "GET /v1/routes",
    "POST /v1/routes",
    "DELETE /v1/routes/{route_id}",
    "PATCH /v1/routes/{route_id}",
    "POST /v1/webhooks/{endpoint_id}/rotate",
}


def settings() -> ICUHUBSettings:
    return ICUHUBSettings(
        enabled=True,
        mcp_enabled=True,
        credential=SecretStr("test-token"),
        credential_configured=True,
        credential_source="secret_store",
    )


@pytest.mark.asyncio
async def test_blank_environment_bearer_uses_secret_store(monkeypatch: pytest.MonkeyPatch) -> None:
    from aila.platform.services.icuhub import resolve_icuhub_settings

    monkeypatch.setenv("ICUHUB_API_KEY", "   ")
    values = {
        "icuhub_enabled": True,
        "icuhub_mcp_enabled": True,
        "icuhub_mcp_allow_writes": False,
        "icuhub_base_url": "http://icuhub.test",
        "icuhub_timeout_seconds": 30.0,
        "icuhub_source_archive_max_bytes": 512 * 1024 * 1024,
        "icuhub_source_archive_max_uncompressed_bytes": 2 * 1024 * 1024 * 1024,
        "icuhub_source_archive_max_members": 200_000,
        "icuhub_verify_tls": True,
        "icuhub_ca_bundle": "",
        "user_agent": "AILA/test",
    }

    async def get(_self: object, _namespace: str, key: str) -> object:
        return values[key]

    async def resolve_secret(_self: object, _key: str) -> str:
        return "stored-token"

    monkeypatch.setattr("aila.platform.services.icuhub.ConfigRegistry.get", get)
    monkeypatch.setattr("aila.platform.services.icuhub.SecretStore.resolve_provider_secret", resolve_secret)
    resolved = await resolve_icuhub_settings()
    assert resolved.credential is not None
    assert resolved.credential.get_secret_value() == "stored-token"
    assert resolved.credential_source == "secret_store"


def route_calls(client: ICUHUBClient) -> dict[str, Callable[[], Awaitable[object]]]:
    return {
        "list_connections": lambda: client.list_connections(),
        "create_connection": lambda: client.create_connection(ConnectionCreate(kind="jira_cloud", slug="jira", display_name="Jira", secrets={"token": SecretStr("vendor-secret")})),
        "get_connection": lambda: client.get_connection("c1"),
        "update_connection": lambda: client.update_connection("c1", ConnectionUpdate(display_name="new")),
        "delete_connection": lambda: client.delete_connection("c1", force=True),
        "rotate_connection_secret": lambda: client.rotate_connection_secret("c1", "api token", "s3cr3t"),
        "replace_connection_credential": lambda: client.replace_connection_credential("c1", "s3cr3t"),
        "check_connection_health": lambda: client.check_connection_health("c1"),
        "list_connection_operations": lambda: client.list_connection_operations("c1"),
        "dispatch_operation": lambda: client.dispatch_operation("c1", "create issue", args={"x": 1}, correlation_id="corr", idempotency_key="idem", mode="replay"),
        "trigger_sync": lambda: client.trigger_sync("c1", SyncRequest(stream="alerts")),
        "upload_report": lambda: client.upload_report("c1", importer="nessus", filename="scan.nessus", content=b"report"),
        "download_source_archive": lambda: client.download_source_archive("c1", SourceArchiveRequest(repository="owner/repo", ref="main"), destination_dir=Path(".")),
        "create_webhook": lambda: client.create_webhook("c1"),
        "list_connectors": lambda: client.list_connectors(),
        "get_action": lambda: client.get_action("a1"),
        "list_findings": lambda: client.list_findings(connection_id="c1", status="open", limit=10),
        "export_case_evidence": lambda: client.export_case_evidence("case1"),
        "list_approvals": lambda: client.list_approvals(limit=20),
        "decide_approval": lambda: client.decide_approval("a1", ApprovalDecision(decision="approved")),
        "approve_approval": lambda: client.approve_approval("a1", reason="ok"),
        "reject_approval": lambda: client.reject_approval("a1", reason="no"),
        "list_policy_rules": lambda: client.list_policy_rules(),
        "create_policy_rule": lambda: client.create_policy_rule(PolicyRuleCreate(priority=1, name="allow", match_json={}, decision="allow")),
        "patch_policy_rule": lambda: client.patch_policy_rule("p1", PolicyRulePatch(name="new")),
        "delete_policy_rule": lambda: client.delete_policy_rule("p1"),
        "list_routes": lambda: client.list_routes(),
        "create_route": lambda: client.create_route(RouteCreate(name="r", connection_id="c1")),
        "patch_route": lambda: client.patch_route("r1", RoutePatch(enabled=False)),
        "delete_route": lambda: client.delete_route("r1"),
        "list_audit": lambda: client.list_audit(limit=5, after_seq=10),
        "verify_audit": lambda: client.verify_audit(),
        "rotate_webhook": lambda: client.rotate_webhook("e1"),
        "health": lambda: client.health(),
        "readiness": lambda: client.readiness(),
        "get_openapi": lambda: client.get_openapi(),
    }


def test_route_parity_is_exact_and_named_methods_exist() -> None:
    assert set(ROUTE_COVERAGE) == EXPECTED_ROUTES
    assert len(ROUTE_COVERAGE) == 37
    client = ICUHUBClient(settings(), transport=httpx.MockTransport(lambda _: httpx.Response(204)))
    calls = route_calls(client)
    for route, method_name in ROUTE_COVERAGE.items():
        if route == "POST /hooks/{endpoint_id}":
            continue
        assert method_name in calls, route
        assert callable(getattr(client, method_name))


@pytest.mark.asyncio
async def test_every_json_route_wrapper_uses_its_declared_method_and_path() -> None:
    client = ICUHUBClient(settings(), transport=httpx.MockTransport(lambda _: httpx.Response(204)))
    client._request = AsyncMock(return_value=None)  # type: ignore[method-assign]
    calls = route_calls(client)
    try:
        for route, method_name in ROUTE_COVERAGE.items():
            if route in {"POST /hooks/{endpoint_id}", "POST /v1/connections/{connection_id}/source-archive"}:
                continue
            client._request.reset_mock()
            await calls[method_name]()
            method, template = route.split(" ", 1)
            actual_method, actual_path = client._request.await_args.args[:2]
            assert actual_method == method
            expected_path = template
            for key, value in {
                "connection_id": "c1", "action_id": "a1", "approval_id": "a1",
                "case_id": "case1", "rule_id": "p1", "route_id": "r1",
                "endpoint_id": "e1", "field": "api%20token", "name": "create%20issue",
            }.items():
                expected_path = expected_path.replace("{" + key + "}", value)
            assert actual_path == expected_path
    finally:
        await client.aclose()


@pytest.mark.asyncio
async def test_wire_bodies_headers_and_public_authentication() -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path == "/v1/connections":
            return httpx.Response(201, json={"id": "c1", "kind": "jira_cloud", "slug": "jira", "display_name": "Jira", "status": "active", "allowed_operations": None})
        if request.url.path.endswith("/reports"):
            return httpx.Response(202, json={"import_id": "i1", "state": "queued", "digest": "abc"})
        if request.url.path.endswith("/operations/create_issue"):
            return httpx.Response(202, json={"action_id": "a1", "state": "pending_approval"})
        if request.url.path.startswith("/hooks/"):
            return httpx.Response(202)
        return httpx.Response(200, json={"status": "ok"})

    async with ICUHUBClient(settings(), transport=httpx.MockTransport(handler)) as client:
        await client.create_connection(ConnectionCreate(kind="jira_cloud", slug="jira", display_name="Jira", secrets={"token": SecretStr("vendor-secret")}))
        await client.upload_report("c1", importer="nessus", filename="scan.nessus", content=b"\x00report")
        await client.dispatch_operation("c1", "create_issue", correlation_id="corr", idempotency_key="idem", mode="replay")
        assert await client.ingest_webhook("e1", content=b'{"raw":true}', headers={"X-Signature": "abc", "Content-Type": "application/json"}) == 202
        await client.health()

    create, report, operation, webhook, health = requests
    assert json.loads(create.content)["secrets"] == {"token": "vendor-secret"}
    assert create.headers["Authorization"] == "Bearer test-token"
    assert report.content == b"\x00report"
    assert report.headers["Content-Type"] == "application/octet-stream"
    assert report.url.params["importer"] == "nessus"
    assert operation.headers["X-Correlation-Id"] == "corr"
    assert operation.headers["Idempotency-Key"] == "idem"
    assert operation.headers["X-ICUHUB-Mode"] == "replay"
    assert json.loads(operation.content) == {"args": {}}
    assert webhook.content == b'{"raw":true}'
    assert webhook.headers["X-Signature"] == "abc"
    assert "Authorization" not in webhook.headers
    assert "Authorization" not in health.headers


@pytest.mark.asyncio
async def test_problem_error_redacts_bearer_and_rejects_invalid_report() -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"type": "https://errors/unauthorized", "title": "Unauthorized", "detail": "bad test-token"})

    async with ICUHUBClient(settings(), transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(ICUHUBError) as raised:
            await client.list_connections()
        assert raised.value.status_code == 401
        assert "test-token" not in str(raised.value)
        assert "[redacted]" in str(raised.value)
        with pytest.raises(ValueError):
            await client.upload_report("c1", importer="nessus", content=b"")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("content_type", "file_name"),
    [("application/zip", "repo.zip"), ("application/gzip", "repo.tar.gz")],
)
async def test_source_archive_streams_to_disk_with_verified_metadata(
    tmp_path: Path,
    content_type: str,
    file_name: str,
) -> None:
    payload = b"archive bytes"
    digest = hashlib.sha256(payload).hexdigest()
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(
            200,
            content=payload,
            headers={
                "Content-Type": content_type,
                "Content-Disposition": f'attachment; filename="{file_name}"',
                "X-ICUHUB-Resolved-Ref": "a" * 40,
                "X-ICUHUB-Sha256": digest,
                "X-ICUHUB-Repository": "group/project",
            },
        )

    async with ICUHUBClient(settings(), transport=httpx.MockTransport(handler)) as client:
        archive = await client.download_source_archive(
            "c1",
            SourceArchiveRequest(repository="group/project", ref="main"),
            destination_dir=tmp_path,
        )

    assert archive.archive_path == tmp_path / file_name
    assert archive.archive_path.read_bytes() == payload
    assert archive.resolved_ref == "a" * 40
    assert archive.sha256 == digest
    assert archive.repository == "group/project"
    assert archive.size_bytes == len(payload)
    assert archive.content_type == content_type
    assert list(tmp_path.glob("*.partial")) == []
    assert requests[0].url.path == "/v1/connections/c1/source-archive"
    assert json.loads(requests[0].content) == {"repository": "group/project", "ref": "main"}
    assert requests[0].headers["Authorization"] == "Bearer test-token"


@pytest.mark.asyncio
@pytest.mark.parametrize("declare_length", [True, False])
async def test_source_archive_enforces_declared_and_streamed_byte_caps(
    tmp_path: Path,
    declare_length: bool,
) -> None:
    payload = b"12345"
    configured = settings()
    configured.source_archive_max_bytes = 4

    def handler(_: httpx.Request) -> httpx.Response:
        response = httpx.Response(
            200,
            content=payload,
            headers={
                "Content-Type": "application/zip",
                "Content-Disposition": 'attachment; filename="repo.zip"',
                "X-ICUHUB-Resolved-Ref": "b" * 40,
                "X-ICUHUB-Sha256": hashlib.sha256(payload).hexdigest(),
                "X-ICUHUB-Repository": "owner/repo",
            },
        )
        if not declare_length:
            response.headers.pop("Content-Length", None)
        return response

    async with ICUHUBClient(configured, transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(ICUHUBError, match="compressed limit"):
            await client.download_source_archive(
                "c1", SourceArchiveRequest(), destination_dir=tmp_path,
            )
    assert list(tmp_path.iterdir()) == []


@pytest.mark.asyncio
async def test_source_archive_checksum_mismatch_removes_partial_file(tmp_path: Path) -> None:
    payload = b"not the expected archive"

    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=payload,
            headers={
                "Content-Type": "application/zip",
                "X-ICUHUB-Resolved-Ref": "c" * 40,
                "X-ICUHUB-Sha256": "0" * 64,
                "X-ICUHUB-Repository": "owner/repo",
            },
        )

    async with ICUHUBClient(settings(), transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(ICUHUBError, match="SHA256"):
            await client.download_source_archive(
                "c1", SourceArchiveRequest(), destination_dir=tmp_path,
            )
    assert list(tmp_path.iterdir()) == []
