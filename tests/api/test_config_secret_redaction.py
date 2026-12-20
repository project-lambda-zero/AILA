"""Config secret-value redaction tests for #50 (C6).

The config router is readable by team-scoped authenticated users, so
secret-classed values (api_key/hmac_key/token/...) must not be returned
verbatim to non-admins. Secret values are redacted for non-admin callers;
admins still see them. Stored secret-reference UUIDs are replaced by a
readable label for every role.
"""
from __future__ import annotations

from collections.abc import AsyncGenerator
from uuid import uuid4

import pytest_asyncio
from httpx import AsyncClient
from pydantic import BaseModel
from sqlmodel import select

from aila.api.routers.config import _entry_to_response
from aila.storage.database import async_session_scope
from aila.storage.db_models import ConfigEntryRecord

_KEYS = ("probe_api_key", "log_level")


class _SecretSchema(BaseModel):
    probe_api_key: str = "default-api-key"
    log_level: str = "info"


@pytest_asyncio.fixture(scope="function")
async def config_secret_client(
    async_client_with_registries: AsyncClient,
) -> AsyncGenerator[AsyncClient, None]:
    """Provide a client with the platform test schema registered."""
    registry = async_client_with_registries._transport.app.state.platform.runtime.config_registry
    await registry.register("platform", _SecretSchema)
    yield async_client_with_registries


async def _seed_config() -> None:
    async with async_session_scope() as session:
        existing = (
            await session.exec(
                select(ConfigEntryRecord).where(
                    ConfigEntryRecord.namespace == "platform",
                    ConfigEntryRecord.key.in_(_KEYS),
                )
            )
        ).all()
        for row in existing:
            await session.delete(row)
        # SQLAlchemy orders INSERTs before DELETEs within one flush; force the
        # deletes out first so re-seeding does not trip the unique constraint.
        await session.flush()
        session.add(
            ConfigEntryRecord(namespace="platform", key="probe_api_key", value="s3cr3t-value")
        )
        session.add(
            ConfigEntryRecord(namespace="platform", key="log_level", value="info")
        )
        await session.commit()


async def test_reader_gets_redacted_secret(
    config_secret_client: AsyncClient, team_scoped_reader_token: str,
) -> None:
    await _seed_config()
    resp = await config_secret_client.get(
        "/config/platform/probe_api_key",
        headers={"Authorization": f"Bearer {team_scoped_reader_token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["value"] == "[REDACTED]"


async def test_admin_gets_plaintext_secret(config_secret_client: AsyncClient, admin_token: str) -> None:
    await _seed_config()
    resp = await config_secret_client.get(
        "/config/platform/probe_api_key",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["value"] == "s3cr3t-value"


async def test_reader_sees_nonsecret_plaintext(
    config_secret_client: AsyncClient, team_scoped_reader_token: str,
) -> None:
    await _seed_config()
    resp = await config_secret_client.get(
        "/config/platform/log_level",
        headers={"Authorization": f"Bearer {team_scoped_reader_token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["value"] == "info"


async def test_reader_list_redacts_secret_only(
    config_secret_client: AsyncClient, team_scoped_reader_token: str,
) -> None:
    await _seed_config()
    resp = await config_secret_client.get(
        "/config/platform",
        headers={"Authorization": f"Bearer {team_scoped_reader_token}"},
    )
    assert resp.status_code == 200
    by_key = {item["key"]: item["value"] for item in resp.json()["items"]}
    assert by_key["probe_api_key"] == "[REDACTED]"
    assert by_key["log_level"] == "info"


class _SecretRefSchema(BaseModel):
    credential_secret_ref: str = "default-secret-reference"


async def test_secret_ref_is_labeled_for_all_reads_without_changing_updates(
    async_client_with_registries: AsyncClient,
    admin_token: str,
) -> None:
    registry = async_client_with_registries._transport.app.state.platform.runtime.config_registry
    await registry.register("vault", _SecretRefSchema)
    secret_ref = str(uuid4())

    update = await async_client_with_registries.put(
        "/config/vault/credential_secret_ref",
        json={"value": secret_ref},
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert update.status_code == 200, update.text
    assert update.json()["effective_value"] == "Stored secret reference"
    assert secret_ref not in update.text

    async with async_session_scope() as session:
        stored = (
            await session.exec(
                select(ConfigEntryRecord).where(
                    ConfigEntryRecord.namespace == "vault",
                    ConfigEntryRecord.key == "credential_secret_ref",
                )
            )
        ).one()
    assert stored.value == secret_ref

    headers = {"Authorization": f"Bearer {admin_token}"}
    single = await async_client_with_registries.get(
        "/config/vault/credential_secret_ref",
        headers=headers,
    )
    listing = await async_client_with_registries.get("/config/vault", headers=headers)
    assert single.status_code == 200
    assert listing.status_code == 200
    listed = listing.json()["items"][0]
    non_admin = _entry_to_response(stored, registry=registry, redact=True)
    for projection in (single.json(), listed, non_admin.model_dump(mode="json")):
        assert projection["effective_value"] == "Stored secret reference"
        assert projection["value"] == "Stored secret reference"
        assert secret_ref not in str(projection)
