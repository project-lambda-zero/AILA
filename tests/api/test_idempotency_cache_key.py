"""IdempotencyMiddleware namespaces its Redis cache key by the caller's
credential so a replayed Idempotency-Key cannot read another tenant's
cached response (issue #57)."""
from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager
from types import SimpleNamespace

import pytest
from starlette.requests import Request
from starlette.responses import Response, StreamingResponse

from aila.api.auth import AuthContext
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

    async def set(
        self,
        key: str,
        value: str,
        *,
        ex: int | None = None,
        nx: bool = False,
    ) -> bool | None:
        del ex
        if nx and key in self.values:
            return None
        self.values[key] = value
        return True

    async def eval(self, _script: str, _numkeys: int, key: str, expected: str) -> int:
        if self.values.get(key) != expected:
            return 0
        del self.values[key]
        return 1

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

    async def authenticate(_request, credentials) -> AuthContext:
        credential = credentials.credentials
        user_id = (
            "user-alice"
            if credential.startswith("alice-")
            else "user-bob"
            if credential.startswith("bob-")
            else credential
        )
        return AuthContext(
            auth_type="user",
            user_id=user_id,
            role="operator",
            team_id="team-a",
            home_team_id="team-a",
            is_platform_admin=False,
        )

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
    first = await middleware.dispatch(_request(path, b'{"scope":"connections:read"}'), issue)
    second = await middleware.dispatch(
        _request(path, b'{"scope":"operations:execute"}', credential="alice-new"), issue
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
    await middleware.dispatch(request, handler)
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


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "changed_scope",
    [
        {"role": "reader"},
        {"home_team_id": "team-b"},
        {"team_id": "team-b"},
    ],
)
async def test_current_role_home_and_effective_team_invalidate_replay(
    monkeypatch: pytest.MonkeyPatch, changed_scope: dict[str, str]
) -> None:
    store = _Redis()
    _redis_backend(monkeypatch, store)
    current = {
        "role": "operator",
        "home_team_id": "team-a",
        "team_id": "team-a",
    }

    async def authenticate(_request, _credentials) -> AuthContext:
        return AuthContext(
            auth_type="user",
            user_id="user-alice",
            is_platform_admin=False,
            **current,
        )

    monkeypatch.setattr(idempotency, "require_user_or_api_key", authenticate)
    middleware = IdempotencyMiddleware(app=None)
    calls = 0

    async def handler(_request: Request) -> StreamingResponse:
        nonlocal calls
        calls += 1
        return StreamingResponse(
            iter([json.dumps({"call": calls}).encode()]), media_type="application/json"
        )

    first = await middleware.dispatch(_request("/targets", b"{}"), handler)
    current.update(changed_scope)
    second = await middleware.dispatch(
        _request("/targets", b"{}", credential="alice-new"), handler
    )

    assert first.status_code == 200
    assert second.status_code == 200
    assert "x-idempotency-replayed" not in second.headers
    assert calls == 2


@pytest.mark.asyncio
async def test_sse_is_yielded_before_completion_and_replayed_exactly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = _Redis()
    _redis_backend(monkeypatch, store)
    middleware = IdempotencyMiddleware(app=None)
    release_final = asyncio.Event()
    calls = 0
    first_frame = b'data: {"type":"token","token":"Hel"}\n\n'
    final_frame = b'data: {"type":"token","token":"lo"}\n\ndata: {"type":"done","message":{"content":"Hello"}}\n\n'

    async def handler(_request: Request) -> StreamingResponse:
        nonlocal calls
        calls += 1

        async def chunks():
            yield first_frame
            await release_final.wait()
            yield final_frame

        return StreamingResponse(chunks(), media_type="text/event-stream")

    first = await middleware.dispatch(_request("/sessions/s1/messages", b'{"content":"Hi"}'), handler)
    iterator = first.body_iterator.__aiter__()
    assert await iterator.__anext__() == first_frame
    assert calls == 1
    assert len(store.values) == 1
    assert next(iter(store.values)).endswith(":inflight")

    release_final.set()
    remaining = b"".join([chunk async for chunk in iterator])
    assert remaining == final_frame
    assert len(store.values) == 1

    replay = await middleware.dispatch(
        _request("/sessions/s1/messages", b'{"content":"Hi"}', credential="alice-new"),
        handler,
    )
    assert replay.headers["x-idempotency-replayed"] == "true"
    assert await _response_body(replay) == first_frame + final_frame
    assert calls == 1


@pytest.mark.asyncio
async def test_duplicate_in_flight_request_conflicts_without_executing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = _Redis()
    _redis_backend(monkeypatch, store)
    middleware = IdempotencyMiddleware(app=None)
    release_final = asyncio.Event()
    calls = 0

    async def handler(_request: Request) -> StreamingResponse:
        nonlocal calls
        calls += 1

        async def chunks():
            yield b'data: {"type":"token","token":"only"}\n\n'
            await release_final.wait()
            yield b'data: {"type":"done","message":{"content":"only"}}\n\n'

        return StreamingResponse(chunks(), media_type="text/event-stream")

    first = await middleware.dispatch(_request("/sessions/s1/messages", b'{"content":"Hi"}'), handler)
    iterator = first.body_iterator.__aiter__()
    await iterator.__anext__()

    duplicate = await middleware.dispatch(
        _request("/sessions/s1/messages", b'{"content":"Hi"}', credential="alice-new"),
        handler,
    )
    changed = await middleware.dispatch(
        _request("/sessions/s1/messages", b'{"content":"Different"}', credential="alice-new"),
        handler,
    )

    assert duplicate.status_code == 409
    assert json.loads(duplicate.body)["code"] == "idempotency_in_progress"
    assert changed.status_code == 409
    assert json.loads(changed.body)["code"] == "idempotency_conflict"
    assert calls == 1

    release_final.set()
    async for _ in iterator:
        pass
    replay = await middleware.dispatch(_request("/sessions/s1/messages", b'{"content":"Hi"}'), handler)
    assert replay.headers["x-idempotency-replayed"] == "true"
    assert calls == 1


@pytest.mark.asyncio
async def test_client_cancellation_still_caches_one_completed_attempt(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = _Redis()
    _redis_backend(monkeypatch, store)
    cache_written = asyncio.Event()
    original_setex = store.setex

    async def record_setex(key: str, ttl: int, value: str) -> None:
        await original_setex(key, ttl, value)
        cache_written.set()

    store.setex = record_setex  # type: ignore[method-assign]
    middleware = IdempotencyMiddleware(app=None)
    release_final = asyncio.Event()
    calls = 0
    first_frame = b'data: {"type":"token","token":"Hel"}\n\n'
    final_frame = b'data: {"type":"done","message":{"content":"Hello"}}\n\n'

    async def handler(_request: Request) -> StreamingResponse:
        nonlocal calls
        calls += 1

        async def chunks():
            yield first_frame
            await release_final.wait()
            yield final_frame

        return StreamingResponse(chunks(), media_type="text/event-stream")

    first = await middleware.dispatch(_request("/sessions/s1/messages", b'{"content":"Hi"}'), handler)
    iterator = first.body_iterator.__aiter__()
    assert await iterator.__anext__() == first_frame
    await iterator.aclose()

    release_final.set()
    await asyncio.wait_for(cache_written.wait(), timeout=1)
    replay = await middleware.dispatch(
        _request("/sessions/s1/messages", b'{"content":"Hi"}', credential="alice-new"),
        handler,
    )

    assert replay.headers["x-idempotency-replayed"] == "true"
    assert await _response_body(replay) == first_frame + final_frame
    assert calls == 1


@pytest.mark.asyncio
async def test_http_500_is_not_cached_and_same_key_recovers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = _Redis()
    _redis_backend(monkeypatch, store)
    middleware = IdempotencyMiddleware(app=None)
    calls = 0

    async def handler(_request: Request) -> Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            return Response("upstream failed", status_code=500)
        return Response('{"ok":true}', media_type="application/json")

    first = await middleware.dispatch(_request("/targets", b"{}"), handler)
    recovered = await middleware.dispatch(_request("/targets", b"{}"), handler)
    replay = await middleware.dispatch(_request("/targets", b"{}"), handler)

    assert first.status_code == 500
    assert first.body == b"upstream failed"
    assert recovered.status_code == 200
    assert recovered.body == b'{"ok":true}'
    assert replay.headers["x-idempotency-replayed"] == "true"
    assert replay.body == recovered.body
    assert calls == 2


@pytest.mark.asyncio
async def test_sse_error_is_not_cached_and_same_key_recovers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = _Redis()
    _redis_backend(monkeypatch, store)
    middleware = IdempotencyMiddleware(app=None)
    calls = 0
    failure = b'data: {"type":"error","error":"temporary"}\n\n'
    success = b'data: {"type":"token","token":"ok"}\n\ndata: {"type":"done","message":{"content":"ok"}}\n\n'

    async def handler(_request: Request) -> StreamingResponse:
        nonlocal calls
        calls += 1
        return StreamingResponse(iter([failure if calls == 1 else success]), media_type="text/event-stream")

    first = await middleware.dispatch(_request("/sessions/s1/messages", b"{}"), handler)
    assert await _response_body(first) == failure
    recovered = await middleware.dispatch(_request("/sessions/s1/messages", b"{}"), handler)
    assert await _response_body(recovered) == success
    replay = await middleware.dispatch(_request("/sessions/s1/messages", b"{}"), handler)

    assert replay.headers["x-idempotency-replayed"] == "true"
    assert await _response_body(replay) == success
    assert calls == 2
    cached_records = [
        json.loads(value)
        for key, value in store.values.items()
        if not key.endswith(":inflight")
    ]
    assert len(cached_records) == 1
    assert cached_records[0]["body"].encode() == success
