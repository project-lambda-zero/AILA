"""Console identity, operation-context, and SSE tests for Dante sessions."""
from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from typing import Any

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlmodel import select

import aila.api.routers.sessions as session_router
from aila.api.app import create_app
from aila.platform.contracts._common import utc_now
from aila.storage.database import session_scope
from aila.storage.db_models import ApiKeyRecord, SessionMessageRecord, SessionRecord
from tests.api.session_chat_contract import InlineChatSubmissions, session_events


@pytest_asyncio.fixture
async def dante_app(test_db: None, monkeypatch: pytest.MonkeyPatch) -> AsyncGenerator[FastAPI, None]:
    """A fresh app with a mutable platform stub for session-message tests."""
    del test_db

    app = create_app()
    app.state.platform = None
    app.state.start_time = time.monotonic()
    app.state.inline_chat = InlineChatSubmissions().install(monkeypatch, app)
    yield app


def _client(app: FastAPI) -> AsyncClient:
    return AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://testserver",
    )


def _seed_session(user_id: str, session_id: str) -> SessionRecord:
    with session_scope() as session:
        key = session.get(ApiKeyRecord, user_id)
        record = SessionRecord(
            id=session_id,
            user_id=user_id,
            team_id=key.team_id if key is not None else None,
            title="Dante",
            created_at=utc_now(),
        )
        session.add(record)
        session.commit()
        session.refresh(record)
    return record


def _user_message_id(session_id: str) -> str:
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
    team_scoped_reader_token: str,
) -> None:
    platform = _DantePlatform()
    dante_app.state.platform = platform
    _seed_session(reader_key_record.id, "dante-sync")

    async with _client(dante_app) as client:
        response = await client.post(
            "/sessions/dante-sync/messages",
            json={"content": "What tools do I have?"},
            headers={"Authorization": f"Bearer {team_scoped_reader_token}"},
        )

    assert response.status_code == 202
    data = response.json()["data"]
    assert data["message"]["content"] == "What tools do I have?"
    assert (await dante_app.state.inline_chat.run_last())["status"] == "completed"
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
    assert context.auth_headers == {}
    assert context.session_id == "dante-sync"
    assert context.message_id == call["execution_id"]
    assert context.idempotency_key == f"dante:dante-sync:{call['execution_id']}"


@pytest.mark.asyncio
async def test_sse_console_message_forwards_authenticated_user_and_still_streams(
    dante_app: FastAPI,
    reader_key_record: Any,
    team_scoped_reader_token: str,
) -> None:
    platform = _DantePlatform()
    dante_app.state.platform = platform
    _seed_session(reader_key_record.id, "dante-sse")

    async with _client(dante_app) as client:
        response = await client.post(
            "/sessions/dante-sse/messages",
            json={"content": "Inspect my connection"},
            headers={
                "Authorization": f"Bearer {team_scoped_reader_token}",
                "Accept": "text/event-stream",
            },
        )

    assert response.status_code == 202
    assert not response.headers["content-type"].startswith("text/event-stream")
    assert (await dante_app.state.inline_chat.run_last())["status"] == "completed"
    async with _client(dante_app) as client:
        events = await session_events(client, "dante-sse", team_scoped_reader_token)
    delta_events = [event for event in events if event["type"] == "assistant.delta"]
    done_event = events[-1]
    assert "".join(event["delta"] for event in delta_events) == "response under current user"
    assert done_event["type"] == "turn.completed"
    assert done_event["assistant_message_id"]
    assert done_event["attempt"] == 1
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
    team_scoped_reader_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = _IdempotencyRedis()
    _enable_idempotency_redis(monkeypatch, store)
    platform = _DantePlatform()
    dante_app.state.platform = platform
    _seed_session(reader_key_record.id, "dante-replay")
    headers = {
        "Authorization": f"Bearer {team_scoped_reader_token}",
        "Accept": "text/event-stream",
        "Idempotency-Key": "dante-replay-user-message-1",
    }

    async with _client(dante_app) as client:
        first = await client.post(
            "/sessions/dante-replay/messages",
            json={"content": "Inspect my connection"},
            headers=headers,
        )
        assert first.status_code == 202
        assert (await dante_app.state.inline_chat.run_last())["status"] == "completed"
        first_events = await session_events(client, "dante-replay", team_scoped_reader_token)
        assert first_events[-1]["type"] == "turn.completed"
        consumer_visible_before_loss = [
            event for event in first_events[:-1] if event["type"] == "assistant.delta"
        ]
        assert "".join(event["delta"] for event in consumer_visible_before_loss) == (
            "response under current user"
        )

        replay = await client.post(
            "/sessions/dante-replay/messages",
            json={"content": "Inspect my connection"},
            headers=headers,
        )

    assert replay.headers["x-idempotency-replayed"] == "true"
    assert replay.text == first.text
    assert len(platform.calls) == 1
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
    team_scoped_reader_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = _IdempotencyRedis()
    _enable_idempotency_redis(monkeypatch, store)
    platform = _BlockingDantePlatform()
    dante_app.state.platform = platform
    _seed_session(reader_key_record.id, "dante-concurrent")
    headers = {
        "Authorization": f"Bearer {team_scoped_reader_token}",
        "Accept": "text/event-stream",
        "Idempotency-Key": "dante-concurrent-message-1",
    }

    async with _client(dante_app) as client:
        first = await client.post(
            "/sessions/dante-concurrent/messages",
            json={"content": "Inspect once"},
            headers=headers,
        )
        assert first.status_code == 202
        worker = asyncio.create_task(dante_app.state.inline_chat.run_last())
        await asyncio.wait_for(platform.started.wait(), timeout=10)
        try:
            duplicate = await client.post(
                "/sessions/dante-concurrent/messages",
                json={"content": "Inspect once"},
                headers=headers,
            )
            assert duplicate.status_code == 202
            assert duplicate.headers["x-idempotency-replayed"] == "true"
            assert duplicate.text == first.text
            assert len(platform.calls) == 1
        finally:
            platform.release.set()
        assert (await asyncio.wait_for(worker, timeout=10))["status"] == "completed"
        replay = await client.post(
            "/sessions/dante-concurrent/messages",
            json={"content": "Inspect once"},
            headers=headers,
        )

    assert first.status_code == 202
    assert replay.headers["x-idempotency-replayed"] == "true"
    assert replay.text == first.text
    assert len(platform.calls) == 1
    with session_scope() as session:
        rows = list(session.exec(
            select(SessionMessageRecord).where(SessionMessageRecord.session_id == "dante-concurrent")
        ).all())
    assert [row.role for row in rows].count("user") == 1
    assert [row.role for row in rows].count("assistant") == 1
    assert len(rows) == 2


@pytest.mark.asyncio
async def test_real_asgi_disconnect_finishes_once_and_replays(dante_app: FastAPI,
reader_key_record: Any,
team_scoped_reader_token: str,
monkeypatch: pytest.MonkeyPatch,) -> None:
    store = _IdempotencyRedis()
    _enable_idempotency_redis(monkeypatch, store)
    platform = _BlockingDantePlatform()
    dante_app.state.platform = platform
    _seed_session(reader_key_record.id, "dante-disconnect")
    headers = {
        "Authorization": f"Bearer {team_scoped_reader_token}",
        "Accept": "text/event-stream",
        "Idempotency-Key": "dante-disconnect-message-1",
    }

    async def finite_stream(**kwargs):  # noqa: ARG001
        yield "id: 1\nevent: turn.started\ndata: {}\n\n"

    monkeypatch.setattr(session_router, "stream_campaign_events", finite_stream)
    async with _client(dante_app) as client:
        first = await client.post(
            "/sessions/dante-disconnect/messages",
            json={"content": "Inspect after disconnect"},
            headers=headers,
        )
        assert first.status_code == 202
        assert b"turn.completed" not in first.content
        worker = asyncio.create_task(dante_app.state.inline_chat.run_last())
        await asyncio.wait_for(platform.started.wait(), timeout=10)
        async with client.stream(
            "GET",
            "/sessions/dante-disconnect/events",
            headers={
                "Authorization": f"Bearer {team_scoped_reader_token}",
                "Accept": "text/event-stream",
            },
        ) as stream:
            assert stream.status_code == 200
            assert stream.headers["content-type"].startswith("text/event-stream")
        assert not worker.done()
        platform.release.set()
        assert (await asyncio.wait_for(worker, timeout=10))["status"] == "completed"
        replay = await client.post(
            "/sessions/dante-disconnect/messages",
            json={"content": "Inspect after disconnect"},
            headers=headers,
        )
        events = await session_events(client, "dante-disconnect", team_scoped_reader_token)

    assert replay.headers["x-idempotency-replayed"] == "true"
    assert replay.text == first.text
    done_events = [event for event in events if event["type"] == "turn.completed"]
    assert len(done_events) == 1
    assert "".join(event["delta"] for event in events if event["type"] == "assistant.delta") == "partial reply"
    assert len(platform.calls) == 1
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
    team_scoped_reader_token: str,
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
                headers={"Authorization": f"Bearer {team_scoped_reader_token}"},
            )
            assert response.status_code == 202
            assert (await dante_app.state.inline_chat.run_last())["status"] == "completed"

    first, second = platform.calls
    assert first["query"] == second["query"]
    assert first["history"] == second["history"] == []
    assert first["session_id"] != second["session_id"]
    assert first["execution_id"] != second["execution_id"]
    assert first["execution_id"] == _user_message_id("dante-independent-a")
    assert second["execution_id"] == _user_message_id("dante-independent-b")
