"""Opt-in cross-repository acceptance against ICUHUB's real public FastAPI app.

Set ``AILA_ICUHUB_SOURCE_ROOT`` to an ICUHUB checkout and provide its real test
PostgreSQL database through ``ICUHUB_TEST_DATABASE_URL``. Vendor HTTP remains
offline through ICUHUB's production-configured ``RouteTransport``.
"""

from __future__ import annotations

import asyncio
import hashlib
import importlib.util
import io
import os
import secrets
import socket
import subprocess
import sys
import uuid
import zipfile
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from html.parser import HTMLParser
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from urllib.parse import parse_qs, urlsplit

import pytest

_SOURCE_ROOT_RAW = os.environ.get("AILA_ICUHUB_SOURCE_ROOT")
if not _SOURCE_ROOT_RAW:
    pytest.skip("AILA_ICUHUB_SOURCE_ROOT is not set", allow_module_level=True)
_SOURCE_ROOT = Path(_SOURCE_ROOT_RAW).resolve()
if not (_SOURCE_ROOT / "src/icuhub/api/app.py").is_file():
    pytest.skip("AILA_ICUHUB_SOURCE_ROOT is not an ICUHUB checkout", allow_module_level=True)

# AILA's interpreter can have an older editable ICUHUB installed. The explicit
# source root is authoritative, and an already-loaded foreign copy is an error.
_existing_icuhub = sys.modules.get("icuhub")
if _existing_icuhub is not None:
    _loaded = Path(_existing_icuhub.__file__ or "").resolve()
    if not _loaded.is_relative_to(_SOURCE_ROOT):
        raise RuntimeError("ICUHUB was imported outside AILA_ICUHUB_SOURCE_ROOT")
for _entry in (str(_SOURCE_ROOT), str(_SOURCE_ROOT / "src")):
    if _entry not in sys.path:
        sys.path.insert(0, _entry)


def _load_icuhub_db_fixtures() -> Any:
    """Reuse the sibling suite's migrations and database cleanup verbatim."""

    path = _SOURCE_ROOT / "tests/conftest.py"
    spec = importlib.util.spec_from_file_location("_aila_opt_in_icuhub_db_fixtures", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("Unable to load ICUHUB database fixtures")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_ICUHUB_DB_FIXTURES = _load_icuhub_db_fixtures()
_default_database_url = _ICUHUB_DB_FIXTURES._default_database_url
_dispose_engines_after_asyncio_run = _ICUHUB_DB_FIXTURES._dispose_engines_after_asyncio_run
owner_database_url = _ICUHUB_DB_FIXTURES.owner_database_url
migrated_database = _ICUHUB_DB_FIXTURES.migrated_database
clean_database = _ICUHUB_DB_FIXTURES.clean_database

import httpx  # noqa: E402
import icuhub.api.browser as browser_module  # noqa: E402
import icuhub.api.consumer_auth as consumer_auth_module  # noqa: E402
import icuhub.core.services as services_module  # noqa: E402
import uvicorn  # noqa: E402
from cryptography.hazmat.primitives import serialization  # noqa: E402
from cryptography.hazmat.primitives.asymmetric import rsa  # noqa: E402
from icuhub.api.app import create_app  # noqa: E402
from icuhub.api.auth import current_caller  # noqa: E402
from icuhub.api.consumer import _connection, _optional_direct_caller  # noqa: E402
from icuhub.api.consumer_auth import get_consumer_oauth_service  # noqa: E402
from icuhub.api.rest.connections import (  # noqa: E402
    ConnectionCreate,
    ConnectionTestOut,
)
from icuhub.api.rest.connections import (  # noqa: E402
    router as connection_router,
)
from icuhub.api.rest.deps import _services  # noqa: E402
from icuhub.connectors.bitbucket_cloud import BitbucketCloud  # noqa: E402
from icuhub.connectors.gitlab import GitLab  # noqa: E402
from icuhub.core.auth_types import Caller  # noqa: E402
from icuhub.core.connections import create_connection  # noqa: E402
from icuhub.core.consumer_oauth import ConsumerOAuthService  # noqa: E402
from icuhub.core.consumer_tokens import ConsumerOAuthConfig, pkce_challenge  # noqa: E402
from icuhub.kit.manifest import build_manifest  # noqa: E402
from icuhub.kit.testing import RouteTransport  # noqa: E402
from icuhub.settings import Settings, get_settings  # noqa: E402
from icuhub.storage.consumer import ConsumerConnectionMetadata  # noqa: E402
from icuhub.storage.db import session_scope  # noqa: E402
from icuhub.storage.models import EndUser  # noqa: E402
from icuhub.storage.system import bootstrap_end_user  # noqa: E402

import aila.platform.mcp.icuhub_gateway as gateway_module  # noqa: E402
import aila.platform.services.icuhub.client as client_module  # noqa: E402
from aila.platform.mcp.icuhub_gateway import IcuHubMcpGateway  # noqa: E402
from aila.platform.services.icuhub.client import IcuHubClient  # noqa: E402
from aila.platform.services.icuhub.config import IcuHubDeploymentSettings  # noqa: E402
from aila.platform.services.icuhub.context import (  # noqa: E402
    IcuHubExecutionPrincipal,
    bind_icuhub_principal,
)
from aila.platform.services.icuhub.errors import IcuHubRequestError  # noqa: E402
from icuhub.connectors import CONNECTORS  # noqa: E402

_CLIENT_ID = "aila-cross-repository-acceptance"
_CLIENT_SECRET = "aila-secret-" + secrets.token_urlsafe(32)
_CALLBACK_URL = "https://aila.example.test/oauth/callback"
_ISSUER = "https://hub.example.test"
_IDP_ISSUER = "https://idp.example.test"
_SCOPES = (
    "actions:execute",
    "connections:manage",
    "connections:read",
    "offline_access",
    "operations:execute",
)
_BITBUCKET_SHA = "d" * 40
_GITLAB_SHA = "b" * 40
_BITBUCKET_REPOSITORY = {"full_name": "acme/widgets", "uuid": "{bitbucket-repository}"}
_GITLAB_PROJECT = {"id": 42, "path_with_namespace": "group/project"}


def _zip_bytes(marker: str) -> bytes:
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        archive.writestr("repository/README.md", marker)
    return output.getvalue()


_BITBUCKET_ZIP = _zip_bytes("bitbucket source\n")
_GITLAB_ZIP = _zip_bytes("gitlab source\n")


class _HiddenInputs(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.values: dict[str, str] = {}

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attributes = dict(attrs)
        if tag == "input" and attributes.get("type") == "hidden":
            name = attributes.get("name")
            value = attributes.get("value")
            if name and value is not None:
                self.values[name] = value


def _private_key(path: Path) -> None:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    path.write_bytes(
        key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
    )


@asynccontextmanager
async def _serve_public_app(app: Any) -> AsyncIterator[str]:
    """Serve the actual ASGI app over loopback HTTP on an ephemeral port."""

    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    server = uvicorn.Server(
        uvicorn.Config(app, log_level="warning", access_log=False, lifespan="on", loop="asyncio")
    )
    task = asyncio.create_task(server.serve(sockets=[sock]))
    try:
        while not server.started:
            if task.done():
                await task
            await asyncio.sleep(0.01)
        yield f"http://127.0.0.1:{port}"
    finally:
        server.should_exit = True
        await asyncio.wait_for(task, timeout=10)


async def _create_connection(
    session: Any,
    services: Any,
    *,
    owner: Any,
    kind: str,
    slug: str,
    config: dict[str, Any],
    allowed_operations: list[str],
) -> Any:
    caller = Caller(
        id=str(owner.id),
        tenant_id=owner.tenant_id,
        user_id=owner.id,
        roles=frozenset({"admin", "operator"}),
    )
    return await create_connection(
        session,
        caller,
        kind=kind,
        slug=slug,
        display_name=slug,
        config=config,
        secrets={"access_token": f"offline-{slug}-credential"},
        registry=CONNECTORS,
        broker=services.broker,
        allowed_operations=allowed_operations,
    )


def _generated_operation(kind: type[Any], name: str) -> Mapping[str, Any]:
    return next(operation for operation in build_manifest(kind)["operations"] if operation["name"] == name)


def test_pinned_consumer_contract_covers_aila_onboarding_and_connection_test(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Fail if the Compose pin and the real consumer-facing contracts diverge."""
    revision = subprocess.run(
        ["git", "rev-parse", "HEAD"],
        cwd=_SOURCE_ROOT,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    compose = (
        Path(__file__).resolve().parents[2]
        / "infra/utilities/docker-compose.full.icuhub.yml"
    ).read_text(encoding="utf-8")
    assert len(revision) == 40 and set(revision) <= set("0123456789abcdef")
    assert f"icuhub:{revision}" in compose
    assert f"icuhub.git#{revision}" in compose

    monkeypatch.setattr(
        browser_module,
        "get_settings",
        lambda: SimpleNamespace(
            local_auth_enabled=True,
            signup_enabled=True,
            recovery_enabled=True,
            smtp_delivery_configured=False,
            oidc_browser_client_id=None,
            oidc_browser_redirect_uri=None,
        ),
    )
    capabilities = browser_module.local_auth_capabilities(uuid.uuid4())
    assert capabilities == {
        "local_auth": True,
        "signup": True,
        "recovery": True,
        "email_delivery": False,
        "enterprise_sso_url": None,
    }

    request = ConnectionCreate.model_validate({
        "kind": "gitlab",
        "slug": "test-and-save",
        "display_name": "Test and save",
        "config": {"base_url": "https://gitlab.example.test"},
        "secrets": {"access_token": "test-only-secret"},
        "egress_class": "vendor_tenant",
        "allowed_operations": ["get_project"],
    })
    assert request.allowed_operations == ["get_project"]
    assert set(ConnectionTestOut.model_fields) == {"status", "saved", "connection", "health"}
    assert any(
        route.path == "/v1/connections/test" and "POST" in route.methods
        for route in connection_router.routes
    )
    migrations = _SOURCE_ROOT / "src/icuhub/storage/migrations/versions"
    assert 'revision: str = "0017_empty_full_grants"' in (
        migrations / "0017_empty_full_grants.py"
    ).read_text(encoding="utf-8")
    assert 'down_revision: str | None = "0017_empty_full_grants"' in (
        migrations / "0018_local_browser_session_csrf_contract.py"
    ).read_text(encoding="utf-8")
    migration_0019 = (migrations / "0019_operation_snapshots.py").read_text(encoding="utf-8")
    assert 'revision: str = "0019_operation_snapshots"' in migration_0019
    assert 'down_revision: str | None = "0018_local_browser_session_csrf_contract"' in migration_0019


def test_real_grant_connection_shape_survives_aila_metadata_parsing() -> None:
    observed_at = datetime(2026, 12, 30, 12, 0, tzinfo=UTC)
    payload = _connection(ConsumerConnectionMetadata(
        id=uuid.uuid4(),
        kind=GitLab.kind,
        slug="production",
        display_name="Production GitLab",
        status="degraded",
        allowed_operations=("get_project",),
        last_health_at=observed_at,
        health={
            "status": "degraded",
            "capabilities": {"project": {"reason": "rate limited"}},
            "vendor_version": "18.0",
        },
    ))

    parsed = IcuHubClient._grant_connection(payload, owner_user_id="icuhub-user")

    assert parsed.manifest_version == GitLab.version
    assert parsed.health_status == "degraded"
    assert parsed.last_health_at == observed_at
    assert parsed.owner_user_id == "icuhub-user"
    assert parsed.allowed_operations == ["get_project"]


@pytest.mark.asyncio
async def test_real_public_consumer_gateway_and_archives_for_bitbucket_and_gitlab(
    clean_database: None,
    owner_database_url: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Exercise one grant through AILA client/gateway and both native connectors."""

    assert clean_database is None
    assert Path(sys.modules["icuhub"].__file__ or "").resolve().is_relative_to(_SOURCE_ROOT)
    transport = RouteTransport(
        {
            ("GET", "/2.0/repositories/acme/widgets"): {
                "status": 200,
                "json": _BITBUCKET_REPOSITORY,
            },
            ("GET", "/2.0/repositories/acme/widgets/commit/main"): {
                "status": 200,
                "json": {"hash": _BITBUCKET_SHA},
            },
            ("GET", f"/acme/widgets/get/{_BITBUCKET_SHA}.zip"): {
                "status": 200,
                "content": _BITBUCKET_ZIP,
            },
            ("GET", "/api/v4/projects/42"): {"status": 200, "json": _GITLAB_PROJECT},
            ("GET", "/api/v4/projects/group/project/repository/commits"): {
                "status": 200,
                "json": [{"id": _GITLAB_SHA}],
            },
            ("GET", "/api/v4/projects/group/project/repository/archive.zip"): {
                "status": 200,
                "content": _GITLAB_ZIP,
            },
        }
    )
    key_path = tmp_path / "consumer-private.pem"
    _private_key(key_path)
    kek_path = tmp_path / "cross-repository-kek"
    kek_path.write_bytes(os.urandom(32))
    monkeypatch.setenv("ICUHUB_DATABASE_URL", owner_database_url)
    monkeypatch.setenv("ICUHUB_CONSUMER_OAUTH_ISSUER", _ISSUER)
    monkeypatch.setenv("ICUHUB_CONSUMER_OAUTH_SIGNING_KEY_FILE", str(key_path))
    get_settings.cache_clear()
    consumer_auth_module.get_consumer_oauth_service.cache_clear()

    oauth = ConsumerOAuthService(
        ConsumerOAuthConfig(
            issuer=_ISSUER,
            signing_key_file=key_path,
            token_ttl_seconds=60,
            grant_ttl_seconds=3600,
            authorization_ttl_seconds=300,
            code_ttl_seconds=60,
        )
    )
    await oauth.provision_client(
        client_id=_CLIENT_ID,
        display_name="AILA cross-repository acceptance",
        secret=_CLIENT_SECRET,
        redirect_uris=(_CALLBACK_URL,),
        allowed_scopes=_SCOPES,
    )
    settings = Settings(
        database_url=owner_database_url,
        kek_provider="file",
        kek_file_path=kek_path,
        automation_enabled=False,
        consumer_oauth_issuer=_ISSUER,
        consumer_oauth_signing_key_file=key_path,
    )
    monkeypatch.setattr(services_module, "_SERVICES", None)
    services = services_module.configure(settings, registry=CONNECTORS, transport=transport)
    monkeypatch.setattr(consumer_auth_module, "get_consumer_oauth_service", lambda: oauth)

    owner = await bootstrap_end_user(_IDP_ISSUER, "cross-repository-owner", "Cross Repository Owner")
    direct_caller = Caller(
        id=str(owner.id),
        tenant_id=owner.tenant_id,
        user_id=owner.id,
        roles=frozenset(owner.roles),
        groups=frozenset(owner.groups),
        kind="oidc",
        oidc_issuer=_IDP_ISSUER,
        oidc_subject="cross-repository-owner",
    )
    async with session_scope(owner.tenant_id, user_id=owner.id) as session:
        bitbucket = await _create_connection(
            session,
            services,
            owner=owner,
            kind=BitbucketCloud.kind,
            slug="bitbucket",
            config={"base_url": "https://api.bitbucket.org/2.0"},
            allowed_operations=["get_repository", "source_archive"],
        )
        gitlab = await _create_connection(
            session,
            services,
            owner=owner,
            kind=GitLab.kind,
            slug="gitlab",
            config={"base_url": "https://gitlab.com/api/v4"},
            allowed_operations=["get_project", "source_archive"],
        )
        unselected = await _create_connection(
            session,
            services,
            owner=owner,
            kind=BitbucketCloud.kind,
            slug="bitbucket-unselected",
            config={"base_url": "https://api.bitbucket.org/2.0"},
            allowed_operations=["get_repository", "source_archive"],
        )
        other_owner = EndUser(
            id=uuid.uuid4(),
            tenant_id=owner.tenant_id,
            display_name="Other Owner",
            roles=["admin", "operator"],
            groups=[],
            disabled_at=None,
        )
        session.add(other_owner)
        await session.flush()
        other_owner_connection = await _create_connection(
            session,
            services,
            owner=other_owner,
            kind=BitbucketCloud.kind,
            slug="bitbucket-other-owner",
            config={"base_url": "https://api.bitbucket.org/2.0"},
            allowed_operations=["source_archive"],
        )

    app = create_app()
    app.dependency_overrides[_services] = lambda: services
    app.dependency_overrides[get_consumer_oauth_service] = lambda: oauth
    app.dependency_overrides[_optional_direct_caller] = lambda: direct_caller

    async with _serve_public_app(app) as base_url:
        deployment = IcuHubDeploymentSettings(
            base_url=base_url,
            client_id=_CLIENT_ID,
            client_secret_ref="cross-repository-client-secret",
            callback_url=_CALLBACK_URL,
            link_return_url="https://aila.example.test/settings",
        )

        async def load_settings(*_args: Any, **_kwargs: Any) -> IcuHubDeploymentSettings:
            return deployment

        async def resolve_secret(*_args: Any, **_kwargs: Any) -> str:
            return _CLIENT_SECRET

        monkeypatch.setattr(client_module, "load_deployment_settings", load_settings)
        monkeypatch.setattr(client_module, "resolve_deployment_client_secret", resolve_secret)
        client = IcuHubClient()
        verifier = secrets.token_urlsafe(48)
        state = "state-" + secrets.token_urlsafe(24)
        authorization = await client.start_authorization(
            authorization_mode="full",
            state=state,
            nonce="nonce-" + secrets.token_urlsafe(24),
            code_challenge=pkce_challenge(verifier),
        )
        async with httpx.AsyncClient(base_url=base_url, follow_redirects=False) as public_http:
            consent_response = await public_http.get(authorization.authorization_url)
            assert consent_response.status_code == 200, consent_response.text
            hidden = _HiddenInputs()
            hidden.feed(consent_response.text)
            consent = {
                "request_id": hidden.values["request_id"],
                "consent_token": hidden.values["consent_token"],
            }
            approved = await public_http.post(
                "/oauth/authorize",
                data={
                    **consent,
                    "consent": "approve",
                    "connection_id": [str(bitbucket.id), str(gitlab.id)],
                },
            )
            assert approved.status_code == 302, approved.text
            redirect_query = parse_qs(urlsplit(approved.headers["location"]).query)
            assert redirect_query["state"] == [state]
            link = await client.exchange_authorization_code(
                authorization_mode="full",
                code=redirect_query["code"][0],
                code_verifier=verifier,
            )
            assert set(link.connection_ids) == {str(bitbucket.id), str(gitlab.id)}
            principal = IcuHubExecutionPrincipal(
                user_id="aila-cross-repository-user",
                team_id="aila-cross-repository-team",
                grant_id=link.grant_id,
                icuhub_subject=link.icuhub_subject,
            )

            grant = await client.get_grant(link.grant_id)
            assert grant.client_id == _CLIENT_ID
            assert {item.connection_id for item in grant.connections} == set(link.connection_ids)
            discovered = grant.connections
            assert {item.kind for item in discovered} == {BitbucketCloud.kind, GitLab.kind}
            assert {item.connection_id for item in discovered} == set(link.connection_ids)

            for connector in (BitbucketCloud, GitLab):
                token = await client.issue_token(principal, "icuhub-api", "connections:read")
                response = await public_http.get(
                    f"/v1/connectors/{connector.kind}/manifest",
                    headers={"Authorization": f"Bearer {token.access_token}"},
                )
                assert response.status_code == 200, response.text
                public_manifest = response.json()
                generated = build_manifest(connector)
                assert public_manifest["kind"] == generated["kind"]
                assert public_manifest["config_schema"] == generated["config_schema"]
                assert public_manifest["operations"] == generated["operations"]

            async def resolve_principal(
                user_id: str,
                *,
                team_id: str | None = None,
                grant_id: str | None = None,
                **_kwargs: Any,
            ) -> IcuHubExecutionPrincipal:
                assert user_id == principal.user_id
                assert team_id == principal.team_id
                assert grant_id == principal.grant_id
                return principal

            monkeypatch.setattr(gateway_module, "resolve_icuhub_principal", resolve_principal)
            gateway = IcuHubMcpGateway()
            try:
                async with bind_icuhub_principal(principal):
                    specs = await gateway.list_tool_specs()
                    by_name = {spec["name"]: spec for spec in specs}
                    assert set(by_name) == {"bitbucket.get_repository", "gitlab.get_project"}
                    for tool_name, connector, operation in (
                        ("bitbucket.get_repository", BitbucketCloud, "get_repository"),
                        ("gitlab.get_project", GitLab, "get_project"),
                    ):
                        assert by_name[tool_name]["inputSchema"] == _generated_operation(
                            connector, operation
                        )["input_schema"]
                        assert by_name[tool_name]["annotations"]["readOnlyHint"] is True
                    assert all(not name.endswith(".source_archive") for name in by_name)

                    bitbucket_result = await gateway.call(
                        "bitbucket.get_repository",
                        {"workspace": "acme", "repo_slug": "widgets"},
                    )
                    gitlab_result = await gateway.call("gitlab.get_project", {"project_id": 42})
                    for result, vendor_body in (
                        (bitbucket_result, _BITBUCKET_REPOSITORY),
                        (gitlab_result, _GITLAB_PROJECT),
                    ):
                        assert result["status"] == "ready", result
                        assert result["is_error"] is False
                        assert result["result"]["data"] == vendor_body
                        assert result["result"]["status_code"] == 200

                bitbucket_archive = await client.source_archive(
                    principal,
                    str(bitbucket.id),
                    repository="acme/widgets",
                    ref="main",
                )
                gitlab_archive = await client.source_archive(
                    principal,
                    str(gitlab.id),
                    repository="group/project",
                    ref="main",
                )
                for archive, content, resolved_ref, repository in (
                    (bitbucket_archive, _BITBUCKET_ZIP, _BITBUCKET_SHA, "acme/widgets"),
                    (gitlab_archive, _GITLAB_ZIP, _GITLAB_SHA, "group/project"),
                ):
                    assert archive.content == content
                    assert archive.resolved_ref == resolved_ref
                    assert archive.sha256 == hashlib.sha256(content).hexdigest()
                    assert archive.repository == repository

                vendor_request_count = len(transport.requests)
                with pytest.raises(IcuHubRequestError):
                    await client.source_archive(
                        principal,
                        str(unselected.id),
                        repository="acme/widgets",
                        ref="main",
                    )
                assert len(transport.requests) == vendor_request_count

                # A selected id is still insufficient when the personal owner differs.
                # Inject only the authenticated caller, as ICUHUB's own owner-predicate
                # API fixture does; no runtime connection or vendor response is replaced.
                selected_non_owner = Caller(
                    id="cross-repository-consumer",
                    tenant_id=owner.tenant_id,
                    user_id=owner.id,
                    kind="consumer",
                    client_id=_CLIENT_ID,
                    grant_id=uuid.UUID(link.grant_id),
                    audience="icuhub-api",
                    scopes=frozenset({"operations:execute"}),
                    connection_ids=(other_owner_connection.id,),
                )
                app.dependency_overrides[current_caller] = lambda: selected_non_owner
                try:
                    denied = await public_http.post(
                        f"/v1/connections/{other_owner_connection.id}/source-archive",
                        json={"repository": "acme/widgets", "ref": "main"},
                    )
                finally:
                    app.dependency_overrides.pop(current_caller, None)
                assert denied.status_code == 422, denied.text
                assert len(transport.requests) == vendor_request_count
            finally:
                await gateway_module.invalidate_principal(principal)

    vendor_requests = [(request.method, request.url.path) for request in transport.requests]
    assert vendor_requests == [
        ("GET", "/2.0/repositories/acme/widgets"),
        ("GET", "/api/v4/projects/42"),
        ("GET", "/2.0/repositories/acme/widgets/commit/main"),
        ("GET", f"/acme/widgets/get/{_BITBUCKET_SHA}.zip"),
        ("GET", "/api/v4/projects/group/project/repository/commits"),
        ("GET", "/api/v4/projects/group/project/repository/archive.zip"),
    ]
    archive_requests = {request.url.path: request for request in transport.requests}
    assert archive_requests["/api/v4/projects/group/project/repository/commits"].url.params["ref_name"] == "main"
    archive_path = "/api/v4/projects/group/project/repository/archive.zip"
    assert archive_requests[archive_path].url.params["sha"] == _GITLAB_SHA
