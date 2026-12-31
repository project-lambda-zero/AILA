"""Current-user refresh session ownership and bulk revocation."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import uuid4

from sqlmodel import select

from aila.api.auth import issue_user_jwt
from aila.storage.database import async_session_scope
from aila.storage.db_models import RefreshTokenRecord, TeamRecord, UserRecord


async def test_session_owner_and_revoke_everywhere_are_scoped_to_current_user(async_client, test_db) -> None:
    team = TeamRecord(name=f"session-team-{uuid4().hex}")
    owner = UserRecord(
        username=f"owner-{uuid4().hex}", role="operator", team_id=team.id, is_active=True,
    )
    other = UserRecord(
        username=f"other-{uuid4().hex}", role="operator", team_id=team.id, is_active=True,
    )
    expires = datetime.now(UTC) + timedelta(days=1)
    async with async_session_scope() as session:
        session.add(team)
        session.add(owner)
        session.add(other)
        await session.flush()
        for index in range(2):
            session.add(RefreshTokenRecord(
                user_id=owner.id,
                team_id=team.id,
                token_hash=uuid4().hex,
                expires_at=expires,
                ip_address="192.0.2.10",
                user_agent="Test browser",
            ))
        other_session = RefreshTokenRecord(
            user_id=other.id, team_id=team.id, token_hash=uuid4().hex, expires_at=expires,
        )
        session.add(other_session)
        await session.commit()
        other_session_id = other_session.id
    token, _ = issue_user_jwt(owner.id, owner.role, team_id=owner.team_id)
    headers = {"Authorization": f"Bearer {token}"}

    listed = await async_client.get("/auth/sessions", headers=headers)
    assert listed.status_code == 200
    rows = listed.json()["data"]
    assert len(rows) == 2
    assert {row["username"] for row in rows} == {owner.username}
    assert {row["user_id"] for row in rows} == {owner.id}
    assert "token_hash" not in rows[0]

    revoked = await async_client.delete("/auth/sessions", headers=headers)
    assert revoked.status_code == 200
    assert revoked.json()["data"] == {"revoked_count": 2}

    remaining = await async_client.get("/auth/sessions", headers=headers)
    assert remaining.json()["data"] == []
    async with async_session_scope() as session:
        other_row = (await session.exec(
            select(RefreshTokenRecord).where(RefreshTokenRecord.id == other_session_id)
        )).one()
        assert other_row.revoked_at is None
