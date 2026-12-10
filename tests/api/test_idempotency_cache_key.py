"""IdempotencyMiddleware namespaces its Redis cache key by the caller's
credential so a replayed Idempotency-Key cannot read another tenant's
cached response (issue #57)."""
from __future__ import annotations

import json
from contextlib import asynccontextmanager
from types import SimpleNamespace

import pytest
from starlette.requests import Request
from starlette.responses import StreamingResponse

from aila.api.middleware import idempotency
from aila.api.middleware.idempotency import (
    _IDEMPOTENCY_PREFIX,
    IdempotencyMiddleware,
    _derive_cache_key,
    _is_idempotency_exempt,
    _legacy_cache_key,
)

PENTEST_EXEMPT_PATHS = (
    "/pentest/live/campaigns",
    "/pentest/live/templates/{template_id}/campaigns",
)


@pytest.fixture
def declared_pentest_exempt_paths(monkeypatch: pytest.MonkeyPatch) -> None:
    """Stand in for module discovery with the pentest declarations only."""
    monkeypatch.setattr(
        "aila.api.middleware.idempotency.declared_idempotency_exempt_post_paths",
        lambda: PENTEST_EXEMPT_PATHS,
    )
    idempotency._idempotency_exempt_patterns.cache_clear()
    yield
    idempotency._idempotency_exempt_patterns.cache_clear()


@pytest.mark.parametrize(
    "path",
    [
        "/pentest/live/campaigns",
        "/pentest/live/templates/tpl-1/campaigns",
    ],
)
def test_declared_exempt_paths_match(declared_pentest_exempt_paths: None, path: str) -> None:
    assert _is_idempotency_exempt(path)


@pytest.mark.parametrize(
    "path",
    [
        "/pentest/live/campaigns/extra",
        "/pentest/live/templates/tpl-1/campaigns/extra",
        "/pentest/live/templates/a/b/campaigns",
        "/vr/projects",
    ],
)
def test_undeclared_or_deeper_paths_are_not_exempt(declared_pentest_exempt_paths: None, path: str) -> None:
    assert not _is_idempotency_exempt(path)


def test_cross_identity_keys_differ() -> None:
    a = _derive_cache_key("k1", "user:user-a")
    b = _derive_cache_key("k1", "user:user-b")
    assert a != b, "the same key from different authenticated identities must not collide"


def test_same_identity_same_key_replays() -> None:
    assert _derive_cache_key("k1", "user:user-a") == _derive_cache_key("k1", "user:user-a")


def test_distinct_keys_within_identity() -> None:
    assert _derive_cache_key("k1", "api_key:key-a") != _derive_cache_key("k2", "api_key:key-a")


def test_identity_is_not_embedded() -> None:
    key = _derive_cache_key("k1", "user:private-user-id")
    assert "private-user-id" not in key
    assert key.startswith(_IDEMPOTENCY_PREFIX)


@pytest.mark.asyncio
async def test_live_campaign_create_uses_route_fingerprint_not_response_cache(
    declared_pentest_exempt_paths: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    middleware = IdempotencyMiddleware(app=None)
    request = SimpleNamespace(method="POST", url=SimpleNamespace(path="/pentest/live/campaigns"))
    expected = object()

    def fail_if_redis_is_checked() -> None:
        raise AssertionError("Live route idempotency must run before the generic Redis cache")

    async def call_next(received: object) -> object:
        assert received is request
        return expected

    monkeypatch.setattr("aila.api.middleware.idempotency.pool_available", fail_if_redis_is_checked)
    assert await middleware.dispatch(request, call_next) is expected


class _Redis:
    def __init__(self) -> None:
        self.values: dict[str, str] = {}

    async def get(self, key: str) -> str | None:
        return self.values.get(key)

    async def setex(self, key: str, _ttl: int, value: str) -> None:
        self.values[key] = value

    async def delete(self, key: str) -> None:
        self.values.pop(key, None)

    async def scan_iter(self, *, match: str, count: int):
        del count
        suffix = match.rsplit(":", 1)[-1]
        for key in list(self.values):
            if key.endswith(":" + suffix):
                yield key


def _request(path: str, body: bytes, *, credential: str = "alice-old") -> Request:
    headers = [
        (b"authorization", f"Bearer {credential}".encode()),
        (b"idempotency-key", b"same-key"),
        (b"content-type", b"application/json"),
        (b"host", b"testserver"),
    ]

    async def receive() -> dict[str, object]:
        return {"type": "http.request", "body": body, "more_body": False}

    return Request(
        {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": path,
            "raw_path": path.encode(),
            "query_string": b"",
            "root_path": "",
            "headers": headers,
            "client": ("testclient", 123),
            "server": ("testserver", 80),
        },
        receive,
    )


def _redis_backend(monkeypatch: pytest.MonkeyPatch, store: _Redis) -> None:
    @asynccontextmanager
    async def redis_context():
        yield store

    monkeypatch.setattr(idempotency, "pool_available", lambda: True)
    monkeypatch.setattr(idempotency, "get_redis", redis_context)

    async def authenticate(credentials) -> SimpleNamespace:
        credential = credentials.credentials
        if credential.startswith("alice-"):
            return SimpleNamespace(auth_type="user", user_id="user-alice")
        if credential.startswith("bob-"):
            return SimpleNamespace(auth_type="user", user_id="user-bob")
        return SimpleNamespace(auth_type="user", user_id=credential)

    monkeypatch.setattr(idempotency, "require_user_or_api_key", authenticate)


async def _response_body(response) -> bytes:
    if hasattr(response, "body"):
        return response.body
    chunks = []
    async for chunk in response.body_iterator:
        chunks.append(chunk.encode() if isinstance(chunk, str) else chunk)
    return b"".join(chunks)


@pytest.mark.asyncio
async def test_browser_token_is_always_fresh_and_never_stored(monkeypatch: pytest.MonkeyPatch) -> None:
    store = _Redis()
    credential = "Bearer alice-old"
    legacy_key = _legacy_cache_key("same-key", credential)
    store.values[legacy_key] = json.dumps({
        "status_code": 200,
        "body": json.dumps({"data": {"access_token": "stale-token"}}),
        "content_type": "application/json",
    })
    store.values[_legacy_cache_key("same-key", "Bearer alice-previous")] = json.dumps({
        "status_code": 200,
        "body": json.dumps({"data": {"access_token": "older-stale-token"}}),
        "content_type": "application/json",
    })
    _redis_backend(monkeypatch, store)
    middleware = IdempotencyMiddleware(app=None)
    calls = 0

    async def issue(request: Request) -> StreamingResponse:
        nonlocal calls
        calls += 1
        body = json.dumps({
            "data": {
                "access_token": f"fresh-token-{calls}",
                "scope": json.loads(await request.body())["scope"],
            }
        }).encode()
        return StreamingResponse(
            iter([body]),
            media_type="application/json",
            headers={"Cache-Control": "no-store, private", "Pragma": "no-cache"},
        )

    path = "/me/integrations/icuhub/browser-token"
    first = await middleware.dispatch(_request(path, b'{"scope":"connections.read"}'), issue)
    second = await middleware.dispatch(
        _request(path, b'{"scope":"operations.execute"}', credential="alice-new"), issue
    )

    assert json.loads(await _response_body(first))["data"]["access_token"] == "fresh-token-1"
    assert json.loads(await _response_body(second))["data"]["access_token"] == "fresh-token-2"
    assert calls == 2
    assert first.headers["cache-control"] == "no-store, private"
    assert second.headers["cache-control"] == "no-store, private"
    assert "x-idempotency-replayed" not in second.headers
    assert store.values == {}
    assert "fresh-token" not in repr(store.values)


@pytest.mark.asyncio
async def test_no_store_response_is_not_cached_or_replayed(monkeypatch: pytest.MonkeyPatch) -> None:
    store = _Redis()
    _redis_backend(monkeypatch, store)
    middleware = IdempotencyMiddleware(app=None)
    calls = 0

    async def handler(_request: Request) -> StreamingResponse:
        nonlocal calls
        calls += 1
        return StreamingResponse(
            iter([json.dumps({"call": calls}).encode()]),
            media_type="application/json",
            headers={"Cache-Control": "private, no-store"},
        )

    request = _request("/targets", b'{"name":"one"}')
    first = await middleware.dispatch(request, handler)
    second = await middleware.dispatch(_request("/targets", b'{"name":"one"}'), handler)

    assert calls == 2
    assert json.loads(await _response_body(second)) == {"call": 2}
    assert second.headers["cache-control"] == "private, no-store"
    assert "x-idempotency-replayed" not in second.headers
    assert store.values == {}


@pytest.mark.asyncio
async def test_token_payload_without_no_store_is_still_not_cached(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = _Redis()
    _redis_backend(monkeypatch, store)
    middleware = IdempotencyMiddleware(app=None)
    calls = 0

    async def handler(_request: Request) -> StreamingResponse:
        nonlocal calls
        calls += 1
        return StreamingResponse(
            iter([json.dumps({"access_token": f"token-{calls}"}).encode()]),
            media_type="application/json",
        )

    first = await middleware.dispatch(_request("/token-without-policy", b"{}"), handler)
    second = await middleware.dispatch(_request("/token-without-policy", b"{}"), handler)

    assert json.loads(await _response_body(first))["access_token"] == "token-1"
    assert json.loads(await _response_body(second))["access_token"] == "token-2"
    assert calls == 2
    assert store.values == {}


@pytest.mark.asyncio
async def test_replay_is_bound_to_route_body_and_stable_user(monkeypatch: pytest.MonkeyPatch) -> None:
    store = _Redis()
    _redis_backend(monkeypatch, store)
    middleware = IdempotencyMiddleware(app=None)
    calls = 0

    async def handler(request: Request) -> StreamingResponse:
        nonlocal calls
        calls += 1
        received = await request.body()
        return StreamingResponse(
            iter([json.dumps({"call": calls, "body": json.loads(received)}).encode()]),
            media_type="application/json",
        )

    first = await middleware.dispatch(
        _request("/targets/", b'{"name":"one","team":1}'), handler
    )
    # Refreshing the bearer token and changing JSON formatting/key order does
    # not change the authenticated request's idempotent meaning.
    replay = await middleware.dispatch(
        _request("/targets", b'{ "team": 1, "name": "one" }', credential="alice-new"),
        handler,
    )
    assert await _response_body(first) == await _response_body(replay)
    assert replay.headers["x-idempotency-replayed"] == "true"
    assert calls == 1

    changed_body = await middleware.dispatch(
        _request("/targets", b'{"name":"two","team":1}', credential="alice-new"), handler
    )
    changed_route = await middleware.dispatch(
        _request("/other-targets", b'{"name":"one","team":1}'), handler
    )
    assert changed_body.status_code == 409
    assert changed_route.status_code == 409
    assert calls == 1

    other_user = await middleware.dispatch(
        _request("/targets", b'{"name":"one","team":1}', credential="bob-old"), handler
    )
    assert other_user.status_code == 200
    assert "x-idempotency-replayed" not in other_user.headers
    assert calls == 2
    assert len(store.values) == 2
