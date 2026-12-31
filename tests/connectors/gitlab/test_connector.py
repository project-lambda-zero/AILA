"""Behavior tests for the shared GitLab base: auth, Ultimate gate, health, REST helpers, and SARIF extraction."""

from __future__ import annotations

import asyncio
import io
import zipfile
from typing import Any, ClassVar, cast

import httpx2
import pytest

from icuhub.connectors._gitlab.connector import GitLabConnectorBase
from icuhub.connectors._gitlab.models import GitLabConfig
from icuhub.kit import BearerToken, HeaderToken
from icuhub.kit.errors import ConfigError, NotFound, PermissionDenied, VendorContractError
from icuhub.kit.testing import RouteTransport, make_connector

BASE_PATH = "/api/v4"


class _TestGitLab(GitLabConnectorBase):
    """Test-only edition binding; concrete edition packages declare these attributes themselves."""

    kind: ClassVar[str] = "gitlab_test"
    display_name: ClassVar[str] = "GitLab test"
    config_model: ClassVar[type[GitLabConfig]] = GitLabConfig  # type: ignore[assignment]
    flows: ClassVar[tuple[str, ...]] = ("actions",)


def make_gitlab(transport: httpx2.AsyncBaseTransport, overrides: dict[str, Any] | None = None) -> GitLabConnectorBase:
    config: dict[str, Any] = {
        "base_url": f"https://gitlab.example.test{BASE_PATH}",
        "auth_method": "private_token",
        "access_token": {"ref": "tok"},
        "principal_kind": "personal",
        **(overrides or {}),
    }
    return cast(GitLabConnectorBase, make_connector(_TestGitLab, config, transport, {"tok": b"glpat-test-token"}))


def json_route(status: int, body: Any) -> dict[str, Any]:
    return {"status": status, "json": body}


def zip_route(content: bytes) -> Any:
    def handler(_request: httpx2.Request) -> httpx2.Response:
        return httpx2.Response(200, content=content)

    return handler


def _zip(members: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as zf:
        for name, data in members.items():
            zf.writestr(name, data)
    return buffer.getvalue()


def test_private_token_maps_to_private_token_header() -> None:
    strategy = asyncio.run(make_gitlab(RouteTransport({})).build_auth())
    assert isinstance(strategy, HeaderToken)
    assert strategy.header == "PRIVATE-TOKEN"


def test_oauth_bearer_maps_to_bearer_token() -> None:
    connector = make_gitlab(RouteTransport({}), {"auth_method": "oauth_bearer", "principal_kind": "oauth"})
    assert isinstance(asyncio.run(connector.build_auth()), BearerToken)


def test_job_token_maps_to_job_token_header() -> None:
    connector = make_gitlab(RouteTransport({}), {"auth_method": "job_token", "principal_kind": "ci_job"})
    strategy = asyncio.run(connector.build_auth())
    assert isinstance(strategy, HeaderToken)
    assert strategy.header == "JOB-TOKEN"


def test_webhook_verifier_rejects_empty_secret() -> None:
    with pytest.raises(ConfigError):
        make_gitlab(RouteTransport({})).webhook_verifier(b"")


def test_require_ultimate_passes_only_for_ultimate_plan() -> None:
    routes: dict[tuple[str, str], Any] = {
        ("GET", f"{BASE_PATH}/projects/1"): json_route(200, {"namespace": {"id": 4}}),
        ("GET", f"{BASE_PATH}/namespaces/4"): json_route(200, {"plan": "premium"}),
    }
    with pytest.raises(PermissionDenied):
        asyncio.run(make_gitlab(RouteTransport(routes)).require_ultimate(1))

    routes[("GET", f"{BASE_PATH}/namespaces/4")] = json_route(200, {"plan": "ultimate"})
    asyncio.run(make_gitlab(RouteTransport(routes)).require_ultimate(1))


def test_require_ultimate_fails_closed_when_namespace_plan_is_unavailable() -> None:
    routes: dict[tuple[str, str], Any] = {
        ("GET", f"{BASE_PATH}/projects/1"): json_route(200, {"namespace": {"id": 4}}),
        ("GET", f"{BASE_PATH}/namespaces/4"): json_route(404, {"message": "404"}),
    }
    with pytest.raises(PermissionDenied):
        asyncio.run(make_gitlab(RouteTransport(routes)).require_ultimate(1))


def test_check_defers_ultimate_capabilities_without_a_publication_target() -> None:
    routes: dict[tuple[str, str], Any] = {
        ("GET", f"{BASE_PATH}/user"): json_route(200, {"id": 5}),
    }
    report = asyncio.run(make_gitlab(RouteTransport(routes)).check())
    assert report.capabilities["SourceControl"].status == "healthy"
    assert report.capabilities["FindingSource"].status == "not_evaluated"
    assert report.capabilities["CodeScanningSink"].status == "not_evaluated"


def test_set_vulnerability_state_routes_each_state_to_its_verb() -> None:
    hits: list[str] = []

    def record(request: httpx2.Request) -> httpx2.Response:
        hits.append(request.url.path)
        return httpx2.Response(201, json={"id": 7})

    routes: dict[tuple[str, str], Any] = {
        ("POST", f"{BASE_PATH}/vulnerabilities/7/confirm"): record,
        ("POST", f"{BASE_PATH}/vulnerabilities/7/resolve"): record,
        ("POST", f"{BASE_PATH}/vulnerabilities/7/dismiss"): record,
        ("POST", f"{BASE_PATH}/vulnerabilities/7/revert"): record,
    }
    connector = make_gitlab(RouteTransport(routes))
    for state in ("confirmed", "resolved", "dismissed", "detected"):
        asyncio.run(connector.set_vulnerability_state(7, state))
    assert hits == [
        f"{BASE_PATH}/vulnerabilities/7/confirm",
        f"{BASE_PATH}/vulnerabilities/7/resolve",
        f"{BASE_PATH}/vulnerabilities/7/dismiss",
        f"{BASE_PATH}/vulnerabilities/7/revert",
    ]


def test_set_vulnerability_state_rejects_unknown_state() -> None:
    with pytest.raises(ConfigError):
        asyncio.run(make_gitlab(RouteTransport({})).set_vulnerability_state(7, "archived"))


def test_download_sarif_artifact_returns_single_sarif_member() -> None:
    archive = _zip({"reports/scan.sarif.json": b'{"version":"2.1.0"}', "log.txt": b"ok"})
    routes: dict[tuple[str, str], Any] = {
        ("GET", f"{BASE_PATH}/projects/1/jobs/2/artifacts"): zip_route(archive),
    }
    assert asyncio.run(make_gitlab(RouteTransport(routes)).download_sarif_artifact(1, 2)) == b'{"version":"2.1.0"}'


def test_download_sarif_artifact_without_sarif_member_is_not_found() -> None:
    routes: dict[tuple[str, str], Any] = {
        ("GET", f"{BASE_PATH}/projects/1/jobs/2/artifacts"): zip_route(_zip({"log.txt": b"ok"})),
    }
    with pytest.raises(NotFound):
        asyncio.run(make_gitlab(RouteTransport(routes)).download_sarif_artifact(1, 2))


def test_download_sarif_artifact_with_multiple_sarif_members_is_rejected() -> None:
    archive = _zip({"a.sarif": b"{}", "b.sarif": b"{}"})
    routes: dict[tuple[str, str], Any] = {
        ("GET", f"{BASE_PATH}/projects/1/jobs/2/artifacts"): zip_route(archive),
    }
    with pytest.raises(VendorContractError):
        asyncio.run(make_gitlab(RouteTransport(routes)).download_sarif_artifact(1, 2))


def test_find_discussion_matches_marker_only_for_integration_user() -> None:
    marker = "<!-- icuhub-action-key:abc -->"
    discussions = [
        {"id": "d-other", "notes": [{"author": {"id": 9}, "body": f"x\n{marker}"}]},
        {"id": "d-mine", "notes": [{"author": {"id": 5}, "body": f"hello\n{marker}"}]},
    ]
    routes: dict[tuple[str, str], Any] = {
        ("GET", f"{BASE_PATH}/user"): json_route(200, {"id": 5}),
        ("GET", f"{BASE_PATH}/projects/1/merge_requests/3/discussions"): json_route(200, discussions),
    }
    found = asyncio.run(make_gitlab(RouteTransport(routes)).find_discussion(1, 3, "abc"))
    assert found is not None
    assert found["id"] == "d-mine"
