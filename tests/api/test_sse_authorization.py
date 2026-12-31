"""AILA-SSE-001: resource streams stop when live authorization is revoked."""
from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException, Request
from fastapi.responses import StreamingResponse

from aila.api import events as api_events
from aila.api import sse_authorization as sse_auth
from aila.api.auth import AuthContext
from aila.api.constants import ROLE_OPERATOR, ROLE_READER
from aila.api.routers import scans, sessions, tasks
from aila.modules.pentest.live import api_router as pentest_api
from aila.platform.tasks.models import TaskStatus
from aila.platform.tasks.storage import TaskRepository


def _request(path: str) -> Request:
    request = Request({
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "root_path": "",
        "headers": [
            (b"host", b"testserver"),
            (b"authorization", b"Bearer synthetic-token"),
            (b"accept", b"text/event-stream"),
        ],
        "client": ("testclient", 123),
        "server": ("testserver", 80),
        "state": {},
    })

    async def _connected() -> bool:
        return False

    request.is_disconnected = _connected  # type: ignore[method-assign]
    return request


def _auth(*, role: str = ROLE_OPERATOR) -> AuthContext:
    return AuthContext(
        user_id="user-1",
        role=role,
        auth_type="user",
        team_id="team-1",
        home_team_id="team-1",
    )


async def _frames(*items: str):
    for item in items:
        yield item


async def _next(stream: AsyncIterator[Any]) -> Any:
    return await anext(stream)


def _patch_revalidation(monkeypatch: pytest.MonkeyPatch, current: dict[str, Any]) -> list[AuthContext]:
    calls: list[AuthContext] = []

    async def _revalidate(request: Request, original: AuthContext) -> AuthContext:
        del request
        calls.append(original)
        if not current.get("active", True) or not current.get("member", True):
            raise HTTPException(status_code=401, detail="revoked")
        return _auth(role=current.get("role", original.role))

    monkeypatch.setattr(sse_auth, "revalidate_request_auth", _revalidate)
    return calls


@pytest.mark.asyncio
async def test_revalidation_bypasses_cached_request_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    request = _request("/sessions/session-1/events")
    original = _auth()
    request.state.auth_context = original

    async def _fresh_auth(fresh_request: Request, credentials: Any) -> AuthContext:
        assert fresh_request is not request
        assert getattr(fresh_request.state, "auth_context", None) is None
        assert credentials.credentials == "synthetic-token"
        return original

    monkeypatch.setattr(sse_auth, "require_user_or_api_key", _fresh_auth)
    assert await sse_auth.revalidate_request_auth(request, original) is original


@pytest.mark.asyncio
@pytest.mark.parametrize("resource_deleted", [False, True])
async def test_session_synthetic_regression_has_no_post_revocation_frame(
    monkeypatch: pytest.MonkeyPatch,
    resource_deleted: bool,
) -> None:
    """Replay the advisory's before/after revocation sequence through the real route."""
    auth = _auth()
    current: dict[str, Any] = {"active": True, "member": True}
    record = SimpleNamespace(id="session-1", user_id=auth.user_id, team_id=auth.team_id)
    ownership_checks = 0

    class _DB:
        async def get(self, model: Any, session_id: str, **kwargs: Any):
            del model, kwargs
            nonlocal ownership_checks
            ownership_checks += 1
            if session_id != record.id or (resource_deleted and current.get("deleted")):
                return None
            return record

    @asynccontextmanager
    async def _session_db():
        yield _DB()

    clock = [0.0]
    monkeypatch.setattr(sse_auth.time, "monotonic", lambda: clock[0])
    revalidations = _patch_revalidation(monkeypatch, current)
    monkeypatch.setattr(sessions, "async_session_scope", _session_db)

    def _replay(**kwargs: Any):
        del kwargs
        return _frames("before-revocation", "after-revocation-sensitive-event")

    monkeypatch.setattr(sessions, "stream_campaign_events", _replay)

    response = await sessions.session_events(
        "session-1", _request("/sessions/session-1/events"), after=None, limit=500, auth=auth,
    )
    assert isinstance(response, StreamingResponse)
    stream = response.body_iterator.__aiter__()
    assert await anext(stream) == "before-revocation"

    # Advance past the monotonic checkpoint before appending the sensitive frame.
    clock[0] = 20.0
    if resource_deleted:
        current["deleted"] = True
    else:
        current.update(active=False, member=False)
    with pytest.raises(StopAsyncIteration):
        await anext(stream)

    assert len(revalidations) == 1
    assert ownership_checks == (2 if resource_deleted else 1)


@pytest.mark.asyncio
@pytest.mark.parametrize("stream_kind", ["task", "scan"])
async def test_task_and_scan_streams_close_on_principal_revocation(
    monkeypatch: pytest.MonkeyPatch,
    stream_kind: str,
) -> None:
    auth = _auth()
    current: dict[str, Any] = {"active": True, "member": True}
    clock = [0.0]
    monkeypatch.setattr(sse_auth.time, "monotonic", lambda: clock[0])
    revalidations = _patch_revalidation(monkeypatch, current)

    class _Result:
        def first(self):
            return SimpleNamespace(status=TaskStatus.RUNNING, heartbeat_at=None)

    class _DB:
        async def exec(self, statement: Any):
            del statement
            return _Result()

    @asynccontextmanager
    async def _task_db():
        yield _DB()

    async def _get_for_user(session: Any, task_id: str, current_auth: AuthContext):
        del session, current_auth
        return SimpleNamespace(id=task_id)

    async def _progress_events(task_id: str, cursor: str):
        del task_id, cursor
        yield "1-0", {"stage": "before", "message": "before"}
        yield "2-0", {"stage": "after", "message": "sensitive"}

    class _ProgressStream:
        async def catchup(self, task_id: str, cursor: str):
            del task_id, cursor
            return []

        def stream_events(self, task_id: str, cursor: str):
            return _progress_events(task_id, cursor)

    monkeypatch.setattr(TaskRepository, "get_for_user", _get_for_user)
    monkeypatch.setattr(tasks, "async_session_scope", _task_db)
    monkeypatch.setattr(scans, "async_session_scope", _task_db)
    monkeypatch.setattr(tasks, "pool_available", lambda: True)
    monkeypatch.setattr(scans, "pool_available", lambda: True)
    monkeypatch.setattr("aila.platform.tasks.progress.ProgressStream", _ProgressStream)
    monkeypatch.setattr(scans, "ProgressStream", _ProgressStream)

    request = _request(f"/{stream_kind}s/resource-1/events")
    if stream_kind == "task":
        response = await tasks.stream_task_events("resource-1", request, last_id=None, auth=auth)
    else:
        response = await scans.stream_scan_events("resource-1", request, last_id=None, auth=auth)
    stream = response.body_iterator.__aiter__()
    first = await anext(stream)
    assert isinstance(first, str)
    if stream_kind == "scan":
        assert "Connected" in first
        first = await anext(stream)
        assert isinstance(first, str)
    assert "before" in first

    current.update(active=False, member=False)
    clock[0] = 20.0
    with pytest.raises(StopAsyncIteration):
        await anext(stream)
    assert len(revalidations) == 1


@pytest.mark.asyncio
async def test_campaign_stream_enforces_current_operator_role(monkeypatch: pytest.MonkeyPatch) -> None:
    auth = _auth()
    current: dict[str, Any] = {"active": True, "member": True, "role": ROLE_OPERATOR}
    clock = [0.0]
    monkeypatch.setattr(sse_auth.time, "monotonic", lambda: clock[0])
    revalidations = _patch_revalidation(monkeypatch, current)

    def _campaign_frames(**kwargs: Any):
        del kwargs
        return _frames("before-downgrade", "after-downgrade-sensitive-event")

    monkeypatch.setattr(pentest_api, "stream_campaign_events", _campaign_frames)

    @asynccontextmanager
    async def _uow(*args: Any, **kwargs: Any):
        del args, kwargs
        yield SimpleNamespace(session=object())

    async def _load_campaign(session: Any, campaign_id: str):
        del session
        return SimpleNamespace(id=campaign_id, deleted_at=None)

    monkeypatch.setattr(pentest_api, "UnitOfWork", _uow)
    monkeypatch.setattr(pentest_api, "load_campaign", _load_campaign)
    endpoint = next(
        getattr(route, "endpoint")
        for route in pentest_api.create_live_router().routes
        if getattr(route, "path", None) == "/campaigns/{campaign_id}/events"
    )
    response = await endpoint(
        "campaign-1",
        _request("/campaigns/campaign-1/events"),
        auth,
        last_event_id=None,
        last_id=None,
    )
    stream = response.body_iterator.__aiter__()
    assert await anext(stream) == "before-downgrade"

    current["role"] = ROLE_READER
    clock[0] = 20.0
    with pytest.raises(StopAsyncIteration):
        await anext(stream)
    assert len(revalidations) == 1


@pytest.mark.asyncio
async def test_revalidation_uses_existing_domain_event_bridge(monkeypatch: pytest.MonkeyPatch) -> None:
    auth = _auth()
    published: list[Any] = []
    monkeypatch.setattr(api_events, "publish", published.append)
    api_events.notify_stream_revalidation(auth.user_id, team_id=auth.team_id, reason="membership_removed")
    assert len(published) == 1

    queue = await api_events.subscribe_user(auth.user_id, team_id=auth.team_id)
    monkeypatch.setattr(api_events, "_forwarder_loop", asyncio.get_running_loop())
    try:
        api_events._forward_investigation_status(published[0])
        raw_payload = await asyncio.wait_for(queue.get(), timeout=1)
        assert json.loads(raw_payload)["type"] == api_events.STREAM_REVALIDATE
    finally:
        await api_events.unsubscribe_user(auth.user_id, queue)


@pytest.mark.asyncio
async def test_auth_change_event_immediately_closes_idle_stream(monkeypatch: pytest.MonkeyPatch) -> None:
    auth = _auth()
    current: dict[str, Any] = {"active": True}
    revalidations = _patch_revalidation(monkeypatch, current)
    release = asyncio.Event()
    closed = asyncio.Event()

    async def _source():
        try:
            yield "before"
            await release.wait()
            yield "must-not-be-delivered"
        finally:
            closed.set()

    stream = sse_auth.authorized_sse_frames(
        _source(),
        request=_request("/sessions/session-1/events"),
        auth=auth,
        resource_check=_unused_resource_check,
        revalidate_interval_s=3600,
    )
    assert await anext(stream) == "before"
    pending = asyncio.create_task(_next(stream))
    await asyncio.sleep(0)
    current["active"] = False
    await api_events.emit_platform_event(
        auth.user_id,
        api_events.STREAM_REVALIDATE,
        {"reason": "token_revoked"},
        team_id=auth.team_id,
    )
    with pytest.raises(StopAsyncIteration):
        await asyncio.wait_for(pending, timeout=1)
    assert closed.is_set()
    assert len(revalidations) == 1


async def _unused_resource_check(auth: AuthContext) -> bool:
    del auth
    return True


@pytest.mark.asyncio
async def test_high_rate_frames_do_not_cause_per_event_database_checks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clock = [0.0]
    monkeypatch.setattr(sse_auth.time, "monotonic", lambda: clock[0])
    revalidations = _patch_revalidation(monkeypatch, {"active": True})
    expected = [f"frame-{index}" for index in range(50)]
    stream = sse_auth.authorized_sse_frames(
        _frames(*expected),
        request=_request("/tasks/task-1/events"),
        auth=_auth(),
        resource_check=_unused_resource_check,
    )
    assert [frame async for frame in stream] == expected
    assert revalidations == []


@pytest.mark.asyncio
async def test_idle_stream_stops_at_monotonic_lifetime_and_closes_upstream(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    closed = asyncio.Event()
    revalidations = _patch_revalidation(monkeypatch, {"active": True})

    async def _idle_source():
        try:
            await asyncio.Event().wait()
            yield "unreachable"
        finally:
            closed.set()

    stream = sse_auth.authorized_sse_frames(
        _idle_source(),
        request=_request("/sessions/session-1/events"),
        auth=_auth(),
        resource_check=_unused_resource_check,
        revalidate_interval_s=0.005,
        max_lifetime_s=0.02,
    )
    with pytest.raises(StopAsyncIteration):
        await asyncio.wait_for(anext(stream), timeout=1)
    assert closed.is_set()
    assert revalidations


@pytest.mark.asyncio
async def test_cancellation_closes_upstream_and_subscription() -> None:
    closed = asyncio.Event()

    async def _idle_source():
        try:
            await asyncio.Event().wait()
            yield "unreachable"
        finally:
            closed.set()

    stream = sse_auth.authorized_sse_frames(
        _idle_source(),
        request=_request("/sessions/session-1/events"),
        auth=_auth(),
        resource_check=_unused_resource_check,
    )
    pending = asyncio.create_task(_next(stream))
    await asyncio.sleep(0)
    pending.cancel()
    with pytest.raises(asyncio.CancelledError):
        await pending
    assert closed.is_set()
