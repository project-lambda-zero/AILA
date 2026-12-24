"""Deep-review tests for durable session submission, worker execution, and replay.

Covers Accept-independent 202 submission, GET event-stream negotiation,
post-commit persistence/events, deletion races at service/worker boundaries,
user isolation, and terminal assistant action envelopes.
"""
from __future__ import annotations

import time
from collections.abc import AsyncGenerator
from unittest.mock import AsyncMock, MagicMock

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlmodel import select

import aila.api.routers.sessions as session_router
from aila.api.app import create_app
from aila.platform.agents.dante import DanteReply
from aila.platform.contracts._common import utc_now
from aila.storage.database import session_scope
from aila.storage.db_models import SessionMessageRecord, SessionOperationRecord, SessionRecord
from tests.api.session_chat_contract import InlineChatSubmissions, session_events

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _seed_session(
    user_id: str,
    session_id: str = "sess-deep-001",
    title: str = "Deep Review",
    team_id: str | None = None,
) -> SessionRecord:
    """Insert a SessionRecord into the test database."""
    record = SessionRecord(
        id=session_id,
        user_id=user_id,
        team_id=team_id,
        title=title,
        created_at=utc_now(),
    )
    with session_scope() as db:
        db.add(record)
        db.commit()
        db.refresh(record)
    return record


async def _run_inline(client: AsyncClient) -> dict:
    return await client._transport.app.state.inline_chat.run_last()


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------


@pytest_asyncio.fixture(scope="function")
async def async_client_with_platform(
    test_db,
    monkeypatch,
) -> AsyncGenerator[tuple[AsyncClient, MagicMock], None]:
    """Async HTTP client with a stub Dante console reply.

    Both SSE and JSON paths consume the same reply text and generic action list.
    """
    stub_platform = MagicMock()
    stub_platform.console_reply = AsyncMock(
        return_value=DanteReply(text="test response from platform")
    )

    app = create_app()
    app.state.platform = stub_platform
    app.state.start_time = time.monotonic()
    app.state.inline_chat = InlineChatSubmissions().install(monkeypatch, app)

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        yield client, stub_platform


# ---------------------------------------------------------------------------
# Group 1: SSE content negotiation
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_sse_content_negotiation_returns_event_stream(
    async_client_with_platform: tuple[AsyncClient, MagicMock],
    admin_key_record,
    admin_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """POST submits JSON 202; GET events negotiates a replayable SSE stream."""
    client, _platform = async_client_with_platform
    _seed_session(user_id=admin_key_record.id, session_id="sess-sse-cn-001")

    resp = await client.post(
        "/sessions/sess-sse-cn-001/messages",
        json={"content": "hello"},
        headers={
            "Authorization": f"Bearer {admin_token}",
            "Accept": "text/event-stream",
        },
    )
    assert resp.status_code == 202
    assert "text/event-stream" not in resp.headers.get("content-type", "")
    async def finite_stream(**kwargs):  # noqa: ARG001
        yield "id: 1\nevent: turn.queued\ndata: {}\n\n"

    monkeypatch.setattr(session_router, "stream_campaign_events", finite_stream)
    stream = await client.get(
        "/sessions/sess-sse-cn-001/events",
        headers={
            "Authorization": f"Bearer {admin_token}",
            "Accept": "text/event-stream",
        },
    )
    assert stream.status_code == 200
    assert "text/event-stream" in stream.headers.get("content-type", "")
    assert "event: turn.queued" in stream.text


@pytest.mark.asyncio
async def test_json_content_negotiation_returns_json(
    async_client_with_platform: tuple[AsyncClient, MagicMock],
    admin_key_record,
    admin_token: str,
) -> None:
    """POST without Accept: text/event-stream returns JSON response."""
    client, _platform = async_client_with_platform
    _seed_session(user_id=admin_key_record.id, session_id="sess-json-cn-001")

    resp = await client.post(
        "/sessions/sess-json-cn-001/messages",
        json={"content": "hello"},
        headers={
            "Authorization": f"Bearer {admin_token}",
            "Accept": "application/json",
        },
    )
    assert resp.status_code == 202
    data = resp.json()["data"]
    assert data["message"]["role"] == "user"
    assert data["message"]["content"] == "hello"
    assert data["turn"]["status"] == "queued"


@pytest.mark.asyncio
async def test_sse_accept_header_variations(
    async_client_with_platform: tuple[AsyncClient, MagicMock],
    admin_key_record,
    admin_token: str,
) -> None:
    """Verify Accept header dispatching: text/event-stream -> SSE, others -> JSON."""
    client, _platform = async_client_with_platform

    # SSE path
    _seed_session(user_id=admin_key_record.id, session_id="sess-var-001")
    resp_sse = await client.post(
        "/sessions/sess-var-001/messages",
        json={"content": "hello"},
        headers={
            "Authorization": f"Bearer {admin_token}",
            "Accept": "text/event-stream",
        },
    )
    assert resp_sse.status_code == 202
    assert "text/event-stream" not in resp_sse.headers.get("content-type", "")

    # JSON path (application/json)
    _seed_session(user_id=admin_key_record.id, session_id="sess-var-002")
    resp_json = await client.post(
        "/sessions/sess-var-002/messages",
        json={"content": "hello"},
        headers={
            "Authorization": f"Bearer {admin_token}",
            "Accept": "application/json",
        },
    )
    assert resp_json.status_code == 202
    assert resp_json.json()["data"]["message"]["role"] == "user"

    # Missing Accept header -> JSON path
    _seed_session(user_id=admin_key_record.id, session_id="sess-var-003")
    resp_no_accept = await client.post(
        "/sessions/sess-var-003/messages",
        json={"content": "hello"},
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp_no_accept.status_code == 202
    assert resp_no_accept.json()["data"]["message"]["role"] == "user"


# ---------------------------------------------------------------------------
# Group 2: Message persistence after SSE stream
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_sse_persists_assistant_message(
    async_client_with_platform: tuple[AsyncClient, MagicMock],
    admin_key_record,
    admin_token: str,
) -> None:
    """After SSE stream completes, GET /messages returns both user and assistant messages."""
    client, _platform = async_client_with_platform
    _seed_session(user_id=admin_key_record.id, session_id="sess-persist-sse-001")

    # Send message via SSE
    resp = await client.post(
        "/sessions/sess-persist-sse-001/messages",
        json={"content": "What is AILA?"},
        headers={
            "Authorization": f"Bearer {admin_token}",
            "Accept": "text/event-stream",
        },
    )
    assert resp.status_code == 202
    assert (await _run_inline(client))["status"] == "completed"

    # Verify persistence via GET
    resp_get = await client.get(
        "/sessions/sess-persist-sse-001/messages",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp_get.status_code == 200
    data = resp_get.json()["data"]
    assert data["total"] == 2
    roles = [item["role"] for item in data["items"]]
    assert "user" in roles
    assert "assistant" in roles
    contents = [item["content"] for item in data["items"]]
    assert "What is AILA?" in contents
    assert "test response from platform" in contents


@pytest.mark.asyncio
async def test_json_path_persists_both_messages(
    async_client_with_platform: tuple[AsyncClient, MagicMock],
    admin_key_record,
    admin_token: str,
) -> None:
    """JSON path: after POST, GET /messages returns user + assistant messages."""
    client, _platform = async_client_with_platform
    _seed_session(user_id=admin_key_record.id, session_id="sess-persist-json-001")

    # Send message via JSON path
    resp = await client.post(
        "/sessions/sess-persist-json-001/messages",
        json={"content": "Tell me about CVEs"},
        headers={
            "Authorization": f"Bearer {admin_token}",
            "Accept": "application/json",
        },
    )
    assert resp.status_code == 202
    assert (await _run_inline(client))["status"] == "completed"

    # Verify persistence via GET
    resp_get = await client.get(
        "/sessions/sess-persist-json-001/messages",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp_get.status_code == 200
    data = resp_get.json()["data"]
    assert data["total"] == 2
    roles = [item["role"] for item in data["items"]]
    assert roles == ["user", "assistant"]


@pytest.mark.asyncio
@pytest.mark.parametrize("accept", ["application/json", "text/event-stream"])
async def test_message_events_follow_commits_and_exclude_content(
    async_client_with_platform: tuple[AsyncClient, MagicMock],
    admin_key_record,
    admin_token: str,
    monkeypatch: pytest.MonkeyPatch,
    accept: str,
) -> None:
    client, _platform = async_client_with_platform
    session_id = f"sess-events-{accept.rsplit('/', maxsplit=1)[-1]}"
    _seed_session(user_id=admin_key_record.id, session_id=session_id)
    observed: list[tuple[str, str, dict[str, str]]] = []

    async def _observe(
        user_id: str,
        event_type: str,
        data: dict,
        *,
        team_id: str | None,
    ) -> None:
        assert team_id is None
        with session_scope() as db:
            stored = db.get(SessionMessageRecord, data["message_id"])
            assert stored is not None, "event fired before its message commit"
            assert stored.session_id == session_id
        observed.append((user_id, event_type, data))

    monkeypatch.setattr(session_router, "emit_platform_event", _observe)
    response = await client.post(
        f"/sessions/{session_id}/messages",
        json={"content": "private objective text"},
        headers={
            "Authorization": f"Bearer {admin_token}",
            "Accept": accept,
        },
    )

    assert response.status_code == 202
    assert (await _run_inline(client))["status"] == "completed"
    assert [(user_id, event_type) for user_id, event_type, _ in observed] == [
        (admin_key_record.id, session_router.SESSION_MESSAGE_CHANGED),
    ]
    assert [data["role"] for _, _, data in observed] == ["user"]
    for _, _, data in observed:
        assert data["session_id"] == session_id
        assert data["change"] == "created"
        assert set(data) == {"session_id", "message_id", "role", "change"}
        assert "private objective text" not in str(data)
        assert "test response from platform" not in str(data)
    durable_events = await session_events(client, session_id, admin_token)
    completed = [event for event in durable_events if event["type"] == "turn.completed"]
    assert len(completed) == 1
    assert "private objective text" not in str(completed[0])
    assert "test response from platform" not in str(completed[0])
    with session_scope() as db:
        assert db.get(SessionMessageRecord, completed[0]["assistant_message_id"]) is not None


@pytest.mark.asyncio
async def test_failed_assistant_persistence_emits_no_completion_event(
    async_client_with_platform: tuple[AsyncClient, MagicMock],
    admin_key_record,
    admin_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _platform = async_client_with_platform
    session_id = "sess-events-rollback"
    _seed_session(user_id=admin_key_record.id, session_id=session_id)
    observed: list[dict] = []

    async def _observe(
        _user_id: str,
        _event_type: str,
        data: dict,
        *,
        team_id: str | None,
    ) -> None:
        assert team_id is None
        observed.append(data)

    def _fail_before_assistant_commit(*args, **kwargs) -> None:
        raise RuntimeError("assistant transaction failed")

    monkeypatch.setattr(session_router, "emit_platform_event", _observe)
    monkeypatch.setattr(session_router, "record_audit_event", _fail_before_assistant_commit)

    response = await client.post(
        f"/sessions/{session_id}/messages",
        json={"content": "private objective text"},
        headers={
            "Authorization": f"Bearer {admin_token}",
            "Accept": "application/json",
        },
    )

    assert response.status_code == 500
    assert [data["role"] for data in observed] == ["user"]
    with session_scope() as db:
        assistant = db.exec(
            select(SessionMessageRecord).where(
                SessionMessageRecord.session_id == session_id,
                SessionMessageRecord.role == "assistant",
            )
        ).first()
        assert assistant is None


@pytest.mark.asyncio
async def test_session_deleted_before_streamed_user_insert_returns_404_without_orphans(
    async_client_with_platform: tuple[AsyncClient, MagicMock],
    admin_key_record,
    admin_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _platform = async_client_with_platform
    session_id = "sess-delete-before-user"
    _seed_session(user_id=admin_key_record.id, session_id=session_id)
    original_submit_turn = session_router.submit_turn
    deletion_started = False

    async def _delete_at_user_write_boundary(*args, **kwargs):
        nonlocal deletion_started
        if not deletion_started:
            deletion_started = True
            deleted = await client.delete(
                f"/sessions/{session_id}",
                headers={"Authorization": f"Bearer {admin_token}"},
            )
            assert deleted.status_code == 200
        return await original_submit_turn(*args, **kwargs)

    monkeypatch.setattr(session_router, "submit_turn", _delete_at_user_write_boundary)

    response = await client.post(
        f"/sessions/{session_id}/messages",
        json={"content": "must not be orphaned"},
        headers={
            "Authorization": f"Bearer {admin_token}",
            "Accept": "text/event-stream",
        },
    )

    assert response.status_code == 404
    assert deletion_started
    with session_scope() as db:
        assert db.get(SessionRecord, session_id) is None
        assert list(db.exec(
            select(SessionMessageRecord).where(SessionMessageRecord.session_id == session_id)
        ).all()) == []
        assert list(db.exec(
            select(SessionOperationRecord).where(SessionOperationRecord.session_id == session_id)
        ).all()) == []


@pytest.mark.asyncio
async def test_session_deleted_during_streamed_reply_persists_no_late_assistant(
    async_client_with_platform: tuple[AsyncClient, MagicMock],
    admin_key_record,
    admin_token: str,
) -> None:
    client, platform = async_client_with_platform
    session_id = "sess-delete-before-assistant"
    _seed_session(user_id=admin_key_record.id, session_id=session_id)

    async def _delete_after_user_commit(*_args, **_kwargs):
        with session_scope() as db:
            user_message = db.exec(
                select(SessionMessageRecord).where(
                    SessionMessageRecord.session_id == session_id,
                    SessionMessageRecord.role == "user",
                )
            ).first()
            assert user_message is not None
        deleted = await client.delete(
            f"/sessions/{session_id}",
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert deleted.status_code == 200
        return DanteReply(text="late assistant content")

    platform.console_reply = AsyncMock(side_effect=_delete_after_user_commit)

    response = await client.post(
        f"/sessions/{session_id}/messages",
        json={"content": "generation starts while owned"},
        headers={
            "Authorization": f"Bearer {admin_token}",
            "Accept": "text/event-stream",
        },
    )

    assert response.status_code == 202
    assert (await _run_inline(client))["status"] == "failed"
    events = await client.get(
        f"/sessions/{session_id}/events",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert events.status_code == 404
    with session_scope() as db:
        assert db.get(SessionRecord, session_id) is None
        assert list(db.exec(
            select(SessionMessageRecord).where(SessionMessageRecord.session_id == session_id)
        ).all()) == []
        assert list(db.exec(
            select(SessionOperationRecord).where(SessionOperationRecord.session_id == session_id)
        ).all()) == []


# ---------------------------------------------------------------------------
# Group 3: User isolation across all endpoints
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_teamless_reader_api_key_is_rejected(
    async_client: AsyncClient,
    reader_token: str,
) -> None:
    """Team-less reader API keys are rejected before session authorization."""
    response = await async_client.get(
        "/sessions",
        headers={"Authorization": f"Bearer {reader_token}"},
    )

    assert response.status_code == 403
    assert response.json()["detail"] == "Team membership required."


@pytest.mark.asyncio
async def test_isolation_post_message_json_cross_user(
    async_client_with_platform: tuple[AsyncClient, MagicMock],
    admin_key_record,
    reader_key_record,
    team_scoped_reader_token: str,
) -> None:
    """Reader cannot POST message (JSON path) to admin's session -> 404."""
    client, _platform = async_client_with_platform
    _seed_session(
        user_id=admin_key_record.id,
        session_id="sess-iso-json-001",
        team_id=reader_key_record.team_id,
    )

    resp = await client.post(
        "/sessions/sess-iso-json-001/messages",
        json={"content": "hello"},
        headers={
            "Authorization": f"Bearer {team_scoped_reader_token}",
            "Accept": "application/json",
        },
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_isolation_post_message_sse_cross_user(
    async_client_with_platform: tuple[AsyncClient, MagicMock],
    admin_key_record,
    reader_key_record,
    team_scoped_reader_token: str,
) -> None:
    """Reader cannot POST message (SSE path) to admin's session -> 404."""
    client, _platform = async_client_with_platform
    _seed_session(
        user_id=admin_key_record.id,
        session_id="sess-iso-sse-001",
        team_id=reader_key_record.team_id,
    )

    resp = await client.post(
        "/sessions/sess-iso-sse-001/messages",
        json={"content": "hello"},
        headers={
            "Authorization": f"Bearer {team_scoped_reader_token}",
            "Accept": "text/event-stream",
        },
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_isolation_get_messages_cross_user_after_messages_exist(
    async_client_with_platform: tuple[AsyncClient, MagicMock],
    admin_key_record,
    reader_key_record,
    team_scoped_admin_token: str,
    team_scoped_reader_token: str,
) -> None:
    """Reader cannot GET messages from admin's session even when messages exist."""
    client, _platform = async_client_with_platform
    _seed_session(
        user_id=admin_key_record.id,
        session_id="sess-iso-get-001",
        team_id=reader_key_record.team_id,
    )

    # Admin posts a message (creates messages in DB) in the selected team.
    await client.post(
        "/sessions/sess-iso-get-001/messages",
        json={"content": "admin message"},
        headers={
            "Authorization": f"Bearer {team_scoped_admin_token}",
            "Accept": "application/json",
        },
    )

    # Reader in the same team tries to read admin's session messages -> 404.
    resp = await client.get(
        "/sessions/sess-iso-get-001/messages",
        headers={"Authorization": f"Bearer {team_scoped_reader_token}"},
    )
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_isolation_create_session_scoped_to_user(
    async_client_with_platform: tuple[AsyncClient, MagicMock],
    admin_key_record,
    reader_key_record,
    team_scoped_admin_token: str,
    team_scoped_reader_token: str,
) -> None:
    """Each user's sessions are isolated: cross-user GET returns 404, own returns 200."""
    client, _platform = async_client_with_platform

    # Admin and reader own distinct sessions in the same team.
    _seed_session(
        user_id=admin_key_record.id,
        session_id="sess-scope-admin",
        team_id=reader_key_record.team_id,
    )
    _seed_session(
        user_id=reader_key_record.id,
        session_id="sess-scope-reader",
        team_id=reader_key_record.team_id,
    )

    # Reader cannot see admin's session.
    resp_reader_to_admin = await client.get(
        "/sessions/sess-scope-admin/messages",
        headers={"Authorization": f"Bearer {team_scoped_reader_token}"},
    )
    assert resp_reader_to_admin.status_code == 404

    # Admin cannot see reader's session while operating in the same team.
    resp_admin_to_reader = await client.get(
        "/sessions/sess-scope-reader/messages",
        headers={
            "Authorization": f"Bearer {team_scoped_admin_token}",
        },
    )
    assert resp_admin_to_reader.status_code == 404

    # Each can access their own.
    resp_admin_own = await client.get(
        "/sessions/sess-scope-admin/messages",
        headers={
            "Authorization": f"Bearer {team_scoped_admin_token}",
        },
    )
    assert resp_admin_own.status_code == 200

    resp_reader_own = await client.get(
        "/sessions/sess-scope-reader/messages",
        headers={"Authorization": f"Bearer {team_scoped_reader_token}"},
    )
    assert resp_reader_own.status_code == 200


# ---------------------------------------------------------------------------
# Group 4: Edge cases
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_post_message_sse_nonexistent_session(
    async_client_with_platform: tuple[AsyncClient, MagicMock],
    admin_token: str,
) -> None:
    """SSE path: POST to nonexistent session returns 404 (not 503)."""
    client, _platform = async_client_with_platform

    resp = await client.post(
        "/sessions/fake-nonexistent-id/messages",
        json={"content": "hello"},
        headers={
            "Authorization": f"Bearer {admin_token}",
            "Accept": "text/event-stream",
        },
    )
    assert resp.status_code == 404
    assert "not found" in resp.json()["detail"].lower()


@pytest.mark.asyncio
async def test_post_message_sse_platform_none(
    async_client_with_platform: tuple[AsyncClient, MagicMock],
    admin_key_record,
    admin_token: str,
) -> None:
    """A missing request platform cannot prevent durable turn submission."""
    client, _platform = async_client_with_platform
    client._transport.app.state.platform = None
    _seed_session(user_id=admin_key_record.id, session_id="sess-sse-503-001")

    resp = await client.post(
        "/sessions/sess-sse-503-001/messages",
        json={"content": "hello"},
        headers={
            "Authorization": f"Bearer {admin_token}",
            "Accept": "text/event-stream",
        },
    )
    assert resp.status_code == 202
    assert resp.json()["data"]["turn"]["status"] == "queued"


@pytest.mark.asyncio
async def test_done_sentinel_contains_generic_action_envelope(
    async_client_with_platform: tuple[AsyncClient, MagicMock],
    admin_key_record,
    admin_token: str,
) -> None:
    """Terminal events identify a complete assistant message with generic actions."""
    client, _platform = async_client_with_platform
    _seed_session(user_id=admin_key_record.id, session_id="sess-done-rid-001")

    resp = await client.post(
        "/sessions/sess-done-rid-001/messages",
        json={"content": "hello"},
        headers={
            "Authorization": f"Bearer {admin_token}",
            "Accept": "text/event-stream",
        },
    )
    assert resp.status_code == 202
    result = await _run_inline(client)
    events = await session_events(client, "sess-done-rid-001", admin_token)
    delta_events = [event for event in events if event["type"] == "assistant.delta"]
    assert len(delta_events) >= 1
    done_events = [event for event in events if event["type"] == "turn.completed"]
    assert len(done_events) == 1
    assert done_events[0] == events[-1]
    assert done_events[0]["assistant_message_id"] == result["assistant_message_id"]
    messages = await client.get(
        "/sessions/sess-done-rid-001/messages",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assistant = next(
        item for item in messages.json()["data"]["items"] if item["role"] == "assistant"
    )
    assert assistant["content"] == "test response from platform"
    assert assistant["actions"] == []
    assert assistant["turn_id"] == resp.json()["data"]["turn"]["turn_id"]
