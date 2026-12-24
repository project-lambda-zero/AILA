"""POST message transport tests for durable 202 submission (TASK-04 successor)."""
from __future__ import annotations

import time
from unittest.mock import MagicMock

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlmodel import select

from aila.api.app import create_app
from aila.api.auth import issue_jwt_token
from aila.api.routers import sessions as session_router
from aila.platform.contracts._common import utc_now
from aila.platform.sessions.attachments import SessionAttachmentService
from aila.platform.sessions.service import ask_question, start_turn
from aila.storage.database import async_session_scope, session_scope
from aila.storage.db_models import (
    ApiKeyRecord,
    SessionAttachmentRecord,
    SessionMessageRecord,
    SessionRecord,
)


def _seed_session(key: ApiKeyRecord, session_id: str = "sess-test-001") -> SessionRecord:
    record = SessionRecord(
        id=session_id,
        user_id=key.id,
        title="Test session",
        created_at=utc_now(),
    )
    with session_scope() as db:
        db.add(record)
        db.commit()
        db.refresh(record)
    return record


async def _accept_existing_turn(turn, task_kwargs, auth):  # noqa: ARG001
    return turn


@pytest_asyncio.fixture
async def client_with_queue(test_db, admin_key_record, monkeypatch):
    monkeypatch.setattr(session_router, "_enqueue_turn", _accept_existing_turn)
    app = create_app()
    app.state.platform = MagicMock()
    app.state.start_time = time.monotonic()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
        yield client, admin_key_record


@pytest.mark.asyncio
async def test_chat_non_streaming_returns_202_turn(
    client_with_queue,
):
    client, key = client_with_queue
    token, _ = issue_jwt_token(key)
    _seed_session(key, "sess-json-001")

    response = await client.post(
        "/sessions/sess-json-001/messages",
        json={"content": "Hello"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 202, response.text
    payload = response.json()["data"]
    assert payload["created"] is True
    assert payload["turn"]["status"] == "queued"
    assert payload["message"]["role"] == "user"
    assert payload["message"]["content"] == "Hello"
    assert payload["cursor"] >= 1


@pytest.mark.asyncio
async def test_turn_cancel_enforces_optional_attempt_fence(client_with_queue):
    client, key = client_with_queue
    token, _ = issue_jwt_token(key)
    _seed_session(key, "sess-cancel-001")
    headers = {"Authorization": f"Bearer {token}"}
    submitted = await client.post(
        "/sessions/sess-cancel-001/messages", json={"content": "Cancel"}, headers=headers
    )
    turn_id = submitted.json()["data"]["turn"]["turn_id"]
    stale = await client.post(
        f"/sessions/sess-cancel-001/turns/{turn_id}/cancel",
        json={"expected_attempt": 2},
        headers=headers,
    )
    current = await client.post(
        f"/sessions/sess-cancel-001/turns/{turn_id}/cancel",
        json={"expected_attempt": 1},
        headers=headers,
    )
    replay = await client.post(
        f"/sessions/sess-cancel-001/turns/{turn_id}/cancel",
        json={"expected_attempt": 1},
        headers=headers,
    )

    assert stale.status_code == 409
    assert current.status_code == replay.status_code == 200
    assert current.json()["data"]["turn"]["status"] == "cancelled"
    assert replay.json()["data"]["turn"]["status"] == "cancelled"



@pytest.mark.asyncio
async def test_chat_sse_accept_missing_session_returns_404(async_client, admin_token):
    response = await async_client.post(
        "/sessions/does-not-exist/messages",
        json={"content": "Hi"},
        headers={
            "Authorization": f"Bearer {admin_token}",
            "Accept": "text/event-stream",
        },
    )
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_chat_sse_accept_uses_same_202_contract(client_with_queue):
    client, key = client_with_queue
    token, _ = issue_jwt_token(key)
    _seed_session(key, "sess-accept-001")

    response = await client.post(
        "/sessions/sess-accept-001/messages",
        json={"content": "Hi"},
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "text/event-stream",
        },
    )

    assert response.status_code == 202
    assert response.headers["content-type"].startswith("application/json")
    assert response.json()["data"]["turn"]["status"] == "queued"


@pytest.mark.asyncio
async def test_chat_submission_idempotency_and_payload_conflict(client_with_queue):
    client, key = client_with_queue
    token, _ = issue_jwt_token(key)
    _seed_session(key, "sess-idem-001")
    headers = {
        "Authorization": f"Bearer {token}",
        "Idempotency-Key": "same-request",
    }

    first = await client.post(
        "/sessions/sess-idem-001/messages", json={"content": "Greet me"}, headers=headers
    )
    replay = await client.post(
        "/sessions/sess-idem-001/messages", json={"content": "Greet me"}, headers=headers
    )
    conflict = await client.post(
        "/sessions/sess-idem-001/messages", json={"content": "Different"}, headers=headers
    )

    assert first.status_code == replay.status_code == 202
    assert first.json()["data"]["turn"]["idempotency_key"] == "same-request"
    assert replay.json()["data"]["turn"]["idempotency_key"] == "same-request"
    turn_id = first.json()["data"]["turn"]["turn_id"]
    restored = await client.get(
        f"/sessions/sess-idem-001/turns/{turn_id}",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert restored.json()["data"]["turn"]["idempotency_key"] == "same-request"
    assert first.json()["data"]["turn"]["turn_id"] == replay.json()["data"]["turn"]["turn_id"]
    assert replay.json()["data"]["created"] is False
    assert conflict.status_code == 409
    with session_scope() as db:
        messages = list(db.exec(
            select(SessionMessageRecord).where(SessionMessageRecord.session_id == "sess-idem-001")
        ).all())
    assert len(messages) == 1


@pytest.mark.asyncio
async def test_chat_submission_persists_only_user_message(client_with_queue):
    client, key = client_with_queue
    token, _ = issue_jwt_token(key)
    _seed_session(key, "sess-persist-001")

    response = await client.post(
        "/sessions/sess-persist-001/messages",
        json={"content": "Hello world"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 202
    with session_scope() as db:
        messages = list(db.exec(
            select(SessionMessageRecord).where(SessionMessageRecord.session_id == "sess-persist-001")
        ).all())
    assert [(message.role, message.content) for message in messages] == [("user", "Hello world")]


@pytest.mark.asyncio
async def test_chat_submission_is_replayable_from_event_cursor(client_with_queue):
    client, key = client_with_queue
    token, _ = issue_jwt_token(key)
    _seed_session(key, "sess-events-001")
    headers = {"Authorization": f"Bearer {token}"}

    submitted = await client.post(
        "/sessions/sess-events-001/messages", json={"content": "Hello"}, headers=headers
    )
    cursor = submitted.json()["data"]["cursor"]
    replay = await client.get(
        f"/sessions/sess-events-001/events?after={cursor}", headers=headers
    )
    earlier = await client.get(
        f"/sessions/sess-events-001/events?after={cursor - 1}", headers=headers
    )

    assert replay.status_code == earlier.status_code == 200
    assert replay.json()["data"]["events"] == []
    assert [event["event_type"] for event in earlier.json()["data"]["events"]] == ["turn.queued"]


@pytest.mark.asyncio
async def test_attachment_upload_bind_download_remove_and_idor(
    client_with_queue,
    reader_key_record,
    tmp_path,
    monkeypatch,
):
    client, key = client_with_queue
    other_token, _ = issue_jwt_token(reader_key_record)
    token, _ = issue_jwt_token(key)
    _seed_session(key, "sess-attachments-001")
    monkeypatch.setattr(session_router, "attachment_storage_root", lambda: tmp_path)
    headers = {"Authorization": f"Bearer {token}"}

    uploaded = await client.post(
        "/sessions/attachments",
        files={"file": ("notes.txt", b"attachment body", "text/plain")},
        headers=headers,
    )
    attachment_id = uploaded.json()["data"]["attachment_id"]
    submitted = await client.post(
        "/sessions/sess-attachments-001/messages",
        json={"content": "Read this", "attachment_ids": [attachment_id]},
        headers=headers,
    )
    chunks = await client.get(f"/sessions/attachments/{attachment_id}/chunks", headers=headers)
    download = await client.get(f"/sessions/attachments/{attachment_id}/download", headers=headers)
    foreign = await client.get(
        f"/sessions/attachments/{attachment_id}",
        headers={"Authorization": f"Bearer {other_token}"},
    )
    bound_delete = await client.delete(f"/sessions/attachments/{attachment_id}", headers=headers)

    assert uploaded.status_code == 201
    assert submitted.status_code == 202
    assert submitted.json()["data"]["message"]["attachments"][0]["attachment_id"] == attachment_id
    assert chunks.json()["data"]["chunks"][0]["content"] == "attachment body"
    assert download.content == b"attachment body"
    assert download.headers["x-content-type-options"] == "nosniff"
    assert foreign.status_code in {403, 404}
    assert bound_delete.status_code == 409

    second = await client.post(
        "/sessions/attachments",
        files={"file": ("remove.txt", b"remove me", "text/plain")},
        headers=headers,
    )
    second_id = second.json()["data"]["attachment_id"]
    removed = await client.delete(f"/sessions/attachments/{second_id}", headers=headers)
    replay = await client.delete(f"/sessions/attachments/{second_id}", headers=headers)
    assert removed.json()["data"]["removed"] is True
    assert replay.json()["data"]["removed"] is False


@pytest.mark.asyncio
async def test_session_delete_rolls_back_on_raw_failure_and_retries(
    client_with_queue,
    tmp_path,
    monkeypatch,
):
    client, key = client_with_queue
    token, _ = issue_jwt_token(key)
    _seed_session(key, "sess-delete-raw-001")
    monkeypatch.setattr(session_router, "attachment_storage_root", lambda: tmp_path)
    headers = {"Authorization": f"Bearer {token}"}
    attachment_ids: list[str] = []
    for filename in ("first.txt", "second.txt"):
        uploaded = await client.post(
            "/sessions/attachments",
            files={"file": (filename, filename.encode(), "text/plain")},
            headers=headers,
        )
        attachment_ids.append(uploaded.json()["data"]["attachment_id"])
    submitted = await client.post(
        "/sessions/sess-delete-raw-001/messages",
        json={"content": "Delete both", "attachment_ids": attachment_ids},
        headers=headers,
    )
    assert submitted.status_code == 202
    async with async_session_scope() as db:
        rows = (
            await db.exec(
                select(SessionAttachmentRecord).where(
                    SessionAttachmentRecord.session_id == "sess-delete-raw-001"
                )
            )
        ).all()
        storage_keys = [row.storage_key for row in rows]
    assert len(storage_keys) == 2
    original_delete = SessionAttachmentService.delete_raw
    calls = 0

    async def fail_second_delete(self, storage_key: str) -> None:  # noqa: ANN001
        nonlocal calls
        calls += 1
        if calls == 2:
            raise OSError("injected raw unlink failure")
        await original_delete(self, storage_key)

    monkeypatch.setattr(SessionAttachmentService, "delete_raw", fail_second_delete)
    failed = await client.delete("/sessions/sess-delete-raw-001", headers=headers)
    retained = await client.get("/sessions/sess-delete-raw-001", headers=headers)
    assert failed.status_code == 503
    assert retained.status_code == 200
    assert (tmp_path / storage_keys[1]).read_bytes() == b"second.txt"

    monkeypatch.setattr(SessionAttachmentService, "delete_raw", original_delete)
    deleted = await client.delete("/sessions/sess-delete-raw-001", headers=headers)
    missing = await client.get("/sessions/sess-delete-raw-001", headers=headers)
    assert deleted.status_code == 200
    assert missing.status_code in {403, 404}
    assert all(not (tmp_path / key).exists() for key in storage_keys)


@pytest.mark.asyncio
async def test_export_omits_provider_checkpoint_and_tool_secrets(client_with_queue):
    from aila.platform.llm.client import _redacted_tool_arguments
    from aila.platform.services.log_redact import redact_secrets
    from aila.platform.sessions.service import append_turn_event, checkpoint_turn

    client, key = client_with_queue
    token, _ = issue_jwt_token(key)
    _seed_session(key, "sess-export-security-001")
    headers = {"Authorization": f"Bearer {token}"}
    submitted = await client.post(
        "/sessions/sess-export-security-001/messages",
        json={"content": "Export safely"},
        headers=headers,
    )
    turn_id = submitted.json()["data"]["turn"]["turn_id"]
    secret = "provider-and-tool-secret"
    arguments = _redacted_tool_arguments({
        "authorization": f"Bearer {secret}",
        "nested": {"api_key": secret},
        "safe": "visible",
    })
    result = redact_secrets(f'{{"access_token":"{secret}","safe":"visible"}}')
    assert secret not in arguments and secret not in result
    async with async_session_scope() as db:
        await start_turn(
            db,
            turn_id=turn_id,
            user_id=key.id,
            team_id=None,
            attempt=1,
        )
        await checkpoint_turn(
            db,
            turn_id=turn_id,
            user_id=key.id,
            team_id=None,
            expected_attempt=1,
            checkpoint={"messages": [{"role": "assistant", "content": secret}]},
            tool_steps_used=1,
        )
        await append_turn_event(
            db,
            turn_id=turn_id,
            user_id=key.id,
            team_id=None,
            expected_attempt=1,
            event_type="tool.completed",
            payload={"arguments": arguments, "result": result},
        )

    exported = await client.get(
        "/sessions/sess-export-security-001/export", headers=headers
    )
    assert exported.status_code == 200
    assert secret not in exported.text
    transcript = exported.json()["data"]
    assert "provider_checkpoint" not in transcript["turns"][0]
    tool_event = next(
        event for event in transcript["events"] if event["event_type"] == "tool.completed"
    )
    assert tool_event["payload"]["arguments"] == arguments
    assert tool_event["payload"]["result"] == result


@pytest.mark.asyncio
async def test_question_pause_reload_answer_and_same_turn_resume(client_with_queue):
    client, key = client_with_queue
    token, _ = issue_jwt_token(key)
    _seed_session(key, "sess-question-001")
    headers = {"Authorization": f"Bearer {token}"}
    submitted = await client.post(
        "/sessions/sess-question-001/messages", json={"content": "Choose"}, headers=headers
    )
    turn_id = submitted.json()["data"]["turn"]["turn_id"]
    checkpoint = {
        "messages": [{
            "role": "assistant",
            "content": "",
            "tool_calls": [{
                "id": "call-1",
                "type": "function",
                "function": {
                    "name": "ask_user",
                    "arguments": '{"prompt":"Choose","options":[{"id":"a","label":"A"},{"id":"b","label":"B"}],"freeform":false,"multi_select":true}',
                },
            }],
        }],
        "tool_steps": 1,
        "pending_tool_call_id": "call-1",
        "metadata": {},
    }
    async with async_session_scope() as db:
        await start_turn(
            db,
            turn_id=turn_id,
            user_id=key.id,
            team_id=None,
            attempt=1,
        )
        asked = await ask_question(
            db,
            turn_id=turn_id,
            user_id=key.id,
            team_id=None,
            expected_attempt=1,
            provider_tool_call_id="call-1",
            prompt="Choose",
            options=[
                {"id": "a", "label": "A", "description": ""},
                {"id": "b", "label": "B", "description": ""},
            ],
            allow_freeform=False,
            multi_select=True,
            dismissible=True,
            continuation_checkpoint=checkpoint,
        )
    status = await client.get(f"/sessions/sess-question-001/turns/{turn_id}", headers=headers)
    answer = await client.post(
        f"/sessions/sess-question-001/turns/{turn_id}/questions/{asked.id}/answer",
        json={"selected_option_ids": ["a", "b"]},
        headers=headers,
    )
    replay = await client.post(
        f"/sessions/sess-question-001/turns/{turn_id}/questions/{asked.id}/answer",
        json={"selected_option_ids": ["a", "b"]},
        headers=headers,
    )

    assert status.json()["data"]["turn"]["status"] == "waiting_for_user"
    assert status.json()["data"]["pending_question"]["multi_select"] is True
    assert answer.status_code == replay.status_code == 200
    assert answer.json()["data"]["turn"]["turn_id"] == turn_id
    assert answer.json()["data"]["turn"]["attempt"] == 2
    assert answer.json()["data"]["turn"]["status"] == "queued"
    assert replay.json()["data"]["question"]["status"] == "answered"


