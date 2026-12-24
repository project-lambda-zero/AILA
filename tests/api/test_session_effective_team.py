"""Effective-team isolation for objective chat sessions and pending actions."""
from __future__ import annotations

from types import SimpleNamespace
from uuid import uuid4

from httpx import AsyncClient, Response

from aila.api.auth import AuthContext, issue_user_jwt
from aila.api.routers import sessions as session_router
from aila.platform.contracts import utc_now
from aila.storage.database import async_session_scope
from aila.storage.db_models import (
    SessionOperationRecord,
    SessionRecord,
    TeamRecord,
    UserRecord,
)
from tests.api.session_chat_contract import InlineChatSubmissions


def _headers(token: str, team_id: str | None = None) -> dict[str, str]:
    headers = {"Authorization": f"Bearer {token}"}
    if team_id is not None:
        headers["X-AILA-Team-ID"] = team_id
    return headers


async def _users() -> tuple[TeamRecord, TeamRecord, UserRecord, str, UserRecord, str]:
    team_a = TeamRecord(name=f"chat-a-{uuid4().hex}")
    team_b = TeamRecord(name=f"chat-b-{uuid4().hex}")
    admin = UserRecord(
        username=f"chat-admin-{uuid4().hex}",
        role="admin",
        team_id=None,
        is_active=True,
    )
    regular = UserRecord(
        username=f"chat-regular-{uuid4().hex}",
        role="operator",
        team_id=team_a.id,
        is_active=True,
    )
    async with async_session_scope() as session:
        session.add(team_a)
        session.add(team_b)
        session.add(admin)
        session.add(regular)
        await session.commit()
    admin_token, _ = issue_user_jwt(admin.id, admin.role, team_id=None)
    regular_token, _ = issue_user_jwt(regular.id, regular.role, team_id=team_a.id)
    return team_a, team_b, admin, admin_token, regular, regular_token


async def _seed_session(owner_id: str, team_id: str | None, title: str) -> str:
    session_id = f"chat-{uuid4().hex}"
    async with async_session_scope() as session:
        session.add(SessionRecord(id=session_id, user_id=owner_id, team_id=team_id, title=title))
        await session.commit()
    return session_id


async def _seed_action(owner_id: str, session_id: str, team_id: str | None) -> str:
    action_id = f"action-{uuid4().hex}"
    now = utc_now()
    async with async_session_scope() as session:
        session.add(
            SessionOperationRecord(
                id=action_id,
                session_id=session_id,
                user_id=owner_id,
                team_id=team_id,
                role="admin",
                auth_type="user",
                operation_id="http.example_mutation",
                label="Example mutation",
                summary="Example mutation",
                arguments={},
                risk="write",
                delivery="json",
                fingerprint="fingerprint-v1",
                idempotency_key=f"session-operation:{uuid4().hex}",
                status="pending",
                created_at=now,
                updated_at=now,
            )
        )
        await session.commit()
    return action_id


async def test_selected_god_tier_and_platform_session_lists_are_disjoint(
    async_client: AsyncClient,
) -> None:
    team_a, team_b, admin, token, regular, regular_token = await _users()
    platform_id = await _seed_session(admin.id, None, "Platform")
    team_a_id = await _seed_session(admin.id, team_a.id, "Team A")
    team_b_id = await _seed_session(admin.id, team_b.id, "Team B")
    regular_platform_id = await _seed_session(regular.id, None, "Legacy regular platform")

    expected = {
        None: platform_id,
        team_a.id: team_a_id,
        team_b.id: team_b_id,
    }
    for selected, expected_id in expected.items():
        response = await async_client.get("/sessions", headers=_headers(token, selected))
        assert response.status_code == 200
        rows = response.json()["data"]["items"]
        assert [row["session_id"] for row in rows] == [expected_id]

    assert (
        await async_client.get(f"/sessions/{team_a_id}", headers=_headers(token, team_a.id))
    ).status_code == 200
    for selected in (None, team_b.id):
        assert (
            await async_client.get(f"/sessions/{team_a_id}", headers=_headers(token, selected))
        ).status_code == 404
    assert (
        await async_client.get(f"/sessions/{platform_id}", headers=_headers(token, team_a.id))
    ).status_code == 404
    assert (
        await async_client.get(f"/sessions/{regular_platform_id}", headers=_headers(regular_token))
    ).status_code == 404


async def test_create_session_stamps_selected_or_regular_effective_team(
    async_client: AsyncClient,
) -> None:
    team_a, team_b, admin, admin_token, regular, regular_token = await _users()

    selected = await async_client.post(
        "/sessions", json={"title": "Selected"}, headers=_headers(admin_token, team_b.id)
    )
    platform = await async_client.post(
        "/sessions", json={"title": "Platform"}, headers=_headers(admin_token)
    )
    ordinary = await async_client.post(
        "/sessions", json={"title": "Regular"}, headers=_headers(regular_token)
    )

    assert selected.status_code == 201
    assert platform.status_code == 201
    assert ordinary.status_code == 201
    ids_and_teams = [
        (selected.json()["data"]["session_id"], team_b.id),
        (platform.json()["data"]["session_id"], None),
        (ordinary.json()["data"]["session_id"], team_a.id),
    ]
    async with async_session_scope() as session:
        for session_id, team_id in ids_and_teams:
            record = await session.get(SessionRecord, session_id)
            assert record is not None
            assert record.user_id in {admin.id, regular.id}
            assert record.team_id == team_id


async def _operation_request(
    client: AsyncClient,
    token: str,
    selected_team: str,
    case: str,
    session_id: str,
    action_id: str | None,
) -> Response:
    headers = _headers(token, selected_team)
    if case == "get":
        return await client.get(f"/sessions/{session_id}", headers=headers)
    if case == "rename_archive":
        return await client.patch(
            f"/sessions/{session_id}",
            json={"title": "Renamed", "archived": True},
            headers=headers,
        )
    if case == "export":
        return await client.get(f"/sessions/{session_id}/export", headers=headers)
    if case == "delete":
        return await client.delete(f"/sessions/{session_id}", headers=headers)
    if case == "messages":
        return await client.get(f"/sessions/{session_id}/messages", headers=headers)
    if case in {"post_message", "stream_message"}:
        if case == "stream_message":
            headers["Accept"] = "text/event-stream"
        return await client.post(
            f"/sessions/{session_id}/messages", json={"content": "hello"}, headers=headers
        )
    if case == "invoke":
        return await client.post(
            f"/sessions/{session_id}/operations/http.example_mutation/invoke",
            json={"arguments": {}},
            headers=headers,
        )
    assert action_id is not None
    if case == "get_action":
        return await client.get(f"/sessions/{session_id}/actions/{action_id}", headers=headers)
    if case == "reject_action":
        return await client.post(
            f"/sessions/{session_id}/actions/{action_id}/reject", headers=headers
        )
    if case == "confirm_action":
        return await client.post(
            f"/sessions/{session_id}/actions/{action_id}/confirm", json={}, headers=headers
        )
    raise AssertionError(f"Unknown case {case}")


async def test_every_session_and_pending_action_operation_enforces_effective_team(
    async_client: AsyncClient,
    monkeypatch,
) -> None:
    InlineChatSubmissions().install(monkeypatch)
    team_a, team_b, admin, token, _regular, _regular_token = await _users()
    cases = {
        "get": 200,
        "rename_archive": 200,
        "export": 200,
        "delete": 200,
        "messages": 200,
        "post_message": 202,
        "stream_message": 202,
        "invoke": 503,
        "get_action": 200,
        "reject_action": 200,
        "confirm_action": 503,
    }

    for case, expected_allowed_status in cases.items():
        session_id = await _seed_session(admin.id, team_a.id, case)
        action_id = (
            await _seed_action(admin.id, session_id, team_a.id)
            if case in {"get_action", "reject_action", "confirm_action"}
            else None
        )
        wrong_team = await _operation_request(
            async_client, token, team_b.id, case, session_id, action_id
        )
        assert wrong_team.status_code == 404, (case, wrong_team.text)

        allowed = await _operation_request(
            async_client, token, team_a.id, case, session_id, action_id
        )
        assert allowed.status_code == expected_allowed_status, (case, allowed.text)


def test_operation_context_preserves_selected_platform_admin_privilege() -> None:
    auth = AuthContext(
        user_id="admin-user",
        role="admin",
        auth_type="user",
        team_id="team-a",
        home_team_id=None,
        is_platform_admin=True,
    )
    request = SimpleNamespace(headers={}, app=object())

    context = session_router._operation_context(
        request,
        auth,
        session_id="session-a",
        message_id="message-a",
        idempotency_key="operation-a",
    )

    assert context.team_id == "team-a"
    assert context.is_platform_admin is True
