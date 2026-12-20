"""God-tier admin team-scope override for team-owned Pentest settings."""
from __future__ import annotations

from uuid import uuid4

from aila.api.auth import issue_user_jwt
from aila.modules.pentest.live.db_models import PentestCategoryRecord
from aila.storage.database import async_session_scope
from aila.storage.db_models import TeamRecord, UserRecord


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
    assert forbidden.json()["detail"] == "Team-scope override requires a platform administrator."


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
