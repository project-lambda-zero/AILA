from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import threading
import zipfile
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from aila.platform.services.icuhub import (
    IcuHubClient,
    IcuHubDeploymentSettings,
    IcuHubExecutionPrincipal,
    IcuHubTokenBroker,
    IcuHubUnavailableError,
)
from aila.platform.services.icuhub import tokens as tokens_module
from aila.platform.services.icuhub.models import IcuHubIssuedToken
from aila.platform.services.icuhub.tokens import ICUHUB_INVALIDATION_CHANNEL


def _settings() -> IcuHubDeploymentSettings:
    return IcuHubDeploymentSettings(
        base_url="https://icuhub.example.test",
        client_id="aila",
        client_secret_ref="secret-record-id",
        callback_url="https://aila.example.test/me/integrations/icuhub/callback",
        link_return_url="https://aila.example.test/settings",
    )


def _principal() -> IcuHubExecutionPrincipal:
    return IcuHubExecutionPrincipal(
        user_id="aila-user", team_id="team-1", grant_id="grant-1", icuhub_subject="icuhub-user"
    )


def _wire(
    monkeypatch: pytest.MonkeyPatch,
    transport: httpx.AsyncBaseTransport,
    *,
    settings: IcuHubDeploymentSettings | None = None,
    client_secret: str = "aila-client-credential",
) -> IcuHubClient:
    async def settings_loader(*_args, **_kwargs):
        return settings or _settings()

    async def secret_loader(*_args, **_kwargs):
        return client_secret

    monkeypatch.setattr("aila.platform.services.icuhub.client.load_deployment_settings", settings_loader)
    monkeypatch.setattr(
        "aila.platform.services.icuhub.client.resolve_deployment_client_secret", secret_loader
    )
    return IcuHubClient(transport=transport)


def _token_response(**overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "access_token": "initial-short-lived-token",
        "token_type": "Bearer",
        "expires_in": 300,
        "audience": "icuhub-api",
        "grant_id": "grant-new",
        "sub": "icuhub-user",
        "tenant_id": "tenant-1",
        "connection_ids": [],
        "scope": "offline_access connections:read connections:manage",
    }
    payload.update(overrides)
    return payload


@pytest.mark.asyncio
async def test_authorization_binds_mode_scopes_callback_state_nonce_and_s256(monkeypatch) -> None:
    client = _wire(monkeypatch, httpx.MockTransport(lambda _request: httpx.Response(500)))
    challenge = base64.urlsafe_b64encode(b"challenge").rstrip(b"=").decode()

    bootstrap = await client.start_authorization(
        authorization_mode="bootstrap",
        state="state",
        nonce="nonce",
        code_challenge=challenge,
    )
    full = await client.start_authorization(
        authorization_mode="full",
        state="state",
        nonce="nonce",
        code_challenge=challenge,
    )

    url = urlsplit(bootstrap.authorization_url)
    query = parse_qs(url.query)
    assert url.path == "/oauth/authorize"
    assert query["redirect_uri"] == [_settings().callback_url]
    assert query["state"] == ["state"]
    assert query["nonce"] == ["nonce"]
    assert query["code_challenge"] == [challenge]
    assert query["code_challenge_method"] == ["S256"]
    assert query["authorization_mode"] == ["bootstrap"]
    assert query["scope"] == ["offline_access connections:read connections:manage"]
    full_query = parse_qs(urlsplit(full.authorization_url).query)
    assert "authorization_mode" not in full_query
    assert full_query["scope"] == [
        "offline_access connections:read connections:manage operations:execute actions:execute"
    ]


@pytest.mark.asyncio
async def test_code_exchange_uses_wire_contract_and_discards_initial_access_token(monkeypatch) -> None:
    seen: dict[str, list[str]] = {}
    authorization_headers: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/oauth/token"
        assert request.headers["content-type"] == "application/x-www-form-urlencoded"
        seen.update(parse_qs(request.content.decode(), keep_blank_values=True))
        authorization_headers.append(request.headers["authorization"])
        return httpx.Response(200, json=_token_response())

    settings = _settings().model_copy(update={"client_id": "aila client:+"})
    client = _wire(
        monkeypatch,
        httpx.MockTransport(handler),
        settings=settings,
        client_secret="s e:c&=+%",
    )
    result = await client.exchange_authorization_code(
        authorization_mode="bootstrap", code="one-time-code", code_verifier="verifier"
    )

    assert result.grant_id == "grant-new"
    assert result.tenant_id == "tenant-1"
    assert result.connection_ids == []
    assert not hasattr(result, "access_token")
    assert "refresh_token" not in result.model_dump()
    assert seen == {
        "grant_type": ["authorization_code"],
        "code": ["one-time-code"],
        "redirect_uri": [_settings().callback_url],
        "code_verifier": ["verifier"],
        "audience": ["icuhub-api"],
    }
    expected_basic = base64.b64encode(
        b"aila+client%3A%2B:s+e%3Ac%26%3D%2B%25"
    ).decode("ascii")
    assert authorization_headers == ["Basic " + expected_basic]


@pytest.mark.asyncio
async def test_full_code_exchange_requires_execution_scopes_and_selected_connections(monkeypatch) -> None:
    full_scope = "offline_access connections:read connections:manage operations:execute actions:execute"
    client = _wire(
        monkeypatch,
        httpx.MockTransport(lambda _request: httpx.Response(
            200,
            json=_token_response(scope=full_scope, connection_ids=["connection-1"]),
        )),
    )

    result = await client.exchange_authorization_code(
        authorization_mode="full", code="one-time-code", code_verifier="verifier"
    )

    assert result.scopes == full_scope.split()
    assert result.connection_ids == ["connection-1"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("authorization_mode", "response"),
    [
        ("bootstrap", _token_response(connection_ids=["connection-1"])),
        ("bootstrap", _token_response(
            scope="offline_access connections:read connections:manage operations:execute"
        )),
        ("bootstrap", _token_response(audience="icuhub-mcp")),
        ("bootstrap", _token_response(tenant_id="")),
        ("full", _token_response(
            scope="offline_access connections:read connections:manage operations:execute actions:execute"
        )),
        ("full", _token_response(
            scope="offline_access connections:read connections:manage",
            connection_ids=["connection-1"],
        )),
        ("full", _token_response(
            scope="offline_access connections:read connections:manage operations:execute actions:execute",
            connection_ids=["connection-1", "connection-1"],
        )),
    ],
)
async def test_code_exchange_rejects_conflicting_or_invalid_grant_metadata(
    monkeypatch, authorization_mode, response
) -> None:
    client = _wire(
        monkeypatch,
        httpx.MockTransport(lambda _request: httpx.Response(200, json=response)),
    )

    with pytest.raises(IcuHubUnavailableError):
        await client.exchange_authorization_code(
            authorization_mode=authorization_mode,
            code="one-time-code",
            code_verifier="verifier",
        )


@pytest.mark.asyncio
async def test_broker_mints_fresh_purpose_bound_token_per_request(monkeypatch) -> None:
    calls: list[dict[str, object]] = []
    counter = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal counter
        counter += 1
        assert request.headers["content-type"] == "application/x-www-form-urlencoded"
        body = {key: values[0] for key, values in parse_qs(request.content.decode()).items()}
        calls.append(body)
        return httpx.Response(
            200,
            json=_token_response(
                access_token=f"token-{counter}",
                audience="icuhub-mcp",
                grant_id="grant-1",
                scope=body["scope"],
                connection_ids=["connection-1"],
            ),
        )

    broker = IcuHubTokenBroker(_wire(monkeypatch, httpx.MockTransport(handler)))
    first = await broker.issue(_principal(), "icuhub-mcp", "operations:execute actions:execute")
    second = await broker.issue(_principal(), "icuhub-mcp", "operations:execute actions:execute")

    assert first.access_token == "token-1"
    assert second.access_token == "token-2"
    assert calls == [
        {"grant_id": "grant-1", "audience": "icuhub-mcp", "scope": "operations:execute actions:execute"},
        {"grant_id": "grant-1", "audience": "icuhub-mcp", "scope": "operations:execute actions:execute"},
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("missing_field", ["audience", "tenant_id", "connection_ids"])
async def test_renewal_requires_actual_token_response_fields(monkeypatch, missing_field) -> None:
    response = _token_response(
        audience="icuhub-mcp",
        grant_id="grant-1",
        scope="operations:execute",
        connection_ids=["connection-1"],
    )
    response.pop(missing_field)
    client = _wire(
        monkeypatch,
        httpx.MockTransport(lambda _request: httpx.Response(200, json=response)),
    )

    with pytest.raises(IcuHubUnavailableError):
        await client.issue_token(_principal(), "icuhub-mcp", "operations:execute")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "overrides",
    [
        {"audience": "icuhub-api"},
        {"tenant_id": ""},
        {"connection_ids": []},
        {"connection_ids": ["connection-1", "connection-1"]},
    ],
)
async def test_renewal_rejects_invalid_audience_tenant_or_execution_selection(
    monkeypatch, overrides
) -> None:
    response = _token_response(
        audience="icuhub-mcp",
        grant_id="grant-1",
        scope="operations:execute",
        connection_ids=["connection-1"],
    )
    response.update(overrides)
    client = _wire(
        monkeypatch,
        httpx.MockTransport(lambda _request: httpx.Response(200, json=response)),
    )

    with pytest.raises(IcuHubUnavailableError):
        await client.issue_token(_principal(), "icuhub-mcp", "operations:execute")


@pytest.mark.asyncio
async def test_source_archive_is_binary_bounded_and_digest_checked(monkeypatch) -> None:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("README.md", "source")
    content = buffer.getvalue()
    digest = hashlib.sha256(content).hexdigest()
    paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        paths.append(request.url.path)
        if request.url.path == "/v1/consumer/token":
            return httpx.Response(200, json=_token_response(
                access_token="source-token",
                expires_in=60,
                grant_id="grant-1",
                scope="operations:execute",
                connection_ids=["connection-1"],
            ))
        assert request.headers["authorization"] == "Bearer source-token"
        assert json.loads(request.content) == {"repository": "org/repo", "ref": "main"}
        return httpx.Response(
            200,
            content=content,
            headers={
                "content-type": "application/zip",
                "x-icuhub-resolved-ref": "a" * 40,
                "x-icuhub-repository": "org/repo",
                "x-icuhub-sha256": digest,
            },
        )

    client = _wire(monkeypatch, httpx.MockTransport(handler))
    archive = await client.source_archive(
        _principal(), "connection-1", repository="org/repo", ref="main"
    )

    assert archive.content == content
    assert archive.sha256 == digest
    assert "content" not in repr(archive)
    assert paths == ["/v1/consumer/token", "/v1/connections/connection-1/source-archive"]


class _FakeClient:
    def __init__(self) -> None:
        self.counter = 0

    async def issue_token(self, principal, audience, scope) -> IcuHubIssuedToken:
        self.counter += 1
        return IcuHubIssuedToken(
            access_token=f"fresh-{self.counter}",
            expires_at=datetime.now(UTC) + timedelta(minutes=1),
            expires_in=60,
            scope=scope,
            grant_id=principal.grant_id,
            subject=principal.icuhub_subject,
        )


@pytest.mark.asyncio
async def test_broker_has_no_cache_entry_to_reuse() -> None:
    client = _FakeClient()
    broker = IcuHubTokenBroker(client)  # type: ignore[arg-type]

    first = await broker.issue(_principal(), "icuhub-api", "connections:read")
    second = await broker.issue(_principal(), "icuhub-api", "connections:read")

    assert first.access_token != second.access_token
    assert client.counter == 2


@pytest.mark.asyncio
async def test_invalidation_reaches_same_listener_on_each_local_loop(monkeypatch) -> None:
    monkeypatch.setattr(tokens_module, "pool_available", lambda: False)
    seen_loops: list[object] = []

    async def listener(_principal: IcuHubExecutionPrincipal) -> None:
        seen_loops.append(asyncio.get_running_loop())

    current_loop = asyncio.get_running_loop()
    other_loop = asyncio.new_event_loop()
    ready = threading.Event()

    def run_other_loop() -> None:
        asyncio.set_event_loop(other_loop)
        other_loop.call_soon(ready.set)
        other_loop.run_forever()

    thread = threading.Thread(target=run_other_loop, daemon=True)
    thread.start()
    assert ready.wait(timeout=5)
    unregister_current = await tokens_module.icuhub_invalidations.register(listener)
    unregister_other = None
    try:
        unregister_other = await asyncio.wrap_future(
            asyncio.run_coroutine_threadsafe(
                tokens_module.icuhub_invalidations.register(listener), other_loop
                )
            )

        await tokens_module.icuhub_invalidations.invalidate(_principal())
    finally:
        unregister_current()
        if unregister_other is not None:
            unregister_other()
        other_loop.call_soon_threadsafe(other_loop.stop)
        thread.join(timeout=5)
        other_loop.close()

    assert len(seen_loops) == 2
    assert current_loop in seen_loops
    assert other_loop in seen_loops


@pytest.mark.asyncio
async def test_invalidation_publishes_only_exact_principal_after_local_cleanup(
    monkeypatch,
) -> None:
    class Redis:
        def __init__(self) -> None:
            self.published: list[tuple[str, str]] = []

        async def publish(self, channel: str, payload: str) -> None:
            self.published.append((channel, payload))

    redis = Redis()

    @asynccontextmanager
    async def redis_context():
        yield redis

    monkeypatch.setattr(tokens_module, "pool_available", lambda: True)
    monkeypatch.setattr(tokens_module, "get_redis", redis_context)
    local: list[IcuHubExecutionPrincipal] = []

    async def listener(principal: IcuHubExecutionPrincipal) -> None:
        local.append(principal)

    unregister = await tokens_module.icuhub_invalidations.register(listener)
    try:
        await tokens_module.icuhub_invalidations.invalidate(_principal())
    finally:
        unregister()

    assert local == [_principal()]
    assert len(redis.published) == 1
    channel, payload = redis.published[0]
    assert channel == ICUHUB_INVALIDATION_CHANNEL
    message = json.loads(payload)
    assert message["principal"] == {
        "user_id": "aila-user",
        "team_id": "team-1",
        "grant_id": "grant-1",
        "icuhub_subject": "icuhub-user",
    }
    assert set(message) == {"version", "origin", "principal"}


@pytest.mark.asyncio
async def test_peer_notification_runs_registered_local_cleanup(monkeypatch) -> None:
    payload = json.dumps({
        "version": 1,
        "origin": "another-process",
        "principal": {
            "user_id": "aila-user",
            "team_id": "team-1",
            "grant_id": "grant-1",
            "icuhub_subject": "icuhub-user",
        },
    })

    class PubSub:
        closed = False

        async def subscribe(self, channel: str) -> None:
            assert channel == ICUHUB_INVALIDATION_CHANNEL

        async def listen(self):
            yield {"type": "message", "data": payload}

        async def aclose(self) -> None:
            self.closed = True

    pubsub = PubSub()

    class Redis:
        def pubsub(self, *, ignore_subscribe_messages: bool) -> PubSub:
            assert ignore_subscribe_messages
            return pubsub

    @asynccontextmanager
    async def redis_context():
        yield Redis()

    monkeypatch.setattr(tokens_module, "get_redis", redis_context)
    received: list[IcuHubExecutionPrincipal] = []

    async def listener(principal: IcuHubExecutionPrincipal) -> None:
        received.append(principal)

    unregister = await tokens_module.icuhub_invalidations.register(listener)
    try:
        await tokens_module.icuhub_invalidations.listen()
    finally:
        unregister()

    assert received == [_principal()]
    assert pubsub.closed
