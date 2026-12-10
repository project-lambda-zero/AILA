"""Console identity, operation-context, and SSE tests for Dante sessions."""
from __future__ import annotations

import json
import time
from collections.abc import AsyncGenerator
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


class _DantePlatform:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    async def console_reply(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        return type("Reply", (), {
            "text": "response under current user",
            "actions": [],
        })()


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
    data = response.json()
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
    token_line, done_line = response.text.strip().split("\n\n")[:2]
    token_event = json.loads(token_line.removeprefix("data: "))
    done_event = json.loads(done_line.removeprefix("data: "))
    assert token_event["type"] == "token"
    assert token_event["token"] == "response under current user"
    assert done_event["type"] == "done"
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
