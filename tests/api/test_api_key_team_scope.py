"""#36 -- API keys are team-scoped.

create stamps the creating admin's team; list and revoke are filtered so a
team-scoped admin cannot see or revoke another team's keys. A god-tier admin
(team_id=None, TEAM-06) sees and manages every team's keys. Handlers are
invoked directly with an explicit AuthContext (the require_role/limiter
dependencies are not resolved on direct invocation).
"""
from __future__ import annotations

import types
from dataclasses import replace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import event

from aila.api.auth import AuthContext, TeamContext
from aila.api.routers.auth import create_api_key, list_api_keys, revoke_api_key
from aila.api.schemas.auth import ApiKeyCreateRequest
from aila.platform.services.team_scope import team_context_scope
from aila.storage.database import async_session_scope, get_async_engine
from aila.storage.db_models import ApiKeyRecord, UserRecord

pytestmark = pytest.mark.asyncio


def _req() -> object:
    return types.SimpleNamespace(
        app=types.SimpleNamespace(state=types.SimpleNamespace(platform=None))
    )


def _auth(team_id: str | None, role: str = "admin") -> AuthContext:
    return AuthContext(
        user_id=f"u-{team_id}",
        role=role,
        auth_type="user",
        team_id=team_id,
        home_team_id=team_id,
        is_platform_admin=role == "admin" and team_id is None,
    )


async def _create(team_id: str | None) -> str:
    body = ApiKeyCreateRequest(role="operator", label=f"k-{uuid4().hex[:6]}")
    resp = await create_api_key(request=_req(), body=body, admin=_auth(team_id))
    return resp.key_id


@pytest.mark.usefixtures("test_db")
async def test_api_key_create_stamps_admin_team() -> None:
    key_id = await _create("team-a")
    async with async_session_scope() as session:
        rec = await session.get(ApiKeyRecord, key_id)
    assert rec is not None
    assert rec.team_id == "team-a"


@pytest.mark.usefixtures("test_db")
async def test_god_tier_key_is_team_less() -> None:
    key_id = await _create(None)
    async with async_session_scope() as session:
        rec = await session.get(ApiKeyRecord, key_id)
    assert rec is not None
    assert rec.team_id is None


@pytest.mark.usefixtures("test_db")
async def test_api_key_list_scoped_to_team() -> None:
    a = await _create("team-a")
    b = await _create("team-b")

    team_a = await list_api_keys(request=_req(), active_only=False, admin=_auth("team-a"))
    ids_a = {k.key_id for k in team_a.keys}
    assert a in ids_a
    assert b not in ids_a, "team-a admin must not see team-b's key"

    god = await list_api_keys(request=_req(), active_only=False, admin=_auth(None))
    ids_god = {k.key_id for k in god.keys}
    assert {a, b} <= ids_god, "god-tier admin sees every team's keys"


@pytest.mark.usefixtures("test_db")
async def test_api_key_revoke_blocked_cross_team() -> None:
    b = await _create("team-b")

    with pytest.raises(HTTPException) as exc:
        await revoke_api_key(request=_req(), key_id=b, admin=_auth("team-a"))
    assert exc.value.status_code == 404, "cross-team revoke must 404 (existence hidden)"

    resp = await revoke_api_key(request=_req(), key_id=b, admin=_auth("team-b"))
    assert resp.revoked is True


@pytest.mark.usefixtures("test_db")
async def test_api_key_godtier_binds_target_team() -> None:
    resp = await create_api_key(
        request=_req(),
        body=ApiKeyCreateRequest(role="operator", label="g", team_id="team-x"),
        admin=_auth(None),
    )
    async with async_session_scope() as session:
        rec = await session.get(ApiKeyRecord, resp.key_id)
    assert rec is not None
    assert rec.team_id == "team-x"


@pytest.mark.usefixtures("test_db")
async def test_api_key_godtier_no_team_stays_teamless() -> None:
    resp = await create_api_key(
        request=_req(),
        body=ApiKeyCreateRequest(role="operator", label="g"),
        admin=_auth(None),
    )
    async with async_session_scope() as session:
        rec = await session.get(ApiKeyRecord, resp.key_id)
    assert rec is not None
    assert rec.team_id is None


@pytest.mark.usefixtures("test_db")
async def test_api_key_teamscoped_refuses_foreign_team() -> None:
    with pytest.raises(HTTPException) as exc:
        await create_api_key(
            request=_req(),
            body=ApiKeyCreateRequest(role="operator", label="x", team_id="team-b"),
            admin=_auth("team-a"),
        )
    assert exc.value.status_code == 403


@pytest.mark.usefixtures("test_db")
async def test_api_key_teamscoped_own_team_ok() -> None:
    resp = await create_api_key(
        request=_req(),
        body=ApiKeyCreateRequest(role="operator", label="x", team_id="team-a"),
        admin=_auth("team-a"),
    )
    async with async_session_scope() as session:
        rec = await session.get(ApiKeyRecord, resp.key_id)
    assert rec is not None
    assert rec.team_id == "team-a"


@pytest.mark.usefixtures("test_db")
async def test_selected_platform_admin_retains_global_api_key_administration() -> None:
    selected = replace(_auth(None), team_id="team-a")
    foreign_key = await _create("team-b")

    with team_context_scope(TeamContext.from_auth(selected)):
        created = await create_api_key(
            request=_req(),
            body=ApiKeyCreateRequest(role="operator", label="selected-global", team_id="team-x"),
            admin=selected,
        )
    async with async_session_scope() as session:
        created_row = await session.get(ApiKeyRecord, created.key_id)
    assert created_row is not None
    assert created_row.team_id == "team-x"

    with team_context_scope(TeamContext.from_auth(selected)):
        listed = await list_api_keys(request=_req(), active_only=False, admin=selected)
    assert {foreign_key, created.key_id} <= {key.key_id for key in listed.keys}

    with team_context_scope(TeamContext.from_auth(selected)):
        revoked = await revoke_api_key(request=_req(), key_id=foreign_key, admin=selected)
    assert revoked.revoked is True


@pytest.mark.usefixtures("test_db")
async def test_api_key_list_batches_creator_usernames() -> None:
    creators = [
        UserRecord(username="creator-one"),
        UserRecord(username="creator-two"),
    ]
    keys = [
        ApiKeyRecord(hashed_key="unused-1", key_prefix="prefix-one", created_by=creators[0].id),
        ApiKeyRecord(hashed_key="unused-2", key_prefix="prefix-two", created_by=creators[1].id),
        ApiKeyRecord(hashed_key="unused-3", key_prefix="prefix-old", created_by="removed-user"),
    ]
    async with async_session_scope() as session:
        session.add_all([*creators, *keys])
        await session.commit()

    statements: list[str] = []
    engine = get_async_engine()

    def _capture(_conn, _cursor, statement, _params, _context, _executemany) -> None:
        statements.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", _capture)
    try:
        response = await list_api_keys(request=_req(), active_only=False, admin=_auth(None))
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", _capture)

    user_selects = [
        statement for statement in statements
        if statement.lstrip().upper().startswith("SELECT") and "FROM user_records" in statement
    ]
    assert len(user_selects) == 1
    by_creator = {key.created_by: key for key in response.keys}
    assert by_creator[creators[0].id].created_by_name == "creator-one"
    assert by_creator[creators[1].id].created_by_name == "creator-two"
    assert by_creator["removed-user"].created_by_name is None
