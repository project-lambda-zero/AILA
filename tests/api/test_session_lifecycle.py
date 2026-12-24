from __future__ import annotations

import pytest
from httpx import AsyncClient

from aila.storage.database import session_scope
from aila.storage.db_models import SessionMessageRecord, SessionOperationRecord, SessionRecord


def _seed(user_id: str, session_id: str, title: str = "Owned", team_id: str | None = None) -> None:
    with session_scope() as session:
        session.add(SessionRecord(id=session_id, user_id=user_id, team_id=team_id, title=title))
        session.add(SessionMessageRecord(id=f"{session_id}-message", session_id=session_id, role="user", content="hello"))
        session.add(SessionOperationRecord(
            id=f"{session_id}-operation", session_id=session_id, message_id=f"{session_id}-message",
            user_id=user_id, team_id=team_id, role="reader", auth_type="user", operation_id="test.operation",
            label="Test", arguments={}, risk="read", delivery="json", fingerprint="a" * 64,
            idempotency_key=f"{session_id}-request",
        ))
        session.commit()


@pytest.mark.asyncio
async def test_session_lifecycle_rename_archive_export_and_delete(
    async_client: AsyncClient,
    reader_key_record,
    admin_key_record,
    team_scoped_reader_token: str,
) -> None:
    _seed(reader_key_record.id, "session-owned", team_id=reader_key_record.team_id)
    _seed(admin_key_record.id, "session-foreign", team_id=reader_key_record.team_id)
    headers = {"Authorization": f"Bearer {team_scoped_reader_token}"}

    renamed = await async_client.patch("/sessions/session-owned", headers=headers, json={"title": "  Renamed chat  "})
    assert renamed.status_code == 200
    assert renamed.json()["data"]["title"] == "Renamed chat"

    archived = await async_client.patch("/sessions/session-owned", headers=headers, json={"archived": True})
    assert archived.status_code == 200
    assert archived.json()["data"]["archived_at"] is not None
    active = await async_client.get("/sessions?archived=false", headers=headers)
    archived_list = await async_client.get("/sessions?archived=true", headers=headers)
    assert "session-owned" not in {row["session_id"] for row in active.json()["data"]["items"]}
    assert "session-owned" in {row["session_id"] for row in archived_list.json()["data"]["items"]}

    exported = await async_client.get("/sessions/session-owned/export", headers=headers)
    assert exported.status_code == 200
    transcript = exported.json()["data"]
    assert transcript["session"]["title"] == "Renamed chat"
    assert transcript["messages"][0]["content"] == "hello"
    with session_scope() as session:
        stored_operation = session.get(SessionOperationRecord, "session-owned-operation")
        assert stored_operation is not None
        assert stored_operation.message_id == "session-owned-message"
    assert transcript["messages"][0]["actions"], transcript
    assert transcript["messages"][0]["actions"][0]["operation_id"] == "test.operation"

    for method, url, body in (
        ("PATCH", "/sessions/session-foreign", {"title": "stolen"}),
        ("GET", "/sessions/session-foreign/export", None),
        ("DELETE", "/sessions/session-foreign", None),
    ):
        response = await async_client.request(
            method, url, headers=headers, **({"json": body} if body is not None else {}),
        )
        assert response.status_code == 404

    deleted = await async_client.delete("/sessions/session-owned", headers=headers)
    assert deleted.status_code == 200
    assert deleted.json()["data"] == {"deleted": "session-owned"}
    with session_scope() as session:
        assert session.get(SessionRecord, "session-owned") is None
        assert session.get(SessionMessageRecord, "session-owned-message") is None
        assert session.get(SessionOperationRecord, "session-owned-operation") is None
        assert session.get(SessionRecord, "session-foreign") is not None
