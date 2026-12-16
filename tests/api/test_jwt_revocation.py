"""Regression tests for access-token revocation on logout (issue #578)."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from math import ceil, floor

import jwt
import pytest
import pytest_asyncio
from httpx import AsyncClient
from redis.exceptions import RedisError

from aila.api.auth import hash_user_password, issue_user_jwt
from aila.storage.database import async_session_scope
from aila.storage.db_models import UserRecord


class _FakeRedis:
    def __init__(self, *, fail_on: str | None = None) -> None:
        self.fail_on = fail_on
        self.expiries: dict[str, int] = {}

    async def set(self, key: str, value: str, *, ex: int) -> None:
        if self.fail_on == "set":
            raise RedisError("revocation write unavailable")
        assert value == "1"
        self.expiries[key] = ex

    async def exists(self, key: str) -> int:
        if self.fail_on == "exists":
            raise RedisError("revocation lookup unavailable")
        return int(key in self.expiries)


def _install_redis(monkeypatch: pytest.MonkeyPatch, redis: _FakeRedis) -> None:
    @asynccontextmanager
    async def get_redis() -> AsyncGenerator[_FakeRedis]:
        yield redis

    monkeypatch.setattr("aila.api.auth.get_redis", get_redis)


@pytest_asyncio.fixture()
async def revocation_user(test_db: None) -> UserRecord:
    assert test_db is None
    user = UserRecord(
        username="revocation-admin",
        hashed_password=hash_user_password("SecurePass1!"),
        role="admin",
        is_active=True,
    )
    async with async_session_scope() as session:
        session.add(user)
        await session.commit()
        await session.refresh(user)
    return user


@pytest.mark.asyncio
async def test_logout_revokes_current_jti_for_remaining_life_and_blocks_mutation(
    async_client: AsyncClient,
    revocation_user: UserRecord,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    redis = _FakeRedis()
    _install_redis(monkeypatch, redis)
    token, _ = issue_user_jwt(revocation_user.id, revocation_user.role)
    headers = {"Authorization": f"Bearer {token}"}

    before_logout = await async_client.get("/auth/sessions", headers=headers)
    assert before_logout.status_code == 200, before_logout.text

    claims = jwt.decode(token, options={"verify_signature": False})
    before_ttl = claims["exp"] - datetime.now(UTC).timestamp()
    response = await async_client.post("/auth/logout", headers=headers)
    after_ttl = claims["exp"] - datetime.now(UTC).timestamp()

    assert response.status_code == 200, response.text
    assert response.json()["data"]["revoked"] is True
    key = f"aila:auth:revoked-jwt:{claims['jti']}"
    assert key in redis.expiries
    assert floor(after_ttl) <= redis.expiries[key] <= ceil(before_ttl)

    mutation = await async_client.post(
        "/tags/vocabulary",
        headers=headers,
        json={"tag_key": "post-logout", "description": "must not persist"},
    )
    assert mutation.status_code == 401, mutation.text

    fresh_token, _ = issue_user_jwt(revocation_user.id, revocation_user.role)
    vocabulary = await async_client.get(
        "/tags/vocabulary",
        headers={"Authorization": f"Bearer {fresh_token}"},
    )
    assert vocabulary.status_code == 200, vocabulary.text
    assert "post-logout" not in {item["tag_key"] for item in vocabulary.json()["data"]}


@pytest.mark.asyncio
async def test_revocation_validation_fails_closed_when_redis_fails(
    async_client: AsyncClient,
    revocation_user: UserRecord,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _install_redis(monkeypatch, _FakeRedis(fail_on="exists"))
    token, _ = issue_user_jwt(revocation_user.id, revocation_user.role)

    response = await async_client.post(
        "/tags/vocabulary",
        headers={"Authorization": f"Bearer {token}"},
        json={"tag_key": "redis-outage", "description": "must fail closed"},
    )

    assert response.status_code == 503, response.text
    assert response.json()["detail"] == "Token revocation state is unavailable -- retry after Redis recovers"
