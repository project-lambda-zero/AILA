"""Cross-cutting SSE streaming verification tests (Phase 96, XCUT-04/XCUT-05).

XCUT-04: Scan SSE progress -- catchup before scan, live events, completion,
         late-connect replay, disconnect cleanup.
XCUT-05: Chat SSE streaming -- token streaming, done sentinel, DB persistence,
         content negotiation.

All tests use mocked Redis (ProgressStream) and mocked platform.console_reply() --
no real Redis or LLM required.
"""
from __future__ import annotations

import asyncio
import json
import time
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlmodel import select

from aila.api.app import create_app
from aila.api.auth import issue_jwt_token
from aila.platform.contracts._common import utc_now
from aila.platform.tasks.models import TaskRecord, TaskStatus
from aila.storage.database import session_scope
from aila.storage.db_models import SessionMessageRecord, SessionRecord
from tests.api.session_chat_contract import InlineChatSubmissions, session_events

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _seed_task(
    user_id: str,
    group_id: str,
    task_id: str,
    status: str = TaskStatus.RUNNING,
) -> TaskRecord:
    """Seed a TaskRecord for SSE tests."""
    record = TaskRecord(
        id=task_id,
        user_id=user_id,
        group_id=group_id,
        track="vulnerability",
        fn_path="aila.api.routers.scans.run_platform_handle",
        fn_module="__platform__",
        kwargs_json="{}",
        status=status,
        created_at=utc_now(),
        started_at=utc_now(),
    )
    with session_scope() as db:
        db.add(record)
        db.commit()
        db.refresh(record)
    return record


def _seed_session(user_id: str, session_id: str = "sess-sse-001") -> SessionRecord:
    """Seed a SessionRecord for chat SSE tests."""
    record = SessionRecord(
        id=session_id,
        user_id=user_id,
        title="SSE test session",
    )
    with session_scope() as db:
        db.add(record)
        db.commit()
        db.refresh(record)
    return record


def _parse_sse_data_lines(text: str) -> list[dict]:
    """Extract and parse all SSE data lines from response text."""
    lines = [ln for ln in text.splitlines() if ln.startswith("data:")]
    return [json.loads(ln.removeprefix("data:").strip()) for ln in lines]


async def _async_iter(items):
    """Return a real async iterator over ``items``.

    The scan SSE route consumes stream_events with ``async for``, so mocked
    return values must be async-iterable -- a plain ``iter([...])`` raises
    TypeError inside the route. Callers set ``instance.stream_events.return_value
    = _async_iter([...])``. Each field dict is paired with a synthetic Redis
    stream id, matching ``ProgressStream.stream_events``'s ``(id, fields)``.
    """
    for n, item in enumerate(items, start=100):
        yield f"{n}-0", item


def _with_ids(items: list[dict]) -> list[tuple[str, dict]]:
    """Pair catchup field dicts with synthetic stream ids (``catchup`` shape)."""
    return [(f"{n}-0", item) for n, item in enumerate(items, start=1)]


def _make_platform_stub_with_redis() -> MagicMock:
    """Create a stub platform whose config_registry.get returns a Redis URL."""
    stub = MagicMock()
    stub.runtime.config_registry.get.return_value = "redis://localhost:6379"
    return stub


def _make_platform_stub_with_console_reply(tokens: list[str]) -> MagicMock:
    """Return a console stub that emits real callback deltas before resolving."""
    stub = MagicMock()

    def _console_reply(query: str, **kwargs):  # noqa: ARG001
        on_delta = kwargs.get("on_delta")
        if on_delta is not None:
            for token in tokens:
                on_delta(token)
        result = MagicMock()
        result.text = "".join(tokens)
        result.actions = []
        return result

    stub.console_reply = AsyncMock(side_effect=_console_reply)
    stub.runtime.config_registry.get.return_value = "redis://localhost:6379"
    return stub


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------


@pytest_asyncio.fixture
async def scan_sse_client(test_db, admin_key_record):
    """AsyncClient with stub platform for scan SSE tests."""
    app = create_app()
    app.state.platform = _make_platform_stub_with_redis()
    app.state.start_time = time.monotonic()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as c:
        yield c, admin_key_record


@pytest_asyncio.fixture
async def chat_sse_client(test_db, admin_key_record, monkeypatch):
    """AsyncClient with stub platform for chat SSE tests."""
    tokens = ["Hello", " there", ", how", " can", " I", " help?"]
    app = create_app()
    app.state.platform = _make_platform_stub_with_console_reply(tokens)
    app.state.start_time = time.monotonic()
    inline = InlineChatSubmissions().install(monkeypatch, app)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as c:
        yield c, admin_key_record, inline


# ===========================================================================
# XCUT-04: Scan SSE Progress
# ===========================================================================


class TestScanSSECatchupBeforeScan:
    """XCUT-04.1: Connecting to SSE with pre-existing events replays them all."""

    @pytest.mark.asyncio
    async def test_catchup_replays_all_preexisting_events(self, scan_sse_client) -> None:
        """Catchup replays 3 pre-existing events before any live events."""
        client, key = scan_sse_client
        token, _ = issue_jwt_token(key)
        _seed_task(user_id=key.id, group_id="admin", task_id="scan-catchup-001")

        preexisting_events = [
            {"stage": "init", "message": "Initializing", "percent": "0", "timestamp": "2026-01-01T00:00:00+00:00"},
            {"stage": "inventory", "message": "Collecting", "percent": "25", "timestamp": "2026-01-01T00:00:01+00:00"},
            {"stage": "advisory", "message": "Resolving", "percent": "50", "timestamp": "2026-01-01T00:00:02+00:00"},
        ]

        # Route short-circuits when Redis pool is unavailable (returns a single
        # advisory message with no stage/percent), so force pool_available True
        # for these mocked tests.
        with patch("aila.api.routers.scans.pool_available", return_value=True), \
                patch("aila.api.routers.scans.ProgressStream") as mock_ps:
            instance = mock_ps.return_value
            # catchup is awaited by the route -> must be AsyncMock.
            instance.catchup = AsyncMock(return_value=_with_ids(preexisting_events))
            # stream_events is consumed with `async for` -> must be a real async
            # generator, not iter([...]).
            instance.stream_events.return_value = _async_iter([])

            resp = await client.get(
                "/scans/scan-catchup-001/events",
                headers={"Authorization": f"Bearer {token}"},
            )

        assert resp.status_code == 200
        events = _parse_sse_data_lines(resp.text)
        # Route emits a synthetic "Connected" event first, then catchup events.
        assert len(events) == 1 + 3, f"Expected 1 Connected + 3 catchup events, got {len(events)}"
        assert events[0]["stage"] == "stream"
        assert events[0]["message"] == "Connected"
        assert events[1]["stage"] == "init"
        assert events[2]["stage"] == "inventory"
        assert events[3]["stage"] == "advisory"
        # Verify catchup was called with correct args.
        instance.catchup.assert_awaited_once_with("scan-catchup-001", "0")


class TestScanSSELiveEvents:
    """XCUT-04.2: stream_events yields per-stage events in order."""

    @pytest.mark.asyncio
    async def test_live_events_delivered_in_order(self, scan_sse_client) -> None:
        """Live events from stream_events appear as SSE data lines in correct order."""
        client, key = scan_sse_client
        token, _ = issue_jwt_token(key)
        _seed_task(user_id=key.id, group_id="admin", task_id="scan-live-001")

        live_events = [
            {"stage": "scoring", "message": "Scoring CVEs", "percent": "60", "timestamp": "t1"},
            {"stage": "reporting", "message": "Generating report", "percent": "80", "timestamp": "t2"},
            {"stage": "done", "message": "Complete", "percent": "100", "timestamp": "t3"},
        ]

        with patch("aila.api.routers.scans.pool_available", return_value=True), \
                patch("aila.api.routers.scans.ProgressStream") as mock_ps:
            instance = mock_ps.return_value
            instance.catchup = AsyncMock(return_value=[])
            instance.stream_events.return_value = _async_iter(live_events)

            resp = await client.get(
                "/scans/scan-live-001/events",
                headers={"Authorization": f"Bearer {token}"},
            )

        events = _parse_sse_data_lines(resp.text)
        # 1 synthetic Connected event + 3 live events.
        assert len(events) == 1 + 3
        assert [e["stage"] for e in events] == ["stream", "scoring", "reporting", "done"]
        assert events[3]["percent"] == "100"


class TestScanSSECompletion:
    """XCUT-04.3: Stream closes cleanly when stream_events exhausts."""

    @pytest.mark.asyncio
    async def test_stream_closes_on_generator_exhaustion(self, scan_sse_client) -> None:
        """When stream_events() raises StopIteration, the SSE stream ends cleanly with 200."""
        client, key = scan_sse_client
        token, _ = issue_jwt_token(key)
        _seed_task(user_id=key.id, group_id="admin", task_id="scan-done-001")

        with patch("aila.api.routers.scans.pool_available", return_value=True), \
                patch("aila.api.routers.scans.ProgressStream") as mock_ps:
            instance = mock_ps.return_value
            instance.catchup = AsyncMock(return_value=_with_ids([
                {"stage": "done", "message": "Complete", "percent": "100", "timestamp": "t"}
            ]))
            instance.stream_events.return_value = _async_iter([])  # empty = done

            resp = await client.get(
                "/scans/scan-done-001/events",
                headers={"Authorization": f"Bearer {token}"},
            )

        assert resp.status_code == 200
        events = _parse_sse_data_lines(resp.text)
        # 1 synthetic Connected + 1 catchup event; stream_events is empty.
        assert len(events) == 1 + 1
        assert events[0]["stage"] == "stream"
        assert events[1]["percent"] == "100"


class TestScanSSELateConnect:
    """XCUT-04.4: Late-connecting replays from the beginning then gets live events."""

    @pytest.mark.asyncio
    async def test_late_connect_replays_then_continues(self, scan_sse_client) -> None:
        """Client connecting after scan already in progress gets catchup + live events."""
        client, key = scan_sse_client
        token, _ = issue_jwt_token(key)
        _seed_task(user_id=key.id, group_id="admin", task_id="scan-late-001")

        # 2 events already happened before client connected
        catchup_events = [
            {"stage": "init", "message": "Started", "percent": "0", "timestamp": "t0"},
            {"stage": "inventory", "message": "Collecting", "percent": "30", "timestamp": "t1"},
        ]
        # 1 live event arrives after connection
        live_event = {"stage": "scoring", "message": "Scoring", "percent": "70", "timestamp": "t2"}

        with patch("aila.api.routers.scans.pool_available", return_value=True), \
                patch("aila.api.routers.scans.ProgressStream") as mock_ps:
            instance = mock_ps.return_value
            instance.catchup = AsyncMock(return_value=_with_ids(catchup_events))
            instance.stream_events.return_value = _async_iter([live_event])

            resp = await client.get(
                "/scans/scan-late-001/events?last_id=0",
                headers={"Authorization": f"Bearer {token}"},
            )

        events = _parse_sse_data_lines(resp.text)
        # 1 synthetic Connected + 2 catchup + 1 live event.
        assert len(events) == 1 + 2 + 1, "Expected Connected + 2 catchup + 1 live event"
        assert events[0]["stage"] == "stream"
        # Catchup comes first (after Connected)
        assert events[1]["stage"] == "init"
        assert events[2]["stage"] == "inventory"
        # Then live
        assert events[3]["stage"] == "scoring"

    @pytest.mark.asyncio
    async def test_late_connect_default_last_id_is_zero(self, scan_sse_client) -> None:
        """Default last_id='0' means replay from the beginning of the stream."""
        client, key = scan_sse_client
        token, _ = issue_jwt_token(key)
        _seed_task(user_id=key.id, group_id="admin", task_id="scan-late-default-001")

        with patch("aila.api.routers.scans.pool_available", return_value=True), \
                patch("aila.api.routers.scans.ProgressStream") as mock_ps:
            instance = mock_ps.return_value
            instance.catchup = AsyncMock(return_value=[])
            instance.stream_events.return_value = _async_iter([])

            resp = await client.get(
                "/scans/scan-late-default-001/events",  # no ?last_id param
                headers={"Authorization": f"Bearer {token}"},
            )

        assert resp.status_code == 200
        # Verify catchup was called with default '0'.
        instance.catchup.assert_awaited_once_with("scan-late-default-001", "0")
        # The live read resumes after the newest replayed stream id; with an
        # empty catchup that is the requested last_id itself, so no event
        # written between catchup and XREAD is lost and none is repeated.
        instance.stream_events.assert_called_once_with("scan-late-default-001", "0")


class TestScanSSEDisconnectCleanup:
    """XCUT-04.5: No leaked server resources after client disconnect."""

    @pytest.mark.asyncio
    async def test_stream_events_generator_finite_no_leak(self, scan_sse_client) -> None:
        """Verify stream_events generator is consumed and exhausted (no infinite loop).

        A finite generator proves no server-side resource leak: when it returns,
        the async generator in _sse_generator() breaks its while loop and the
        StreamingResponse terminates.
        """
        client, key = scan_sse_client
        token, _ = issue_jwt_token(key)
        _seed_task(user_id=key.id, group_id="admin", task_id="scan-cleanup-001")

        events_yielded = []

        # Must be an async generator: the route consumes stream_events with
        # `async for`, which rejects a plain sync generator.
        async def _tracking_agen():
            event = {"stage": "s", "message": "m", "percent": "10", "timestamp": "t"}
            events_yielded.append(event)
            yield "1-0", event
            # Generator exhausts here -- no infinite loop

        with patch("aila.api.routers.scans.pool_available", return_value=True), \
                patch("aila.api.routers.scans.ProgressStream") as mock_ps:
            instance = mock_ps.return_value
            instance.catchup = AsyncMock(return_value=[])
            instance.stream_events.return_value = _tracking_agen()

            resp = await client.get(
                "/scans/scan-cleanup-001/events",
                headers={"Authorization": f"Bearer {token}"},
            )

        assert resp.status_code == 200
        assert len(events_yielded) == 1, "Generator should have yielded exactly once then stopped"
        sse_events = _parse_sse_data_lines(resp.text)
        # 1 synthetic Connected + 1 live event from the tracking generator.
        assert len(sse_events) == 1 + 1

    @pytest.mark.asyncio
    async def test_catchup_exception_does_not_crash(self, scan_sse_client) -> None:
        """If catchup() raises, the SSE stream continues to live events gracefully."""
        client, key = scan_sse_client
        token, _ = issue_jwt_token(key)
        _seed_task(user_id=key.id, group_id="admin", task_id="scan-catchup-err-001")

        live_event = {"stage": "scan", "message": "Scanning", "percent": "50", "timestamp": "t"}

        with patch("aila.api.routers.scans.pool_available", return_value=True), \
                patch("aila.api.routers.scans.ProgressStream") as mock_ps:
            instance = mock_ps.return_value
            instance.catchup = AsyncMock(side_effect=ConnectionError("Redis connection lost"))
            instance.stream_events.return_value = _async_iter([live_event])

            resp = await client.get(
                "/scans/scan-catchup-err-001/events",
                headers={"Authorization": f"Bearer {token}"},
            )

        assert resp.status_code == 200
        events = _parse_sse_data_lines(resp.text)
        # Catchup raised, but Connected event + live event should still land.
        assert len(events) == 1 + 1
        assert events[0]["stage"] == "stream"
        assert events[1]["stage"] == "scan"


# ===========================================================================
# XCUT-05: Chat SSE Streaming
# ===========================================================================


class TestChatSSEDeltaStreaming:
    """XCUT-05.1: Provider deltas reach the consumer before durable completion."""

    @pytest.mark.asyncio
    async def test_provider_deltas_stream_without_duplication(self, chat_sse_client) -> None:
        """POST with Accept: text/event-stream preserves every model delta."""
        client, key, inline = chat_sse_client
        token, _ = issue_jwt_token(key)
        _seed_session(key.id, "sess-tokens-001")

        resp = await client.post(
            "/sessions/sess-tokens-001/messages",
            json={"content": "Hello"},
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "text/event-stream",
                "Idempotency-Key": "sess-tokens-001-message-1",
            },
        )

        assert resp.status_code == 202
        assert "text/event-stream" not in resp.headers.get("content-type", "")
        assert (await inline.run_last())["status"] == "completed"
        events = await session_events(client, "sess-tokens-001", token)

        expected = ["Hello", " there", ", how", " can", " I", " help?"]
        delta_events = [event for event in events if event["type"] == "assistant.delta"]
        assert len(delta_events) >= 1
        assert "".join(event["delta"] for event in delta_events) == "".join(expected)
        assert "Hello there, how can I help?" == "".join(expected)
        assert events[-1]["type"] == "turn.completed"
        assistant_id = events[-1]["assistant_message_id"]
        messages = await client.get(
            "/sessions/sess-tokens-001/messages",
            headers={"Authorization": f"Bearer {token}"},
        )
        assistant = next(
            item for item in messages.json()["data"]["items"]
            if item["message_id"] == assistant_id
        )
        assert assistant["content"] == "Hello there, how can I help?"


class TestChatSSEDoneSentinel:
    """XCUT-05.2: Done sentinel emitted after all tokens."""

    @pytest.mark.asyncio
    async def test_done_sentinel_emitted_at_end(self, chat_sse_client) -> None:
        """The last replayed event is the worker's turn.completed transition."""
        client, key, inline = chat_sse_client
        token, _ = issue_jwt_token(key)
        _seed_session(key.id, "sess-done-001")

        resp = await client.post(
            "/sessions/sess-done-001/messages",
            json={"content": "Test"},
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "text/event-stream",
            },
        )

        assert resp.status_code == 202
        assert (await inline.run_last())["status"] == "completed"
        events = await session_events(client, "sess-done-001", token)
        done_events = [event for event in events if event["type"] == "turn.completed"]
        assert len(done_events) == 1, f"Expected exactly 1 terminal event, got {len(done_events)}"

        done = done_events[0]
        assert done["turn_id"] == resp.json()["data"]["turn"]["turn_id"]
        assert done["attempt"] == 1
        assert done["assistant_message_id"]
        assert events[-1] == done


class TestChatSSEDBPersistence:
    """XCUT-05.3: Full assistant message persisted to DB after stream completes."""

    @pytest.mark.asyncio
    async def test_assistant_message_persisted_after_stream(self, chat_sse_client) -> None:
        """After SSE stream ends, the complete message is in SessionMessageRecord."""
        client, key, inline = chat_sse_client
        token, _ = issue_jwt_token(key)
        _seed_session(key.id, "sess-persist-001")

        resp = await client.post(
            "/sessions/sess-persist-001/messages",
            json={"content": "Persist test"},
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "text/event-stream",
            },
        )
        assert resp.status_code == 202
        assert (await inline.run_last())["status"] == "completed"
        def _check_messages():
            with session_scope() as db:
                stmt = (
                    select(SessionMessageRecord)
                    .where(SessionMessageRecord.session_id == "sess-persist-001")
                    .order_by(SessionMessageRecord.created_at)
                )
                return list(db.exec(stmt).all())

        messages = await asyncio.to_thread(_check_messages)

        # Should have user message + assistant message
        assert len(messages) == 2, f"Expected 2 messages (user + assistant), got {len(messages)}"
        user_msg = messages[0]
        asst_msg = messages[1]

        assert user_msg.role == "user"
        assert user_msg.content == "Persist test"

        assert asst_msg.role == "assistant"
        assert asst_msg.content == "Hello there, how can I help?"
        turn_id = resp.json()["data"]["turn"]["turn_id"]
        assert asst_msg.run_id == f"inline-{turn_id}-1"


class TestChatSSEContentNegotiation:
    """XCUT-05.4: Same endpoint returns JSON without Accept: text/event-stream."""

    @pytest.mark.asyncio
    async def test_json_response_without_sse_accept(self, chat_sse_client) -> None:
        """POST without Accept: text/event-stream returns JSON SessionMessageResponse."""
        client, key, inline = chat_sse_client
        token, _ = issue_jwt_token(key)
        _seed_session(key.id, "sess-json-001")

        resp = await client.post(
            "/sessions/sess-json-001/messages",
            json={"content": "No streaming please"},
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/json",
            },
        )

        assert resp.status_code == 202
        data = resp.json()["data"]
        assert data["created"] is True
        assert data["turn"]["status"] == "queued"
        assert data["message"]["role"] == "user"
        assert data["message"]["content"] == "No streaming please"
        assert data["cursor"] >= 1
        assert "text/event-stream" not in resp.headers.get("content-type", "")
