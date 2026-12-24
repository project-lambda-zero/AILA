"""God-tier admin team-scope override for team-owned Pentest settings."""
from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from starlette.requests import Request

from aila.api.auth import (
    AuthContext,
    TeamContext,
    issue_jwt_token,
    issue_user_jwt,
    require_user_or_api_key,
    resolve_current_user_auth,
)
from aila.modules.pentest.live.db_models import PentestCategoryRecord
from aila.storage.database import async_session_scope
from aila.storage.db_models import (
    ApiKeyRecord,
    TeamMemberRecord,
    TeamRecord,
    UserRecord,
)


@pytest.fixture
def authenticate_request(monkeypatch: pytest.MonkeyPatch):
    async def ignore_revocation(_payload: dict[str, object]) -> None:
        return None

    monkeypatch.setattr("aila.api.auth._reject_revoked_jwt", ignore_revocation)

    async def authenticate(
        token: str,
        *,
        team_id: str | None = None,
        path: str = "/protected",
        query: str = "",
    ) -> AuthContext:
        headers = [(b"authorization", f"Bearer {token}".encode())]
        if team_id is not None:
            headers.append((b"x-aila-team-id", team_id.encode()))
        request = Request(
            {
                "type": "http",
                "method": "GET",
                "scheme": "http",
                "path": path,
                "raw_path": path.encode(),
                "query_string": query.encode(),
                "headers": headers,
                "client": ("testclient", 123),
                "server": ("testserver", 80),
                "root_path": "",
            }
        )
        return await require_user_or_api_key(
            request,
            HTTPAuthorizationCredentials(scheme="Bearer", credentials=token),
        )

    return authenticate


async def test_god_tier_admin_selects_a_valid_pentest_team(async_client, test_db) -> None:
    selected = TeamRecord(name=f"selected-{uuid4().hex}")
    other = TeamRecord(name=f"other-{uuid4().hex}")
    admin = UserRecord(username=f"admin-{uuid4().hex}", role="admin", team_id=None, is_active=True)  # type: ignore[call-arg]
    async with async_session_scope() as session:
        session.add(admin)
        session.add(selected)
        session.add(other)
        await session.flush()
        session.add(PentestCategoryRecord(team_id=selected.id, name="Selected category"))
        session.add(PentestCategoryRecord(team_id=other.id, name="Other category"))
        await session.commit()
    token, _ = issue_user_jwt(admin.id, admin.role, team_id=None)

    response = await async_client.get(
        "/pentest/live/categories",
        headers={"Authorization": f"Bearer {token}", "X-AILA-Team-ID": selected.id},
    )

    assert response.status_code == 200
    assert [row["name"] for row in response.json()["data"]] == ["Selected category"]


async def test_team_scope_override_rejects_unknown_team_and_non_admin_override(async_client, test_db) -> None:
    admin = UserRecord(username=f"admin-{uuid4().hex}", role="admin", team_id=None, is_active=True)  # type: ignore[call-arg]
    operator = UserRecord(
        username=f"operator-{uuid4().hex}", role="operator", team_id="team-a", is_active=True,  # type: ignore[call-arg]
    )
    async with async_session_scope() as session:
        session.add(admin)
        session.add(operator)
        await session.commit()
    admin_token, _ = issue_user_jwt(admin.id, admin.role, team_id=None)
    operator_token, _ = issue_user_jwt(operator.id, operator.role, team_id=operator.team_id)

    unknown = await async_client.get(
        "/pentest/live/categories",
        headers={"Authorization": f"Bearer {admin_token}", "X-AILA-Team-ID": str(uuid4())},
    )
    forbidden = await async_client.get(
        "/pentest/live/categories",
        headers={"Authorization": f"Bearer {operator_token}", "X-AILA-Team-ID": "team-b"},
    )

    assert unknown.status_code == 400
    assert unknown.json()["detail"] == "Unknown team scope."
    assert forbidden.status_code == 403
    assert forbidden.json()["detail"] == "Team-scope override is not authorized for this user."


async def test_user_list_includes_team_display_name(async_client, test_db) -> None:
    team = TeamRecord(name=f"Named team {uuid4().hex[:6]}")
    admin = UserRecord(username=f"admin-{uuid4().hex}", role="admin", team_id=None, is_active=True)  # type: ignore[call-arg]
    member = UserRecord(username=f"member-{uuid4().hex}", role="operator", is_active=True)
    async with async_session_scope() as session:
        session.add(team)
        session.add(admin)
        await session.flush()
        member.team_id = team.id
        session.add(member)
        await session.commit()
    token, _ = issue_user_jwt(admin.id, admin.role, team_id=None)

    response = await async_client.get("/users", headers={"Authorization": f"Bearer {token}"})

    assert response.status_code == 200
    row = next(item for item in response.json()["data"] if item["id"] == member.id)
    assert row["team_id"] == team.id
    assert row["team_name"] == team.name


async def test_user_jwt_uses_current_database_role_and_home_team(
    test_db, authenticate_request
) -> None:
    stale_team = TeamRecord(name=f"stale-{uuid4().hex}")
    home_team = TeamRecord(name=f"home-{uuid4().hex}")
    user = UserRecord(
        username=f"operator-{uuid4().hex}",
        role="operator",
        team_id=home_team.id,
        is_active=True,
    )
    async with async_session_scope() as session:
        session.add(stale_team)
        session.add(home_team)
        session.add(user)
        await session.commit()
    token, _ = issue_user_jwt(user.id, "admin", team_id=stale_team.id)

    auth = await authenticate_request(token)

    assert auth.role == "operator"
    assert auth.home_team_id == home_team.id
    assert auth.team_id == home_team.id
    assert auth.is_platform_admin is False


async def test_regular_team_admin_can_select_only_primary_or_explicit_membership(
    test_db, authenticate_request
) -> None:
    primary = TeamRecord(name=f"primary-{uuid4().hex}")
    member = TeamRecord(name=f"member-{uuid4().hex}")
    other = TeamRecord(name=f"other-{uuid4().hex}")
    user = UserRecord(
        username=f"team-admin-{uuid4().hex}",
        role="admin",
        team_id=primary.id,
        is_active=True,
    )
    async with async_session_scope() as session:
        session.add(primary)
        session.add(member)
        session.add(other)
        session.add(user)
        await session.flush()
        session.add(TeamMemberRecord(team_id=member.id, user_id=user.id, role="reader"))
        await session.commit()
    token, _ = issue_user_jwt(user.id, "operator", team_id=None)

    primary_auth = await authenticate_request(token, team_id=primary.id)
    member_auth = await authenticate_request(token, team_id=member.id)
    worker_auth = await resolve_current_user_auth(user.id, member.id)
    with pytest.raises(HTTPException) as error:
        await authenticate_request(token, team_id=other.id)

    assert primary_auth.team_id == primary.id
    assert member_auth.team_id == member.id
    assert member_auth.home_team_id == primary.id
    assert member_auth.role == "admin"
    assert member_auth.is_platform_admin is False
    assert worker_auth == member_auth
    assert error.value.status_code == 403


async def test_god_tier_selected_and_unselected_scope_retain_platform_privilege(
    test_db, authenticate_request
) -> None:
    selected = TeamRecord(name=f"selected-{uuid4().hex}")
    stale = TeamRecord(name=f"stale-{uuid4().hex}")
    admin = UserRecord(
        username=f"admin-{uuid4().hex}", role="admin", team_id=None, is_active=True
    )
    async with async_session_scope() as session:
        session.add(selected)
        session.add(stale)
        session.add(admin)
        await session.commit()
    token, _ = issue_user_jwt(admin.id, "reader", team_id=stale.id)

    unscoped = await authenticate_request(token)
    scoped = await authenticate_request(token, team_id=selected.id)
    sse_scoped = await authenticate_request(
        token, path="/events/stream", query=f"team_id={selected.id}"
    )
    ignored_non_sse_query = await authenticate_request(
        token, path="/protected", query=f"team_id={selected.id}"
    )

    assert unscoped.team_id is None
    assert unscoped.home_team_id is None
    assert unscoped.is_platform_admin is True
    assert TeamContext.from_auth(unscoped).is_admin is True
    assert scoped.team_id == selected.id
    assert scoped.is_platform_admin is True
    assert TeamContext.from_auth(scoped).is_admin is False
    assert sse_scoped.team_id == selected.id
    assert ignored_non_sse_query.team_id is None


async def test_teamless_non_admin_fails_closed_even_with_stale_team_claim(
    test_db, authenticate_request
) -> None:
    stale = TeamRecord(name=f"stale-{uuid4().hex}")
    user = UserRecord(
        username=f"reader-{uuid4().hex}", role="reader", team_id=None, is_active=True
    )
    async with async_session_scope() as session:
        session.add(stale)
        session.add(user)
        await session.commit()
    token, _ = issue_user_jwt(user.id, "admin", team_id=stale.id)

    with pytest.raises(HTTPException) as error:
        await authenticate_request(token)

    assert error.value.status_code == 403
    assert error.value.detail == "Team membership required."


async def test_api_key_scope_is_fixed_and_rejects_header_override(
    test_db, authenticate_request, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = TeamRecord(name=f"api-{uuid4().hex}")
    other = TeamRecord(name=f"other-{uuid4().hex}")
    key = ApiKeyRecord(
        hashed_key="unused",
        key_prefix="aila_sk_test",
        role="operator",
        label="fixed-scope",
        created_by="test",
        team_id=team.id,
    )
    async with async_session_scope() as session:
        session.add(team)
        session.add(other)
        session.add(key)
        await session.commit()
    token, _ = issue_jwt_token(key)

    async def decode_key(_token: str, expected_typ: str) -> ApiKeyRecord:
        assert expected_typ == "access"
        return key

    monkeypatch.setattr("aila.api.auth.decode_and_blacklist_check", decode_key)
    fixed = await authenticate_request(token)
    with pytest.raises(HTTPException) as error:
        await authenticate_request(token, team_id=other.id)

    assert fixed.team_id == team.id
    assert fixed.home_team_id == team.id
    assert fixed.is_platform_admin is False
    assert error.value.status_code == 403


@pytest.mark.parametrize("select_home", [False, True])
async def test_soft_deleted_home_revokes_user_with_and_without_header(
    test_db, authenticate_request, select_home: bool
) -> None:
    home = TeamRecord(name=f"home-{uuid4().hex}")
    member = TeamRecord(name=f"member-{uuid4().hex}")
    user = UserRecord(
        username=f"operator-{uuid4().hex}",
        role="operator",
        team_id=home.id,
        is_active=True,
    )
    async with async_session_scope() as session:
        session.add(home)
        session.add(member)
        session.add(user)
        await session.flush()
        session.add(TeamMemberRecord(team_id=member.id, user_id=user.id))
        await session.commit()
    token, _ = issue_user_jwt(user.id, user.role, team_id=home.id)
    async with async_session_scope() as session:
        home = await session.get(TeamRecord, home.id)
        home.deleted_at = datetime.now(UTC)
        await session.commit()

    with pytest.raises(HTTPException) as error:
        await authenticate_request(token, team_id=home.id if select_home else None)
    member_auth = await resolve_current_user_auth(user.id, member.id)

    assert error.value.status_code == 403
    assert error.value.detail == "Team scope is inactive or unavailable."
    assert member_auth.team_id == member.id
    assert member_auth.home_team_id == home.id


async def test_soft_deleted_fixed_team_revokes_api_key_without_header(
    test_db, authenticate_request, monkeypatch: pytest.MonkeyPatch
) -> None:
    team = TeamRecord(name=f"api-{uuid4().hex}")
    key = ApiKeyRecord(
        hashed_key="unused",
        key_prefix="aila_sk_test",
        role="operator",
        label="fixed-scope",
        created_by="test",
        team_id=team.id,
    )
    async with async_session_scope() as session:
        session.add(team)
        session.add(key)
        await session.commit()
    token, _ = issue_jwt_token(key)

    async def decode_key(_token: str, expected_typ: str) -> ApiKeyRecord:
        assert expected_typ == "access"
        return key

    monkeypatch.setattr("aila.api.auth.decode_and_blacklist_check", decode_key)
    async with async_session_scope() as session:
        team = await session.get(TeamRecord, team.id)
        team.deleted_at = datetime.now(UTC)
        await session.commit()

    with pytest.raises(HTTPException) as error:
        await authenticate_request(token)

    assert error.value.status_code == 403
    assert error.value.detail == "Team scope is inactive or unavailable."


async def test_team_scopes_contract_for_god_tier_and_explicit_member(
    async_client, test_db
) -> None:
    primary = TeamRecord(name="Primary team")
    member = TeamRecord(name="Member team")
    other = TeamRecord(name="Other team")
    admin = UserRecord(
        username=f"admin-{uuid4().hex}", role="admin", team_id=None, is_active=True
    )
    user = UserRecord(
        username=f"member-{uuid4().hex}",
        role="operator",
        team_id=primary.id,
        is_active=True,
    )
    async with async_session_scope() as session:
        session.add(primary)
        session.add(member)
        session.add(other)
        session.add(admin)
        session.add(user)
        await session.flush()
        session.add(TeamMemberRecord(team_id=member.id, user_id=user.id))
        await session.commit()
    admin_token, _ = issue_user_jwt(admin.id, "operator", team_id=other.id)
    user_token, _ = issue_user_jwt(user.id, "admin", team_id=None)

    admin_response = await async_client.get(
        "/me/team-scopes", headers={"Authorization": f"Bearer {admin_token}"}
    )
    user_response = await async_client.get(
        "/me/team-scopes", headers={"Authorization": f"Bearer {user_token}"}
    )

    assert admin_response.status_code == 200
    admin_data = admin_response.json()["data"]
    assert admin_data["home_team_id"] is None
    assert admin_data["is_platform_admin"] is True
    assert admin_data["can_switch_team"] is True
    assert {row["id"] for row in admin_data["teams"]} == {primary.id, member.id, other.id}
    assert user_response.status_code == 200
    assert user_response.json()["data"] == {
        "home_team_id": primary.id,
        "is_platform_admin": False,
        "teams": [
            {"id": primary.id, "name": primary.name},
            {"id": member.id, "name": member.name},
        ],
        "can_switch_team": True,
    }
