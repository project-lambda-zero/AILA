"""Console identity, operation-context, and SSE tests for Dante sessions."""
from __future__ import annotations

import asyncio
import json
import time
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from typing import Any

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from aila.api.app import create_app
from aila.platform.contracts._common import utc_now
from aila.storage.database import session_scope
from aila.storage.db_models import SessionMessageRecord, SessionRecord


@pytest_asyncio.fixture
async def dante_app(test_db: None) -> AsyncGenerator[FastAPI, None]:
    """A fresh app with a mutable platform stub for session-message tests."""
    del test_db

    app = create_app()
    app.state.platform = None
    app.state.start_time = time.monotonic()
    yield app


def _client(app: FastAPI) -> AsyncClient:
    return AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://testserver",
    )


def _seed_session(user_id: str, session_id: str) -> SessionRecord:
    record = SessionRecord(id=session_id, user_id=user_id, title="Dante", created_at=utc_now())
    with session_scope() as session:
        session.add(record)
        session.commit()
        session.refresh(record)
    return record


def _user_message_id(session_id: str) -> str:
    from sqlmodel import select
    with session_scope() as session:
        row = session.exec(
            select(SessionMessageRecord).where(
                SessionMessageRecord.session_id == session_id,
                SessionMessageRecord.role == "user",
            )
        ).one()
        return row.id


class _IdempotencyRedis:
    def __init__(self) -> None:
        self.values: dict[str, str] = {}
        self.cache_written = asyncio.Event()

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
        self.cache_written.set()

    async def delete(self, key: str) -> None:
        self.values.pop(key, None)


def _enable_idempotency_redis(monkeypatch: pytest.MonkeyPatch, store: _IdempotencyRedis) -> None:
    @asynccontextmanager
    async def _redis_context():
        yield store

    monkeypatch.setattr("aila.api.middleware.idempotency.pool_available", lambda: True)
    monkeypatch.setattr("aila.api.middleware.idempotency.get_redis", _redis_context)


class _DantePlatform:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    async def console_reply(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        on_delta = kwargs.get("on_delta")
        if on_delta is not None:
            for delta in ("response ", "under ", "current user"):
                on_delta(delta)
        return type("Reply", (), {
            "text": "response under current user",
            "actions": [],
        })()


class _BlockingDantePlatform:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.started = asyncio.Event()
        self.release = asyncio.Event()
        self.finished = asyncio.Event()

    async def console_reply(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        on_delta = kwargs.get("on_delta")
        if on_delta is not None:
            on_delta("partial ")
        self.started.set()
        await self.release.wait()
        if on_delta is not None:
            on_delta("reply")
        self.finished.set()
        return type("Reply", (), {"text": "partial reply", "actions": []})()


@pytest.mark.asyncio
async def test_sync_console_message_forwards_authenticated_user(
    dante_app: FastAPI,
    reader_key_record: Any,
    reader_token: str,
) -> None:
    platform = _DantePlatform()
    dante_app.state.platform = platform
    _seed_session(reader_key_record.id, "dante-sync")

    async with _client(dante_app) as client:
        response = await client.post(
            "/sessions/dante-sync/messages",
            json={"content": "What tools do I have?"},
            headers={"Authorization": f"Bearer {reader_token}"},
        )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["content"] == "response under current user"
    call = platform.calls[0]
    assert call["query"] == "What tools do I have?"
    assert call["history"] == []
    assert call["session_id"] == "dante-sync"
    assert call["execution_id"] == _user_message_id("dante-sync")
    context = call["operation_context"]
    assert context.user_id == reader_key_record.id
    assert context.team_id == getattr(reader_key_record, "team_id", None)
    assert context.role == "reader"
    assert context.auth_type == "api_key"
    assert context.asgi_app is dante_app
    assert context.auth_headers["authorization"] == f"Bearer {reader_token}"
    assert context.session_id == "dante-sync"
    assert context.message_id == call["execution_id"]
    assert context.idempotency_key == f"dante:dante-sync:{call['execution_id']}"


@pytest.mark.asyncio
async def test_sse_console_message_forwards_authenticated_user_and_still_streams(
    dante_app: FastAPI,
    reader_key_record: Any,
    reader_token: str,
) -> None:
    platform = _DantePlatform()
    dante_app.state.platform = platform
    _seed_session(reader_key_record.id, "dante-sse")

    async with _client(dante_app) as client:
        response = await client.post(
            "/sessions/dante-sse/messages",
            json={"content": "Inspect my connection"},
            headers={
                "Authorization": f"Bearer {reader_token}",
                "Accept": "text/event-stream",
            },
        )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    events = [
        json.loads(frame.removeprefix("data: "))
        for frame in response.text.strip().split("\n\n")
    ]
    token_events = [event for event in events if event["type"] == "token"]
    done_event = events[-1]
    assert [event["token"] for event in token_events] == ["response ", "under ", "current user"]
    assert "".join(event["token"] for event in token_events) == "response under current user"
    assert done_event["type"] == "done"
    assert done_event["message"]["content"] == "response under current user"
    assert done_event["run_id"] is None
    context = platform.calls[0]["operation_context"]
    assert context.user_id == reader_key_record.id
    assert context.team_id == getattr(reader_key_record, "team_id", None)
    assert context.role == "reader"
    assert context.auth_type == "api_key"
    assert context.asgi_app is dante_app
    assert platform.calls[0]["session_id"] == "dante-sse"
    assert platform.calls[0]["execution_id"] == _user_message_id("dante-sse")


@pytest.mark.asyncio
async def test_sse_lost_final_replays_without_duplicate_user_or_model_work(
    dante_app: FastAPI,
    reader_key_record: Any,
    reader_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = _IdempotencyRedis()
    _enable_idempotency_redis(monkeypatch, store)
    platform = _DantePlatform()
    dante_app.state.platform = platform
    _seed_session(reader_key_record.id, "dante-replay")
    headers = {
        "Authorization": f"Bearer {reader_token}",
        "Accept": "text/event-stream",
        "Idempotency-Key": "dante-replay-user-message-1",
    }

    async with _client(dante_app) as client:
        first = await client.post(
            "/sessions/dante-replay/messages",
            json={"content": "Inspect my connection"},
            headers=headers,
        )
        # Simulate a consumer that observed deltas but lost the terminal frame.
        first_events = [json.loads(line.removeprefix("data: ")) for line in first.text.splitlines() if line.startswith("data:")]
        assert first_events[-1]["type"] == "done"
        consumer_visible_before_loss = [event for event in first_events[:-1] if event["type"] == "token"]
        assert len(consumer_visible_before_loss) == 3

        replay = await client.post(
            "/sessions/dante-replay/messages",
            json={"content": "Inspect my connection"},
            headers=headers,
        )

    assert replay.headers["x-idempotency-replayed"] == "true"
    assert replay.text == first.text
    assert len(platform.calls) == 1
    from sqlmodel import select
    with session_scope() as session:
        rows = list(session.exec(
            select(SessionMessageRecord).where(SessionMessageRecord.session_id == "dante-replay")
        ).all())
    assert [row.role for row in rows].count("user") == 1
    assert [row.role for row in rows].count("assistant") == 1
    assert len(rows) == 2


@pytest.mark.asyncio
async def test_concurrent_same_key_requests_execute_one_durable_model_attempt(
    dante_app: FastAPI,
    reader_key_record: Any,
    reader_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = _IdempotencyRedis()
    _enable_idempotency_redis(monkeypatch, store)
    platform = _BlockingDantePlatform()
    dante_app.state.platform = platform
    _seed_session(reader_key_record.id, "dante-concurrent")
    headers = {
        "Authorization": f"Bearer {reader_token}",
        "Accept": "text/event-stream",
        "Idempotency-Key": "dante-concurrent-message-1",
    }

    async with _client(dante_app) as client:
        first_task = asyncio.create_task(client.post(
            "/sessions/dante-concurrent/messages",
            json={"content": "Inspect once"},
            headers=headers,
        ))
        started_wait = asyncio.create_task(platform.started.wait())
        try:
            done, _pending = await asyncio.wait(
                {first_task, started_wait},
                timeout=10,
                return_when=asyncio.FIRST_COMPLETED,
            )
            if first_task in done:
                early_response = await first_task
                raise AssertionError(
                    "Request completed before entering the model: "
                    f"{early_response.status_code} {early_response.text}"
                )
            assert started_wait in done, "Route did not reach the model within 10 seconds"
            duplicate = await client.post(
                "/sessions/dante-concurrent/messages",
                json={"content": "Inspect once"},
                headers=headers,
            )
            assert duplicate.status_code == 409
            assert duplicate.json()["code"] == "idempotency_in_progress"
            assert len(platform.calls) == 1
        finally:
            platform.release.set()
            if not started_wait.done():
                started_wait.cancel()
        first = await asyncio.wait_for(first_task, timeout=10)
        replay = await client.post(
            "/sessions/dante-concurrent/messages",
            json={"content": "Inspect once"},
            headers=headers,
        )

    assert first.status_code == 200
    assert replay.headers["x-idempotency-replayed"] == "true"
    assert replay.text == first.text
    assert len(platform.calls) == 1
    from sqlmodel import select
    with session_scope() as session:
        rows = list(session.exec(
            select(SessionMessageRecord).where(SessionMessageRecord.session_id == "dante-concurrent")
        ).all())
    assert [row.role for row in rows].count("user") == 1
    assert [row.role for row in rows].count("assistant") == 1
    assert len(rows) == 2


@pytest.mark.asyncio
async def test_real_asgi_disconnect_finishes_once_and_replays(
    dante_app: FastAPI,
    reader_key_record: Any,
    reader_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = _IdempotencyRedis()
    _enable_idempotency_redis(monkeypatch, store)
    platform = _BlockingDantePlatform()
    dante_app.state.platform = platform
    _seed_session(reader_key_record.id, "dante-disconnect")
    body = b'{"content":"Inspect after disconnect"}'
    headers = [
        (b"host", b"testserver"),
        (b"authorization", f"Bearer {reader_token}".encode()),
        (b"accept", b"text/event-stream"),
        (b"idempotency-key", b"dante-disconnect-message-1"),
        (b"content-type", b"application/json"),
        (b"content-length", str(len(body)).encode()),
    ]
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/sessions/dante-disconnect/messages",
        "raw_path": b"/sessions/dante-disconnect/messages",
        "query_string": b"",
        "root_path": "",
        "headers": headers,
        "client": ("testclient", 123),
        "server": ("testserver", 80),
    }
    request_phase = 0
    disconnect_requested = asyncio.Event()
    disconnect_returned = asyncio.Event()
    sent_messages: list[dict[str, Any]] = []

    async def receive() -> dict[str, Any]:
        nonlocal request_phase
        if request_phase == 0:
            request_phase = 1
            return {"type": "http.request", "body": body, "more_body": True}
        if request_phase == 1:
            request_phase = 2
            return {"type": "http.request", "body": b"", "more_body": False}
        await disconnect_requested.wait()
        disconnect_returned.set()
        return {"type": "http.disconnect"}

    async def send(message: dict[str, Any]) -> None:
        sent_messages.append(message)

    app_task = asyncio.create_task(dante_app(scope, receive, send))

    async def wait_event_or_app(event: asyncio.Event, label: str) -> None:
        event_wait = asyncio.create_task(event.wait())
        try:
            done, _pending = await asyncio.wait(
                {event_wait, app_task},
                timeout=10,
                return_when=asyncio.FIRST_COMPLETED,
            )
            if app_task in done:
                await app_task  # Surface the real ASGI exception immediately.
                assert event_wait in done, f"ASGI app completed before {label}"
            assert event_wait in done, (
                f"Timed out waiting for {label}; app_done={app_task.done()}, "
                f"model_calls={len(platform.calls)}, model_started={platform.started.is_set()}, "
                f"sent_messages={sent_messages!r}"
            )
        finally:
            if not event_wait.done():
                event_wait.cancel()

    try:
        await wait_event_or_app(platform.started, "model start")
        disconnect_requested.set()
        await wait_event_or_app(disconnect_returned, "the ASGI disconnect")
    finally:
        platform.release.set()
        disconnect_requested.set()

    cache_wait = asyncio.create_task(store.cache_written.wait())
    try:
        done, _pending = await asyncio.wait(
            {cache_wait, app_task},
            timeout=10,
            return_when=asyncio.FIRST_COMPLETED,
        )
        if app_task in done:
            await app_task  # A normal disconnect may finish before caching.
        assert cache_wait in done or app_task in done, "Disconnect completion timed out"
        if not cache_wait.done():
            await asyncio.wait_for(cache_wait, timeout=10)
    finally:
        if not cache_wait.done():
            cache_wait.cancel()
    if not app_task.done():
        await asyncio.wait_for(app_task, timeout=10)
    else:
        await app_task

    sent_body = b"".join(
        message.get("body", b"")
        for message in sent_messages
        if message["type"] == "http.response.body"
    )
    assert b'"type": "done"' not in sent_body

    async with _client(dante_app) as client:
        replay = await client.post(
            "/sessions/dante-disconnect/messages",
            json={"content": "Inspect after disconnect"},
            headers={
                "Authorization": f"Bearer {reader_token}",
                "Accept": "text/event-stream",
                "Idempotency-Key": "dante-disconnect-message-1",
            },
        )

    assert replay.headers["x-idempotency-replayed"] == "true"
    events = [
        json.loads(line.removeprefix("data: "))
        for line in replay.text.splitlines()
        if line.startswith("data: ")
    ]
    done_events = [event for event in events if event.get("type") == "done"]
    assert len(done_events) == 1
    assert done_events[0]["message"]["content"] == "partial reply"
    assert len(platform.calls) == 1
    from sqlmodel import select
    with session_scope() as session:
        rows = list(session.exec(
            select(SessionMessageRecord).where(SessionMessageRecord.session_id == "dante-disconnect")
        ).all())
    assert [row.role for row in rows].count("user") == 1
    assert [row.role for row in rows].count("assistant") == 1
    assert len(rows) == 2


@pytest.mark.asyncio
async def test_identical_messages_in_independent_sessions_get_distinct_execution_ids(
    dante_app: FastAPI,
    reader_key_record: Any,
    reader_token: str,
) -> None:
    platform = _DantePlatform()
    dante_app.state.platform = platform
    _seed_session(reader_key_record.id, "dante-independent-a")
    _seed_session(reader_key_record.id, "dante-independent-b")

    async with _client(dante_app) as client:
        for session_id in ("dante-independent-a", "dante-independent-b"):
            response = await client.post(
                f"/sessions/{session_id}/messages",
                json={"content": "identical request"},
                headers={"Authorization": f"Bearer {reader_token}"},
            )
            assert response.status_code == 200

    first, second = platform.calls
    assert first["query"] == second["query"]
    assert first["history"] == second["history"] == []
    assert first["session_id"] != second["session_id"]
    assert first["execution_id"] != second["execution_id"]
    assert first["execution_id"] == _user_message_id("dante-independent-a")
    assert second["execution_id"] == _user_message_id("dante-independent-b")
