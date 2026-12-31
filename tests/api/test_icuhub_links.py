from __future__ import annotations

from collections import Counter
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from urllib.parse import urlencode

import httpx
import pytest
from fastapi import HTTPException, Response
from sqlmodel import select

import aila.platform.services.icuhub.client as icuhub_client_module
from aila.api.app import create_app
from aila.api.auth import AuthContext, TeamContext
from aila.api.routers import icuhub as icuhub_router
from aila.api.schemas.icuhub import (
    IcuHubBrowserTokenRequest,
    IcuHubLinkStartRequest,
    IcuHubLinkStartResponse,
)
from aila.platform.services.icuhub import (
    IcuHubAuthorization,
    IcuHubClient,
    IcuHubDeploymentIdentity,
    IcuHubDeploymentSettings,
    IcuHubExecutionPrincipal,
    IcuHubGrantInactiveError,
    IcuHubGrantMetadata,
    IcuHubGrantNotFoundError,
    IcuHubInvalidationError,
    IcuHubIssuedToken,
    IcuHubLinkCompletion,
    IcuHubLinkService,
    IcuHubRequestError,
    IcuHubTokenBroker,
    IcuHubUnavailableError,
    register_icuhub_invalidation_listener,
    resolve_icuhub_principal,
)
from aila.platform.services.icuhub.models import IcuHubConnectionMetadata
from aila.platform.services.team_scope import team_context_scope
from aila.storage.database import async_session_scope
from aila.storage.db_models import IcuHubAccountLinkRecord, TeamRecord, UserRecord


def _settings() -> IcuHubDeploymentSettings:
    return IcuHubDeploymentSettings(
        base_url="https://icuhub.example.test",
        client_id="aila",
        client_secret_ref="deployment-secret-ref",
        callback_url="https://aila.example.test/me/integrations/icuhub/callback",
        link_return_url="https://aila.example.test/settings",
    )


class _Client:
    def __init__(self) -> None:
        self.started: dict[str, str] = {}
        self.consumed: set[str] = set()
        self.completions: dict[str, IcuHubLinkCompletion] = {}
        self.revoke_failure: IcuHubUnavailableError | None = None
        self.revoked: list[str] = []
        self.token_counter = 0

    async def start_authorization(
        self, *, authorization_mode: str, state: str, nonce: str, code_challenge: str
    ) -> IcuHubAuthorization:
        self.started = {
            "authorization_mode": authorization_mode,
            "state": state,
            "nonce": nonce,
            "code_challenge": code_challenge,
        }
        return IcuHubAuthorization(
            authorization_url="https://icuhub.example.test/oauth/authorize?" + urlencode(
                {"state": state, "nonce": nonce, "code_challenge": code_challenge}
            ),
            expires_at=datetime.now(UTC) + timedelta(minutes=10),
        )

    async def exchange_authorization_code(
        self, *, authorization_mode: str, code: str, code_verifier: str
    ) -> IcuHubLinkCompletion:
        assert code_verifier
        if code in self.consumed:
            raise IcuHubRequestError("invalid_grant", status_code=400)
        self.consumed.add(code)
        scopes = ["offline_access", "connections:read", "connections:manage"]
        connection_ids: list[str] = []
        if authorization_mode == "full":
            scopes += ["operations:execute", "actions:execute"]
            connection_ids = ["connection-1"]
        return self.completions.get(
            code,
            IcuHubLinkCompletion(
                grant_id=f"grant-{code}",
                icuhub_subject="icuhub-user",
                tenant_id="tenant-1",
                scopes=scopes,
                connection_ids=connection_ids,
            ),
        )

    async def revoke_grant(self, grant_id: str) -> None:
        if self.revoke_failure:
            raise self.revoke_failure
        self.revoked.append(grant_id)

    async def get_grant(self, grant_id: str) -> IcuHubGrantMetadata:
        return IcuHubGrantMetadata(
            grant_id=grant_id,
            icuhub_subject="icuhub-user",
            client_id="aila",
            status="active",
            scopes=["connections:read", "connections:manage"],
            connections=[IcuHubConnectionMetadata(
                connection_id="connection-1",
                kind="generic",
                slug="personal",
                display_name="Personal",
                status="degraded",
                allowed_operations=["read_items"],
                owner_user_id="icuhub-user",
                manifest_version="1.4.0",
                health_status="degraded",
                last_health_at=datetime(2026, 12, 30, 12, 0, tzinfo=UTC),
            )],
        )

    async def issue_token(self, principal, audience, scope) -> IcuHubIssuedToken:
        self.token_counter += 1
        return IcuHubIssuedToken(
            access_token=f"browser-token-{self.token_counter}",
            expires_at=datetime.now(UTC) + timedelta(minutes=1),
            expires_in=60,
            scope=scope,
            grant_id=principal.grant_id,
            subject=principal.icuhub_subject,
        )

    async def deployment_identity(self) -> IcuHubDeploymentIdentity:
        return IcuHubDeploymentIdentity(base_url="https://icuhub.example.test", client_id="aila")


def _service(
    monkeypatch: pytest.MonkeyPatch, tmp_path, client: _Client | None = None
) -> tuple[IcuHubLinkService, _Client]:
    client = client or _Client()

    async def settings_loader(*_args, **_kwargs):
        return _settings()

    monkeypatch.setattr("aila.platform.services.icuhub.links.load_deployment_settings", settings_loader)
    monkeypatch.setattr(
        "aila.platform.services.icuhub.links.get_settings",
        lambda: SimpleNamespace(
            secret_keyring_path=tmp_path / "icuhub-test-keyring.json",
            secret_active_key_version="v1",
        ),
    )
    return IcuHubLinkService(client=client), client  # type: ignore[arg-type]


@pytest.mark.asyncio
async def test_client_retains_real_nested_grant_manifest_and_health(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    payload = {
        "grant_id": "grant-first",
        "sub": "icuhub-user",
        "client_id": "aila",
        "status": "active",
        "scope": "offline_access connections:read connections:manage",
        "expires_at": None,
        "account_label": "Personal Account",
        "connections": [{
            "connection_id": "connection-1",
            "kind": "forcepoint_dlp",
            "slug": "production",
            "display_name": "Production DLP",
            "status": "degraded",
            "allowed_operations": ["get_incidents"],
            "manifest": {
                "format_version": 1,
                "kind": "forcepoint_dlp",
                "version": "0.8.0",
                "egress_class": "vendor_tenant",
            },
            "health": {
                "last_health_at": "2026-12-30T12:00:00Z",
                "status": "degraded",
                "capabilities": {"incidents": True},
                "vendor_version": "9.0",
            },
        }],
    }

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/consumer/grants/grant-first"
        return httpx.Response(200, json=payload)

    async def settings_loader(*_args, **_kwargs):
        return _settings()

    async def secret_resolver(*_args, **_kwargs):
        return "test-client-secret"

    monkeypatch.setattr(icuhub_client_module, "load_deployment_settings", settings_loader)
    monkeypatch.setattr(
        icuhub_client_module, "resolve_deployment_client_secret", secret_resolver
    )
    client = IcuHubClient(transport=httpx.MockTransport(handler))

    grant = await client.get_grant("grant-first")

    assert grant.account_label == "Personal Account"
    assert len(grant.connections) == 1
    connection = grant.connections[0]
    assert connection.owner_user_id == "icuhub-user"
    assert connection.status == "degraded"
    assert connection.manifest_version == "0.8.0"
    assert connection.health_status == "degraded"
    assert connection.last_health_at == datetime(2026, 12, 30, 12, 0, tzinfo=UTC)
    assert not hasattr(connection, "enrollment_status")
    assert not hasattr(connection, "configured_secrets")


async def _user(
    user_id: str = "user-1", team_id: str | None = "team-1", role: str = "operator"
) -> UserRecord:
    user = UserRecord(
        id=user_id,
        username=f"user-{user_id}",
        role=role,
        is_active=True,
    )
    user.team_id = team_id
    async with async_session_scope() as session:
        session.add(user)
        await session.commit()
    return user


@pytest.mark.asyncio
async def test_api_key_cannot_use_real_user_link_dependency() -> None:
    with pytest.raises(HTTPException) as error:
        await icuhub_router._real_user(
            AuthContext(user_id="api-key", role="operator", auth_type="api_key", team_id="team-1")
        )
    assert error.value.status_code == 403


@pytest.mark.asyncio
async def test_link_transaction_binds_user_state_pkce_and_reauthorization_generation(
    test_db, monkeypatch, tmp_path
) -> None:
    user = await _user()
    service, client = _service(monkeypatch, tmp_path)
    invalidated: list[IcuHubExecutionPrincipal] = []

    async def invalidate(principal: IcuHubExecutionPrincipal) -> None:
        invalidated.append(principal)

    unregister = await register_icuhub_invalidation_listener(invalidate)
    try:
        first = await service.start_link(user, authorization_mode="bootstrap")
        assert client.started["authorization_mode"] == "bootstrap"
        await service.complete_link(
            user, state=client.started["state"], code="first", cookie_value=first.cookie_value
        )
        second = await service.start_link(user)
        assert client.started["authorization_mode"] == "full"
        with pytest.raises(IcuHubRequestError):
            await service.complete_link(
                user, state="wrong-state", code="second", cookie_value=second.cookie_value
            )
        assert "second" not in client.consumed
        await service.complete_link(
            user, state=client.started["state"], code="second", cookie_value=second.cookie_value
        )
        with pytest.raises(IcuHubRequestError):
            await service.complete_link(
                user, state=client.started["state"], code="second", cookie_value=second.cookie_value
            )
    finally:
        unregister()

    async with async_session_scope() as session:
        link = (await session.exec(select(IcuHubAccountLinkRecord))).one()
    assert link.grant_id == "grant-second"
    assert link.grant_generation == 2
    assert link.status == "active"
    assert invalidated == [IcuHubExecutionPrincipal(
        user_id="user-1", team_id="team-1", grant_id="grant-first", icuhub_subject="icuhub-user"
    )]
    assert not hasattr(link, "access_token")


@pytest.mark.asyncio
async def test_first_full_link_accepts_empty_grant_for_first_connection_creation(
    test_db, monkeypatch, tmp_path
) -> None:
    user = await _user()
    service, client = _service(monkeypatch, tmp_path)
    client.completions["first"] = IcuHubLinkCompletion(
        grant_id="grant-first",
        icuhub_subject="icuhub-user",
        tenant_id="tenant-1",
        scopes=[
            "offline_access",
            "connections:read",
            "connections:manage",
            "operations:execute",
            "actions:execute",
        ],
        connection_ids=[],
    )

    started = await service.start_link(user, authorization_mode="full")
    link = await service.complete_link(
        user, state=client.started["state"], code="first", cookie_value=started.cookie_value
    )

    assert link.status == "active"
    assert link.grant_id == "grant-first"
    assert link.grant_generation == 1


@pytest.mark.asyncio
async def test_full_reauthorization_rejects_and_revokes_a_different_subject(
    test_db, monkeypatch, tmp_path
) -> None:
    user = await _user()
    service, client = _service(monkeypatch, tmp_path)
    first = await service.start_link(user)
    await service.complete_link(
        user, state=client.started["state"], code="first", cookie_value=first.cookie_value
    )
    second = await service.start_link(user, authorization_mode="full")
    client.completions["second"] = IcuHubLinkCompletion(
        grant_id="grant-attacker",
        icuhub_subject="different-user",
        tenant_id="tenant-1",
        scopes=[
            "offline_access",
            "connections:read",
            "connections:manage",
            "operations:execute",
            "actions:execute",
        ],
        connection_ids=["connection-1"],
    )

    with pytest.raises(IcuHubRequestError) as error:
        await service.complete_link(
            user,
            state=client.started["state"],
            code="second",
            cookie_value=second.cookie_value,
        )

    assert error.value.code == "grant_identity_changed"
    assert client.revoked == ["grant-attacker"]
    snapshot = await service.status(user)
    assert snapshot.link is not None
    assert snapshot.link.grant_id == "grant-first"
    assert snapshot.link.icuhub_subject == "icuhub-user"


@pytest.mark.asyncio
async def test_link_cookie_cannot_be_used_by_another_real_user(
    test_db, monkeypatch, tmp_path
) -> None:
    user = await _user("owner")
    other = await _user("other")
    service, client = _service(monkeypatch, tmp_path)
    started = await service.start_link(user)

    with pytest.raises(IcuHubRequestError) as error:
        await service.complete_link(
            other, state=client.started["state"], code="code", cookie_value=started.cookie_value
        )
    assert error.value.code == "invalid_link_transaction"
    assert not client.consumed


@pytest.mark.asyncio
async def test_expired_transaction_is_rejected_before_code_exchange(
    test_db, monkeypatch, tmp_path
) -> None:
    user = await _user()
    service, client = _service(monkeypatch, tmp_path)
    started = await service.start_link(user)
    real_datetime = datetime

    class LaterDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return real_datetime.now(UTC) + timedelta(minutes=11)

    monkeypatch.setattr("aila.platform.services.icuhub.links.datetime", LaterDateTime)
    with pytest.raises(IcuHubRequestError) as error:
        await service.complete_link(
            user, state=client.started["state"], code="code", cookie_value=started.cookie_value
        )
    assert error.value.code == "link_transaction_expired"
    assert not client.consumed


@pytest.mark.asyncio
async def test_resync_persists_only_grant_and_nonsecret_metadata(
    test_db, monkeypatch, tmp_path
) -> None:
    user = await _user()
    service, client = _service(monkeypatch, tmp_path)
    started = await service.start_link(user)
    await service.complete_link(
        user, state=client.started["state"], code="first", cookie_value=started.cookie_value
    )

    snapshot = await service.resync(user)

    assert snapshot.link is not None and snapshot.link.last_verified_at is not None
    view = icuhub_router._snapshot_view(snapshot)
    assert view.grant_id == "grant-first"
    assert view.status == "active"
    assert len(snapshot.connections) == 1
    row = snapshot.connections[0]
    assert row.connection_id == "connection-1"
    assert row.status == "degraded"
    assert row.manifest_version == "1.4.0"
    assert row.health_status == "degraded"
    assert row.last_health_at == datetime(2026, 12, 30, 12, 0, tzinfo=UTC)
    connection_view = view.connections[0]
    assert connection_view.manifest_version == "1.4.0"
    assert connection_view.health_status == "degraded"
    assert connection_view.last_health_at == row.last_health_at
    assert not hasattr(connection_view, "enrollment_status")
    assert not hasattr(connection_view, "configured_secrets")
    assert not hasattr(row, "config")
    assert not hasattr(row, "credentials")
    assert not hasattr(row, "access_token")


@pytest.mark.asyncio
async def test_revoke_failure_is_not_reported_as_revoked_and_fails_local_access_closed(
    test_db, monkeypatch, tmp_path
) -> None:
    user = await _user()
    service, client = _service(monkeypatch, tmp_path)
    started = await service.start_link(user)
    await service.complete_link(
        user, state=client.started["state"], code="first", cookie_value=started.cookie_value
    )
    client.revoke_failure = IcuHubUnavailableError("down")

    with pytest.raises(IcuHubUnavailableError):
        await service.revoke(user)

    snapshot = await service.status(user)
    assert snapshot.link is not None
    assert snapshot.link.status == "reauthorization_required"
    assert snapshot.link.status_reason == "revocation_unconfirmed"
    assert snapshot.link.revoked_at is None
    assert icuhub_router._snapshot_view(snapshot).grant_id is None
    with pytest.raises(IcuHubGrantInactiveError):
        await resolve_icuhub_principal(user.id, team_id="team-1")


@pytest.mark.asyncio
async def test_get_link_exposes_service_url_only_when_configured() -> None:
    for configured in (True, False):
        snapshot = SimpleNamespace(configured=configured, link=None, connections=[])
        settings = _settings() if configured else IcuHubDeploymentSettings()

        class Service:
            async def status(self, _user):
                return snapshot

            async def settings(self, *, require_configured=False):
                assert require_configured is False
                return settings

        result = await icuhub_router.get_link(SimpleNamespace(), Service())  # type: ignore[arg-type]
        assert result.data.configured is configured
        assert result.data.service_url == ("https://icuhub.example.test" if configured else None)


@pytest.mark.asyncio
async def test_resync_link_preserves_the_configured_service_url() -> None:
    snapshot = SimpleNamespace(configured=True, link=None, connections=[])

    class Service:
        async def resync(self, _user):
            return snapshot

        async def settings(self, *, require_configured=False):
            assert require_configured is False
            return _settings()

    result = await icuhub_router.resync_link(SimpleNamespace(), Service())  # type: ignore[arg-type]

    assert result.data.service_url == "https://icuhub.example.test"


@pytest.mark.asyncio
async def test_browser_token_response_is_no_store_and_not_persisted(test_db, monkeypatch) -> None:
    user = await _user()
    client = _Client()
    service = SimpleNamespace(client=client)

    async def principal_resolver(*_args, **_kwargs):
        return IcuHubExecutionPrincipal(user.id, "team-1", "grant-1", "icuhub-user")

    monkeypatch.setattr(icuhub_router, "resolve_icuhub_principal", principal_resolver)
    response = Response()
    result = await icuhub_router.browser_token(
        IcuHubBrowserTokenRequest(scope="connections:read"),
        response,
        user,
        service,  # type: ignore[arg-type]
        AuthContext(
            user_id=user.id,
            role=user.role,
            auth_type="user",
            team_id="team-1",
            home_team_id="team-1",
        ),
    )

    assert response.headers["cache-control"] == "no-store, private"
    assert result.data.access_token == "browser-token-1"
    assert result.data.service_url == "https://icuhub.example.test"
    assert "grant-1" not in result.model_dump_json()
    assert set(IcuHubAccountLinkRecord.model_fields).isdisjoint(
        {"access_token", "refresh_token", "client_secret", "config", "secrets"}
    )


@pytest.mark.asyncio
async def test_browser_token_invalid_grant_exposes_persisted_recovery_state(
    test_db, monkeypatch, tmp_path
) -> None:
    class InactiveClient(_Client):
        async def issue_token(self, principal, audience, scope) -> IcuHubIssuedToken:
            raise IcuHubGrantInactiveError("invalid_grant")

        async def get_grant(self, grant_id: str) -> IcuHubGrantMetadata:
            raise AssertionError("inactive recovery must not require an upstream resync")

    user = await _user()
    client = InactiveClient()
    service, _ = _service(monkeypatch, tmp_path, client)
    started = await service.start_link(user)
    await service.complete_link(
        user, state=client.started["state"], code="first", cookie_value=started.cookie_value
    )
    auth = AuthContext(
        user_id=user.id,
        role=user.role,
        auth_type="user",
        team_id="team-1",
        home_team_id="team-1",
    )

    with pytest.raises(HTTPException) as error:
        await icuhub_router.browser_token(
            IcuHubBrowserTokenRequest(scope="connections:read"),
            Response(),
            user,
            service,
            auth,
        )

    assert error.value.status_code == 409
    assert error.value.detail == "ICUHUB reauthorization is required"
    account = await icuhub_router.get_link(user, service)
    assert account.data.status == "reauthorization_required"
    assert account.data.status_reason == "invalid_grant"
    assert account.data.grant_id is None
    assert account.data.connections == []

    # Inactive resync is an idempotent local recovery read, not another 409.
    resynced = await icuhub_router.resync_link(user, service)
    assert resynced.data.status == "reauthorization_required"
    assert resynced.data.status_reason == "invalid_grant"


@pytest.mark.asyncio
async def test_god_tier_selected_team_keeps_own_unscoped_personal_grant(
    test_db, monkeypatch, tmp_path
) -> None:
    selected = TeamRecord(name="Selected execution team")
    async with async_session_scope() as session:
        session.add(selected)
        await session.commit()
    admin = await _user("god-admin", team_id=None, role="admin")
    service, client = _service(monkeypatch, tmp_path)
    started = await service.start_link(admin)
    await service.complete_link(
        admin, state=client.started["state"], code="god", cookie_value=started.cookie_value
    )
    auth = AuthContext(
        user_id=admin.id,
        role="admin",
        auth_type="user",
        team_id=selected.id,
        home_team_id=None,
        is_platform_admin=True,
    )

    with team_context_scope(TeamContext(team_id=selected.id, is_admin=False)):
        loaded = await icuhub_router._real_user(auth)
        principal = await resolve_icuhub_principal(loaded.id, team_id=selected.id)
        snapshot = await service.status(loaded)
        result = await icuhub_router.browser_token(
            IcuHubBrowserTokenRequest(scope="connections:read"),
            Response(),
            loaded,
            service,
            auth,
        )
        resynced = await service.resync(loaded)

    assert principal.user_id == admin.id
    assert principal.grant_id == "grant-god"
    assert principal.team_id == selected.id
    assert snapshot.link is not None and snapshot.link.user_id == admin.id
    assert snapshot.link.team_id is None
    assert resynced.link is not None and resynced.link.user_id == admin.id
    assert result.data.access_token == "browser-token-1"

    foreign = await _user("foreign", team_id=selected.id)
    with team_context_scope(TeamContext(team_id=selected.id, is_admin=False)):
        foreign_snapshot = await service.status(foreign)
        with pytest.raises(IcuHubGrantNotFoundError):
            await service.resync(foreign)
        await service.revoke(foreign)
        assert client.revoked == []
        await service.revoke(loaded)
    assert foreign_snapshot.link is None
    assert client.revoked == ["grant-god"]


@pytest.mark.asyncio
async def test_execution_team_does_not_change_grant_owner_or_allow_explicit_substitution(
    test_db, monkeypatch, tmp_path
) -> None:
    first = await _user("first", team_id="home-a")
    second = await _user("second", team_id="home-b")
    first_service, first_client = _service(monkeypatch, tmp_path)
    started = await first_service.start_link(first)
    await first_service.complete_link(
        first,
        state=first_client.started["state"],
        code="first",
        cookie_value=started.cookie_value,
    )
    second_service, second_client = _service(monkeypatch, tmp_path)
    started = await second_service.start_link(second)
    await second_service.complete_link(
        second,
        state=second_client.started["state"],
        code="second",
        cookie_value=started.cookie_value,
    )

    own = await resolve_icuhub_principal(first.id, team_id="authorized-execution-team")
    with pytest.raises(IcuHubGrantNotFoundError):
        await resolve_icuhub_principal(first.id, grant_id="grant-second")
    with pytest.raises(IcuHubGrantNotFoundError):
        await resolve_icuhub_principal(second.id, grant_id="grant-first")

    assert own.grant_id == "grant-first"
    assert own.user_id == first.id
    assert own.team_id == "authorized-execution-team"


@pytest.mark.asyncio
async def test_start_link_route_defaults_to_full_and_retains_explicit_bootstrap(
    test_db, monkeypatch, tmp_path
) -> None:
    user = await _user()
    service, client = _service(monkeypatch, tmp_path)

    await icuhub_router.start_link(
        response=Response(), body=None, user=user, service=service
    )
    assert client.started["authorization_mode"] == "full"

    await icuhub_router.start_link(
        response=Response(),
        body=IcuHubLinkStartRequest(authorization_mode="bootstrap"),
        user=user,
        service=service,
    )
    assert client.started["authorization_mode"] == "bootstrap"


def test_link_api_requests_have_no_vendor_secret_or_callback_override_fields() -> None:
    assert set(IcuHubBrowserTokenRequest.model_fields) == {"scope"}
    assert set(IcuHubLinkStartRequest.model_fields) == {"authorization_mode"}
    assert IcuHubLinkStartRequest().authorization_mode == "full"
    assert IcuHubLinkStartRequest(authorization_mode="bootstrap").authorization_mode == "bootstrap"
    assert set(IcuHubLinkStartResponse.model_fields) == {"authorization_url", "expires_at"}


@pytest.mark.asyncio
async def test_revoked_row_retries_failed_cleanup_without_repeating_upstream(
    test_db, monkeypatch, tmp_path
) -> None:
    user = await _user()
    service, client = _service(monkeypatch, tmp_path)
    started = await service.start_link(user)
    await service.complete_link(
        user, state=client.started["state"], code="first", cookie_value=started.cookie_value
    )
    cleanup_calls = 0

    async def flaky_cleanup(_principal: IcuHubExecutionPrincipal) -> None:
        nonlocal cleanup_calls
        cleanup_calls += 1
        if cleanup_calls == 1:
            raise OSError("session close failed")

    unregister = await register_icuhub_invalidation_listener(flaky_cleanup)
    try:
        with pytest.raises(IcuHubInvalidationError):
            await service.revoke(user)
        snapshot = await service.status(user)
        assert snapshot.link is not None and snapshot.link.status == "revoked"

        await service.revoke(user)
    finally:
        unregister()

    assert cleanup_calls == 2
    assert client.revoked == ["grant-first"]


@pytest.mark.asyncio
async def test_relink_cleanup_failure_cannot_invert_committed_success(
    test_db, monkeypatch, tmp_path
) -> None:
    user = await _user()
    service, client = _service(monkeypatch, tmp_path)
    first = await service.start_link(user)
    await service.complete_link(
        user, state=client.started["state"], code="first", cookie_value=first.cookie_value
    )

    async def failed_old_grant_cleanup(_principal: IcuHubExecutionPrincipal) -> None:
        raise OSError("old session close failed")

    unregister = await register_icuhub_invalidation_listener(failed_old_grant_cleanup)
    try:
        second = await service.start_link(user, authorization_mode="full")
        linked = await service.complete_link(
            user,
            state=client.started["state"],
            code="second",
            cookie_value=second.cookie_value,
        )
    finally:
        unregister()

    assert linked.grant_id == "grant-second"
    assert linked.status == "active"
    assert service.return_url(_settings(), "linked").endswith("icuhub=linked")


@pytest.mark.asyncio
async def test_inactive_transition_is_exact_and_does_not_deactivate_superseding_grant(
    test_db, monkeypatch, tmp_path
) -> None:
    user = await _user()
    service, client = _service(monkeypatch, tmp_path)
    first = await service.start_link(user)
    await service.complete_link(
        user, state=client.started["state"], code="first", cookie_value=first.cookie_value
    )
    second = await service.start_link(user, authorization_mode="full")
    await service.complete_link(
        user, state=client.started["state"], code="second", cookie_value=second.cookie_value
    )
    invalidated: list[IcuHubExecutionPrincipal] = []

    async def invalidate(principal: IcuHubExecutionPrincipal) -> None:
        invalidated.append(principal)

    unregister = await register_icuhub_invalidation_listener(invalidate)
    try:
        await service.mark_grant_inactive(
            user, grant_id="grant-first", reason="grant_revoked"
        )
        current = await service.status(user)
        assert current.link is not None and current.link.status == "active"
        assert invalidated == []

        await service.mark_grant_inactive(
            user, grant_id="grant-second", reason="grant_disabled"
        )
        await service.mark_grant_inactive(
            user, grant_id="grant-second", reason="grant_disabled"
        )
    finally:
        unregister()

    inactive = await service.status(user)
    assert inactive.link is not None
    assert inactive.link.status == "reauthorization_required"
    assert inactive.link.status_reason == "grant_disabled"
    assert inactive.connections == []
    assert [item.grant_id for item in invalidated] == ["grant-second", "grant-second"]
    with pytest.raises(IcuHubGrantInactiveError):
        await resolve_icuhub_principal(user.id, team_id="team-1", grant_id="grant-second")


@pytest.mark.asyncio
async def test_resync_persists_upstream_inactive_before_returning_error(
    test_db, monkeypatch, tmp_path
) -> None:
    class InactiveGrantClient(_Client):
        async def get_grant(self, grant_id: str) -> IcuHubGrantMetadata:
            raise IcuHubGrantInactiveError("grant_disabled")

    user = await _user()
    client = InactiveGrantClient()
    service, _ = _service(monkeypatch, tmp_path, client)
    started = await service.start_link(user)
    await service.complete_link(
        user, state=client.started["state"], code="first", cookie_value=started.cookie_value
    )
    invalidated: list[IcuHubExecutionPrincipal] = []

    async def invalidate(principal: IcuHubExecutionPrincipal) -> None:
        invalidated.append(principal)

    unregister = await register_icuhub_invalidation_listener(invalidate)
    try:
        with pytest.raises(IcuHubGrantInactiveError):
            await service.resync(user)
    finally:
        unregister()

    snapshot = await service.status(user)
    assert snapshot.link is not None
    assert snapshot.link.status == "reauthorization_required"
    assert snapshot.link.status_reason == "grant_disabled"
    assert snapshot.connections == []
    assert [item.grant_id for item in invalidated] == ["grant-first"]


@pytest.mark.asyncio
async def test_token_broker_marks_rejected_exact_grant_inactive(
    test_db, monkeypatch, tmp_path
) -> None:
    class InactiveClient(_Client):
        async def issue_token(self, principal, audience, scope) -> IcuHubIssuedToken:
            raise IcuHubGrantInactiveError("grant_revoked")

    user = await _user()
    client = InactiveClient()
    service, _ = _service(monkeypatch, tmp_path, client)
    started = await service.start_link(user)
    await service.complete_link(
        user, state=client.started["state"], code="first", cookie_value=started.cookie_value
    )
    principal = await resolve_icuhub_principal(user.id, team_id="team-1")
    invalidated: list[IcuHubExecutionPrincipal] = []

    async def invalidate(item: IcuHubExecutionPrincipal) -> None:
        invalidated.append(item)

    unregister = await register_icuhub_invalidation_listener(invalidate)
    try:
        with pytest.raises(IcuHubGrantInactiveError):
            await IcuHubTokenBroker(client).issue(
                principal, "icuhub-mcp", "operations:execute"
            )
    finally:
        unregister()

    snapshot = await service.status(user)
    assert snapshot.link is not None
    assert snapshot.link.status == "reauthorization_required"
    assert snapshot.link.status_reason == "grant_revoked"
    assert invalidated == [principal]


def test_router_has_no_generic_upstream_proxy() -> None:
    for route in icuhub_router.router.routes:
        path = route.path
        assert "{path:" not in path
        assert "proxy" not in path
        assert "upstream" not in path


def test_application_registers_each_icuhub_method_and_path_exactly_once() -> None:
    app = create_app()
    registrations = Counter(
        (method, route.path)
        for route in app.routes
        for method in getattr(route, "methods", set())
        if route.path.startswith(("/me/integrations/icuhub", "/admin/integrations/icuhub"))
        or route.path == "/me/team-scopes"
    )
    expected = {
        (method, route.path)
        for route in icuhub_router.router.routes
        for method in route.methods
    }

    assert set(registrations) == expected
    assert all(registrations[key] == 1 for key in expected)


@pytest.mark.asyncio
async def test_icuhub_admin_requirement_uses_team_scope_language() -> None:
    with pytest.raises(HTTPException) as excinfo:
        await icuhub_router._god_tier_user(SimpleNamespace(role="admin", team_id="team-a"))

    assert excinfo.value.status_code == 403
    assert excinfo.value.detail == "A platform administrator without a team scope is required"
