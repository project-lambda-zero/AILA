"""Synthetic multi-provider regressions for persisted OIDC identity binding."""
from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import jwt
import pytest
from httpx import AsyncClient
from sqlmodel import select

from aila.api.routers.oidc import _make_state_jwt, _validated_oidc_issuer
from aila.storage.database import async_session_scope
from aila.storage.db_models import OIDCProviderRecord, UserRecord

_REDIRECT_URI = "http://localhost:3000/auth/callback"


def _issuer(tenant: str | None) -> str:
    assert tenant is not None
    return f"https://login.microsoftonline.com/{tenant}/v2.0"


async def _provider(
    tenant: str,
    team_id: str,
    *,
    enabled: bool = True,
) -> OIDCProviderRecord:
    provider = OIDCProviderRecord(
        id=f"provider-{uuid4().hex}",
        provider_name=f"provider-{uuid4().hex[:8]}",
        provider_type="microsoft",
        tenant_id=tenant,
        client_id=f"client-{tenant}",
        client_secret_encrypted="secret-reference",
        is_enabled=enabled,
        default_team_id=team_id,
    )
    async with async_session_scope() as session:
        session.add(provider)
        await session.commit()
    return provider


async def _user(
    username: str,
    subject: str,
    *,
    provider: OIDCProviderRecord | None = None,
    role: str = "operator",
    team_id: str = "team-a",
) -> UserRecord:
    user = UserRecord(
        username=username,
        oidc_sub=subject,
        oidc_provider_id=provider.id if provider else None,
        oidc_issuer=_issuer(provider.tenant_id) if provider else None,
        role=role,
        team_id=team_id,
        is_active=True,
    )
    async with async_session_scope() as session:
        session.add(user)
        await session.commit()
    return user


async def _callback(
    client: AsyncClient,
    provider: OIDCProviderRecord,
    subject: str,
    *,
    claims: dict | None = None,
    mock_app: MagicMock | None = None,
):
    token_claims = {
        "sub": subject,
        "iss": _issuer(provider.tenant_id),
        "email": f"{subject}@example.com",
        "name": "Test User",
    }
    if claims:
        token_claims.update(claims)
    app = mock_app or MagicMock()
    app.acquire_token_by_authorization_code.return_value = {
        "id_token_claims": token_claims,
        "access_token": "synthetic-access-token",
    }
    state_token = _make_state_jwt(_REDIRECT_URI, provider_id=provider.id)
    with patch("msal.ConfidentialClientApplication", return_value=app), patch(
        "aila.api.routers.oidc._decrypt_client_secret",
        new=AsyncMock(return_value="decrypted-test-secret"),
    ):
        return await client.get(
            "/auth/oidc/callback",
            params={
                "code": "synthetic-code",
                "state": state_token,
                "redirect_uri": _REDIRECT_URI,
            },
            cookies={"oidc_state": state_token},
        )


async def _users_for_subject(subject: str) -> list[UserRecord]:
    async with async_session_scope() as session:
        result = await session.exec(select(UserRecord).where(UserRecord.oidc_sub == subject))
        return list(result.all())


@pytest.mark.asyncio
async def test_two_provider_subject_collision_creates_distinct_role_and_team_tokens(
    async_client: AsyncClient,
) -> None:
    subject = f"shared-{uuid4().hex}"
    victim_provider = await _provider("tenant-victim", "team-victim")
    attacker_provider = await _provider("tenant-attacker", "team-attacker")
    victim = await _user(
        "test_user",
        subject,
        provider=victim_provider,
        role="admin",
        team_id="team-victim",
    )

    attacker_response = await _callback(
        async_client,
        attacker_provider,
        subject,
        claims={"role": "reader"},
    )
    assert attacker_response.status_code == 200, attacker_response.text

    users = await _users_for_subject(subject)
    assert len(users) == 2
    attacker = next(user for user in users if user.oidc_provider_id == attacker_provider.id)
    persisted_victim = next(user for user in users if user.id == victim.id)
    assert attacker.id != victim.id
    assert attacker.oidc_issuer == _issuer("tenant-attacker")
    assert attacker.role == "reader"
    assert attacker.team_id == "team-attacker"
    assert persisted_victim.role == "admin"
    assert persisted_victim.team_id == "team-victim"

    attacker_token = jwt.decode(
        attacker_response.json()["data"]["access_token"],
        options={"verify_signature": False},
    )
    assert attacker_token["user_id"] == attacker.id
    assert attacker_token["role"] == "reader"
    assert attacker_token["team_id"] == "team-attacker"

    victim_response = await _callback(
        async_client,
        victim_provider,
        subject,
        claims={"role": "reader"},
    )
    assert victim_response.status_code == 200, victim_response.text
    victim_token = jwt.decode(
        victim_response.json()["data"]["access_token"],
        options={"verify_signature": False},
    )
    assert victim_token["user_id"] == victim.id
    assert victim_token["role"] == "admin"
    assert victim_token["team_id"] == "team-victim"
    assert len(await _users_for_subject(subject)) == 2


@pytest.mark.asyncio
async def test_legacy_subject_is_ambiguous_with_multiple_providers(
    async_client: AsyncClient,
) -> None:
    subject = f"legacy-{uuid4().hex}"
    first = await _provider("tenant-first", "team-a")
    await _provider("tenant-second", "team-b")
    legacy = await _user(f"legacy-{uuid4().hex[:8]}", subject)

    response = await _callback(async_client, first, subject)

    assert response.status_code == 409, response.text
    assert "cannot be safely assigned" in response.json()["detail"]
    persisted = (await _users_for_subject(subject))[0]
    assert persisted.id == legacy.id
    assert persisted.oidc_provider_id is None
    assert persisted.oidc_issuer is None


@pytest.mark.asyncio
async def test_sole_provider_safely_binds_one_legacy_identity(
    async_client: AsyncClient,
) -> None:
    subject = f"legacy-{uuid4().hex}"
    provider = await _provider("tenant-only", "team-legacy")
    legacy = await _user(f"legacy-{uuid4().hex[:8]}", subject, team_id="team-legacy")

    response = await _callback(async_client, provider, subject)

    assert response.status_code == 200, response.text
    persisted = (await _users_for_subject(subject))[0]
    assert persisted.id == legacy.id
    assert persisted.oidc_provider_id == provider.id
    assert persisted.oidc_issuer == _issuer("tenant-only")


@pytest.mark.asyncio
async def test_duplicate_legacy_subjects_fail_explicitly(
    async_client: AsyncClient,
) -> None:
    subject = f"legacy-{uuid4().hex}"
    provider = await _provider("tenant-only", "team-a")
    await _user(f"legacy-a-{uuid4().hex[:8]}", subject)
    await _user(f"legacy-b-{uuid4().hex[:8]}", subject)

    response = await _callback(async_client, provider, subject)

    assert response.status_code == 409, response.text
    assert "multiple accounts share this subject" in response.json()["detail"]
    assert all(
        user.oidc_provider_id is None for user in await _users_for_subject(subject)
    )


@pytest.mark.asyncio
async def test_disabled_provider_fails_before_token_exchange(
    async_client: AsyncClient,
) -> None:
    provider = await _provider("tenant-disabled", "team-a", enabled=False)
    app = MagicMock()

    response = await _callback(async_client, provider, "disabled-subject", mock_app=app)

    assert response.status_code == 404, response.text
    assert "not found or disabled" in response.json()["detail"]
    app.acquire_token_by_authorization_code.assert_not_called()
    assert await _users_for_subject("disabled-subject") == []


@pytest.mark.asyncio
async def test_token_issuer_must_match_selected_provider(
    async_client: AsyncClient,
) -> None:
    subject = f"issuer-{uuid4().hex}"
    provider = await _provider("tenant-selected", "team-a")

    response = await _callback(
        async_client,
        provider,
        subject,
        claims={"iss": _issuer("tenant-other")},
    )

    assert response.status_code == 401, response.text
    assert response.json()["detail"] == (
        "OIDC token issuer does not match the selected provider"
    )
    assert await _users_for_subject(subject) == []


def test_generic_issuer_retains_significant_trailing_slash() -> None:
    issuer = "https://tenant.example.com/"
    provider = OIDCProviderRecord(
        provider_name="generic",
        provider_type="generic",
        issuer_url=issuer,
        client_id="client",
        client_secret_encrypted="secret-reference",
    )

    assert _validated_oidc_issuer(provider, {"iss": issuer}) == issuer
