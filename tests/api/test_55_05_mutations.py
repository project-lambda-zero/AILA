"""Tests for Phase 55 Plan 05: Bulk findings update and explain endpoint.

Covers:
  API-16: PATCH /vulnerability/findings/bulk atomic status update
  API-10: GET /vulnerability/reports/{run_id}/explain cache-first logic
"""
from __future__ import annotations

import pytest
import pytest_asyncio
from httpx import AsyncClient

from aila.api.auth import issue_jwt_token
from aila.platform.contracts._common import utc_now
from aila.storage.database import async_session_scope, session_scope
from aila.storage.db_models import ExplainCacheRecord, TeamRecord


@pytest_asyncio.fixture(scope="function")
async def team_scoped_operator(operator_key_record) -> tuple[str, str]:
    """Return an active operator identity and its team for route behavior tests."""
    team = TeamRecord(name="mutation-test-operator-team")
    operator_key_record.team_id = team.id
    async with async_session_scope() as session:
        session.add(team)
        await session.merge(operator_key_record)
        await session.commit()
    token, _ = issue_jwt_token(operator_key_record)
    return token, team.id


@pytest_asyncio.fixture(scope="function")
async def team_scoped_findings(seeded_findings, team_scoped_operator: tuple[str, str]):
    """Put seeded findings in the active operator's effective team."""
    _, team_id = team_scoped_operator
    async with async_session_scope() as session:
        for finding in seeded_findings:
            finding.team_id = team_id
            await session.merge(finding)
        await session.commit()
    return seeded_findings


@pytest.mark.asyncio
async def test_bulk_update_operator(
    async_client: AsyncClient,
    team_scoped_operator: tuple[str, str],
    team_scoped_findings,
) -> None:
    """PATCH /vulnerability/findings/bulk with operator token updates status atomically (API-16)."""
    token, _ = team_scoped_operator
    ids = [f.id for f in team_scoped_findings]
    response = await async_client.patch(
        "/vulnerability/findings/bulk",
        json={"finding_ids": ids, "status": "remediated"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    # PATCH /vulnerability/findings/bulk returns
    # ``DataEnvelope[BulkUpdateResponse]``; the operator-facing payload
    # lives under ``data``. The endpoint wrapper landed with D-27 and the
    # bulk handler was updated to return ``DataEnvelope(data=...)`` in
    # aila.modules.vulnerability.api_router.bulk_update_findings.
    body = response.json()
    assert body["data"]["status"] == "updated"
    assert body["data"]["count"] == len(ids)


@pytest.mark.asyncio
async def test_bulk_update_reader_forbidden(
    async_client: AsyncClient,
    team_scoped_reader_token: str,
    seeded_findings,
) -> None:
    """PATCH /vulnerability/findings/bulk with reader token -> 403 (D-15, D-22)."""
    ids = [f.id for f in seeded_findings]
    response = await async_client.patch(
        "/vulnerability/findings/bulk",
        json={"finding_ids": ids, "status": "remediated"},
        headers={"Authorization": f"Bearer {team_scoped_reader_token}"},
    )
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_bulk_update_invalid_status(
    async_client: AsyncClient,
    team_scoped_operator: tuple[str, str],
    team_scoped_findings,
) -> None:
    """PATCH /vulnerability/findings/bulk with invalid status -> 422 (model_validator in schema)."""
    token, _ = team_scoped_operator
    ids = [f.id for f in team_scoped_findings]
    response = await async_client.patch(
        "/vulnerability/findings/bulk",
        json={"finding_ids": ids, "status": "hacked"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_explain_cached(
    async_client: AsyncClient, admin_token: str, seeded_run
) -> None:
    """GET /vulnerability/reports/{run_id}/explain returns 200 if ExplainCacheRecord exists (D-17)."""
    # Pre-seed an ExplainCacheRecord
    with session_scope() as session:
        cache = ExplainCacheRecord(
            run_id=seeded_run.id,
            content="CVE-2023-0001 is critical because...",
            cached_at=utc_now(),
        )
        session.add(cache)
        session.commit()

    response = await async_client.get(
        f"/vulnerability/reports/{seeded_run.id}/explain",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 200
    # GET /vulnerability/reports/{run_id}/explain returns
    # ``DataEnvelope[ExplainCachedResponse]`` on cache hit; the cached
    # ``content`` string lives under ``data``.
    body = response.json()
    assert "content" in body["data"]
    assert "CVE-2023-0001" in body["data"]["content"]


@pytest.mark.asyncio
async def test_explain_not_cached_no_platform(
    async_client: AsyncClient, admin_token: str, seeded_run
) -> None:
    """GET /vulnerability/reports/{run_id}/explain with cache miss + platform=None -> 503."""
    response = await async_client.get(
        f"/vulnerability/reports/{seeded_run.id}/explain",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert response.status_code == 503
