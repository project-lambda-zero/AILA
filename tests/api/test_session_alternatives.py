"""HTTP/OpenAPI contracts for durable session alternatives and active branches."""
from __future__ import annotations

import pytest
from httpx import AsyncClient

from aila.api.app import create_app
from aila.platform.sessions import complete_turn, get_turn, start_turn
from aila.platform.tasks.chat import _execution_messages
from aila.storage.database import async_session_scope
from aila.storage.db_models import SessionRecord
from tests.api.session_chat_contract import InlineChatSubmissions, session_events


def _auth(token: str, key: str | None = None) -> dict[str, str]:
    headers = {"Authorization": f"Bearer {token}"}
    if key is not None:
        headers["Idempotency-Key"] = key
    return headers


async def _seed(session_id: str, user_id: str, team_id: str | None = None) -> None:
    async with async_session_scope() as db:
        db.add(SessionRecord(id=session_id, user_id=user_id, team_id=team_id, title="Branches"))
        await db.commit()


async def _complete(turn_id: str, user_id: str, content: str, team_id: str | None = None) -> None:
    async with async_session_scope() as db:
        await start_turn(
            db,
            turn_id=turn_id,
            user_id=user_id,
            team_id=team_id,
            attempt=1,
        )
    async with async_session_scope() as db:
        await complete_turn(
            db,
            turn_id=turn_id,
            user_id=user_id,
            team_id=team_id,
            expected_attempt=1,
            content=content,
        )


@pytest.mark.asyncio
async def test_edit_regenerate_alternatives_and_reload_selected_branch(
    async_client: AsyncClient,
    admin_key_record,
    admin_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session_id = "session-alternatives"
    await _seed(session_id, admin_key_record.id)
    captured = InlineChatSubmissions().install(monkeypatch)
    headers = _auth(admin_token)

    original_response = await async_client.post(
        f"/sessions/{session_id}/messages",
        headers=_auth(admin_token, "original-request"),
        json={"content": "investigate this"},
    )
    assert original_response.status_code == 202, original_response.text
    original = original_response.json()["data"]
    original_id = original["turn"]["turn_id"]
    assert original["active_turn_id"] == original_id
    assert original["turn"]["parent_turn_id"] is None
    assert original["turn"]["branch_kind"] == "submit"
    await _complete(original_id, admin_key_record.id, "original answer")

    regenerated_response = await async_client.post(
        f"/sessions/{session_id}/turns/{original_id}/regenerate",
        headers=_auth(admin_token, "regeneration-request"),
    )
    assert regenerated_response.status_code == 202, regenerated_response.text
    regenerated = regenerated_response.json()["data"]
    regenerated_id = regenerated["turn"]["turn_id"]
    assert regenerated["created"] is True
    assert regenerated["turn"]["branch_kind"] == "regenerate"
    assert regenerated["turn"]["parent_turn_id"] is None
    assert regenerated["message"]["content"] == "investigate this"
    assert regenerated["active_turn_id"] == regenerated_id
    assert captured.submissions[-1][1]["turn_id"] == regenerated_id

    replay = await async_client.post(
        f"/sessions/{session_id}/turns/{original_id}/regenerate",
        headers=_auth(admin_token, "regeneration-request"),
    )
    assert replay.status_code == 202
    assert replay.json()["data"]["created"] is False
    assert replay.json()["data"]["turn"]["turn_id"] == regenerated_id

    # A new generation is blocked while this alternative is active, and branch
    # switching cannot hide the execution fence.
    conflict = await async_client.post(
        f"/sessions/{session_id}/turns/{original_id}/regenerate",
        headers=_auth(admin_token, "another-regeneration"),
    )
    assert conflict.status_code == 409
    active_select = await async_client.post(
        f"/sessions/{session_id}/branches/{original_id}/select",
        headers=headers,
    )
    assert active_select.status_code == 409
    await _complete(regenerated_id, admin_key_record.id, "regenerated answer")

    alternatives_response = await async_client.get(
        f"/sessions/{session_id}/turns/{original_id}/alternatives",
        headers=headers,
    )
    assert alternatives_response.status_code == 200, alternatives_response.text
    alternatives = alternatives_response.json()["data"]
    assert alternatives["active_turn_id"] == regenerated_id
    assert alternatives["selected_turn_id"] == regenerated_id
    assert [item["turn"]["turn_id"] for item in alternatives["items"]] == [original_id, regenerated_id]
    assert [item["alternative_index"] for item in alternatives["items"]] == [1, 2]
    assert [item["assistant_message"]["content"] for item in alternatives["items"]] == [
        "original answer",
        "regenerated answer",
    ]

    selected = await async_client.post(
        f"/sessions/{session_id}/branches/{original_id}/select",
        headers=headers,
    )
    assert selected.status_code == 200, selected.text
    assert selected.json()["data"] == {
        "session_id": session_id,
        "active_turn_id": original_id,
        "cursor": selected.json()["data"]["cursor"],
        "changed": True,
    }
    repeated = await async_client.post(
        f"/sessions/{session_id}/branches/{original_id}/select",
        headers=headers,
    )
    assert repeated.json()["data"]["changed"] is False

    reloaded_session = await async_client.get(f"/sessions/{session_id}", headers=headers)
    assert reloaded_session.json()["data"]["active_turn_id"] == original_id
    original_history = await async_client.get(f"/sessions/{session_id}/messages", headers=headers)
    assert [item["content"] for item in original_history.json()["data"]["items"]] == [
        "investigate this",
        "original answer",
    ]

    await async_client.post(
        f"/sessions/{session_id}/branches/{regenerated_id}/select",
        headers=headers,
    )
    followup_response = await async_client.post(
        f"/sessions/{session_id}/messages",
        headers=_auth(admin_token, "followup-request"),
        json={"content": "first followup"},
    )
    followup = followup_response.json()["data"]
    followup_id = followup["turn"]["turn_id"]
    assert followup["turn"]["parent_turn_id"] == regenerated_id
    await _complete(followup_id, admin_key_record.id, "followup answer")

    edited_response = await async_client.post(
        f"/sessions/{session_id}/turns/{followup_id}/edit",
        headers=_auth(admin_token, "edit-request"),
        json={"content": "corrected followup", "attachment_ids": None},
    )
    assert edited_response.status_code == 202, edited_response.text
    edited = edited_response.json()["data"]
    edited_id = edited["turn"]["turn_id"]
    assert edited["turn"]["branch_kind"] == "edit"
    assert edited["turn"]["parent_turn_id"] == regenerated_id
    async with async_session_scope() as db:
        edited_snapshot = await get_turn(
            db,
            turn_id=edited_id,
            user_id=admin_key_record.id,
            team_id=None,
        )
    prompt, worker_history = await _execution_messages(edited_snapshot)
    assert prompt == "corrected followup"
    assert worker_history == [
        {"role": "user", "content": "investigate this"},
        {"role": "assistant", "content": "regenerated answer"},
    ]
    await _complete(edited_id, admin_key_record.id, "corrected answer")

    selected_history = await async_client.get(f"/sessions/{session_id}/messages", headers=headers)
    assert [item["content"] for item in selected_history.json()["data"]["items"]] == [
        "investigate this",
        "regenerated answer",
        "corrected followup",
        "corrected answer",
    ]
    followup_alternatives = await async_client.get(
        f"/sessions/{session_id}/turns/{followup_id}/alternatives",
        headers=headers,
    )
    assert followup_alternatives.json()["data"]["selected_turn_id"] == edited_id
    assert len(followup_alternatives.json()["data"]["items"]) == 2

    events = await session_events(async_client, session_id, admin_token)
    assert any(event["type"] == "branch.selected" for event in events)
    assert any(
        event["type"] == "turn.queued" and event.get("branch_kind") == "regenerate"
        for event in events
    )


@pytest.mark.asyncio
async def test_alternative_routes_enforce_exact_session_ownership(
    async_client: AsyncClient,
    admin_key_record,
    reader_key_record,
    team_scoped_admin_token: str,
    team_scoped_reader_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session_id = "session-alternative-ownership"
    team_id = reader_key_record.team_id
    await _seed(session_id, admin_key_record.id, team_id)
    InlineChatSubmissions().install(monkeypatch)
    response = await async_client.post(
        f"/sessions/{session_id}/messages",
        headers=_auth(team_scoped_admin_token, "owned-original"),
        json={"content": "private"},
    )
    turn_id = response.json()["data"]["turn"]["turn_id"]
    await _complete(turn_id, admin_key_record.id, "private answer", team_id)

    foreign = _auth(team_scoped_reader_token, "foreign-request")
    requests = [
        ("GET", f"/sessions/{session_id}/turns/{turn_id}/alternatives", None),
        ("POST", f"/sessions/{session_id}/turns/{turn_id}/regenerate", None),
        ("POST", f"/sessions/{session_id}/turns/{turn_id}/edit", {"content": "stolen"}),
        ("POST", f"/sessions/{session_id}/branches/{turn_id}/select", None),
    ]
    for method, path, body in requests:
        denied = await async_client.request(
            method,
            path,
            headers=foreign,
            **({"json": body} if body is not None else {}),
        )
        assert denied.status_code == 404, (path, denied.text)


def test_alternative_routes_are_typed_in_openapi() -> None:
    schema = create_app().openapi()
    paths = schema["paths"]
    expected = {
        f"/sessions/{{session_id}}/turns/{{turn_id}}/{suffix}"
        for suffix in ("edit", "regenerate", "alternatives")
    } | {"/sessions/{session_id}/branches/{turn_id}/select"}
    assert expected <= set(paths)
    for path, operation_name in (
        ("/sessions/{session_id}/turns/{turn_id}/edit", "post"),
        ("/sessions/{session_id}/turns/{turn_id}/regenerate", "post"),
    ):
        operation = paths[path][operation_name]
        assert "202" in operation["responses"]
        key = next(parameter for parameter in operation["parameters"] if parameter["name"] == "Idempotency-Key")
        assert key["in"] == "header"
        assert key["required"] is True
    edit_body = paths["/sessions/{session_id}/turns/{turn_id}/edit"]["post"]["requestBody"]
    assert edit_body["content"]["application/json"]["schema"]["$ref"].endswith("SessionTurnEditRequest")
    turn_schema = schema["components"]["schemas"]["SessionTurnState"]["properties"]
    assert turn_schema["branch_kind"]["enum"] == ["submit", "edit", "regenerate"]
    assert "parent_turn_id" in turn_schema
    assert "active_turn_id" in schema["components"]["schemas"]["SessionResponse"]["properties"]
