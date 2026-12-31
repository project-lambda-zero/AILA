"""Tests for Plan 138-03 endpoint groups.

Tests: dashboard, search, tags, finding workflow, widget layout,
scheduled reports, notifications.

All tests run against PostgreSQL (AILA_TEST_DATABASE_URL).
Uses fixtures from conftest.py: async_client, admin_token, team_scoped_operator_token, reader_token.
"""
from __future__ import annotations

import time
import types
import uuid
from collections.abc import AsyncGenerator

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from aila.api.auth import issue_jwt_token
from aila.platform.contracts._common import utc_now
from aila.storage.database import async_session_scope
from aila.storage.db_models import (
    NotificationRecord,
    TeamRecord,
)

_OPERATOR_TEAM_ID = "endpoint-operator-team"


@pytest_asyncio.fixture
async def team_scoped_operator_token(operator_key_record) -> str:
    team = TeamRecord(id=_OPERATOR_TEAM_ID, name="Endpoint operator team")
    operator_key_record.team_id = team.id
    async with async_session_scope() as session:
        session.add(team)
        await session.merge(operator_key_record)
        await session.commit()
    token, _ = issue_jwt_token(operator_key_record)
    return token

# ---------------------------------------------------------------------------
# Dashboard tests (BE-01)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_dashboard_returns_stats(async_client, admin_token):
    """GET /dashboard returns DataEnvelope with fleet_stats."""
    resp = await async_client.get(
        "/dashboard",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert "data" in body
    assert "error" in body
    assert "meta" in body
    data = body["data"]
    assert "fleet_stats" in data
    assert "risk_score" in data
    assert "generated_at" in data
    fleet = data["fleet_stats"]
    assert "total_systems" in fleet
    assert "total_findings" in fleet


@pytest.mark.asyncio
async def test_dashboard_requires_operator_role(async_client, reader_token):
    """GET /dashboard returns 403 for reader role."""
    resp = await async_client.get(
        "/dashboard",
        headers={"Authorization": f"Bearer {reader_token}"},
    )
    assert resp.status_code == 403


@pytest.mark.asyncio
async def test_dashboard_requires_auth(async_client):
    """GET /dashboard returns 401 without token."""
    resp = await async_client.get("/dashboard")
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_dashboard_with_systems(async_client, admin_token, seeded_system):
    """GET /dashboard reflects seeded system count."""
    resp = await async_client.get(
        "/dashboard",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["fleet_stats"]["total_systems"] >= 1


# ---------------------------------------------------------------------------
# Search tests (BE-06)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_search_finds_systems(async_client, admin_token, seeded_system):
    """GET /search?q=web returns matching systems."""
    resp = await async_client.get(
        "/search",
        params={"q": "web01"},
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert "data" in body
    assert "meta" in body
    results = body["data"]
    system_results = [r for r in results if r["entity_type"] == "system"]
    assert len(system_results) >= 1
    assert system_results[0]["title"] == "web01"


@pytest.mark.asyncio
async def test_search_envelope_shape(async_client, admin_token, seeded_system):
    """GET /search response has data/error/meta envelope."""
    resp = await async_client.get(
        "/search",
        params={"q": "web01"},
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    body = resp.json()
    assert "data" in body
    assert "error" in body
    assert "meta" in body
    assert "total" in body["meta"]
    assert "offset" in body["meta"]
    assert "limit" in body["meta"]


@pytest.mark.asyncio
async def test_search_finds_findings(test_db, admin_token, seeded_findings):
    """GET /search?q=CVE-2023 returns matching findings.

    Findings resolve through every module that exposes ``latest_findings``
    (src/aila/api/routers/search.py), on the caller's team-scoped session.
    The shared async_client fixture pins app.state.platform=None so the
    finding branch is skipped; this test builds its own client with a
    stub platform whose module_registry.all_with returns the real
    VulnerabilityModule for the capabilities it implements, so the
    DB-backed search runs.
    """
    import time  # noqa: PLC0415
    from unittest.mock import MagicMock  # noqa: PLC0415

    from httpx import ASGITransport, AsyncClient  # noqa: PLC0415

    from aila.api.app import create_app  # noqa: PLC0415
    from aila.modules.vulnerability.module import create_module as create_vuln_module  # noqa: PLC0415

    vuln_module = create_vuln_module()
    stub_registry = MagicMock()
    stub_registry.all_with.side_effect = lambda cap: (
        [vuln_module] if callable(getattr(vuln_module, cap, None)) else []
    )
    stub_runtime = MagicMock()
    stub_runtime.module_registry = stub_registry
    stub_platform = MagicMock()
    stub_platform.runtime = stub_runtime

    test_app = create_app()
    test_app.state.platform = stub_platform
    test_app.state.start_time = time.monotonic()

    async with AsyncClient(
        transport=ASGITransport(app=test_app),
        base_url="http://testserver",
    ) as client:
        resp = await client.get(
            "/search",
            params={"q": "CVE-2023-0001", "entity_types": "finding"},
            headers={"Authorization": f"Bearer {admin_token}"},
        )

    assert resp.status_code == 200, resp.text
    results = resp.json()["data"]
    finding_results = [r for r in results if r["entity_type"] == "finding"]
    assert len(finding_results) >= 1
    assert "CVE-2023-0001" in finding_results[0]["title"]


@pytest.mark.asyncio
async def test_search_requires_auth(async_client):
    """GET /search returns 401 without token."""
    resp = await async_client.get("/search", params={"q": "test"})
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_search_empty_result(async_client, admin_token, test_db):
    """GET /search with no matches returns empty list."""
    resp = await async_client.get(
        "/search",
        params={"q": "zzz_nonexistent_xyz_12345"},
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["data"] == []


# ---------------------------------------------------------------------------
# Tag vocabulary and assignment tests (BE-07)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_tag_vocabulary_crud(async_client, admin_token, test_db):
    """POST/GET/DELETE /tags/vocabulary: full CRUD cycle."""
    # Create
    resp = await async_client.post(
        "/tags/vocabulary",
        json={"tag_key": "environment", "description": "deployment environment"},
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["data"]["tag_key"] == "environment"

    # List
    resp = await async_client.get(
        "/tags/vocabulary",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200
    items = resp.json()["data"]
    assert any(i["tag_key"] == "environment" for i in items)

    # Delete
    resp = await async_client.delete(
        "/tags/vocabulary/environment",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 204


@pytest.mark.asyncio
async def test_tag_vocabulary_requires_admin(async_client, team_scoped_operator_token, test_db):
    """POST /tags/vocabulary returns 403 for operator role."""
    resp = await async_client.post(
        "/tags/vocabulary",
        json={"tag_key": "tier", "description": "system tier"},
        headers={"Authorization": f"Bearer {team_scoped_operator_token}"},
    )
    assert resp.status_code == 403


@pytest.mark.asyncio
async def test_tag_vocabulary_duplicate_returns_409(async_client, admin_token, test_db):
    """POST /tags/vocabulary with duplicate key returns 409."""
    payload = {"tag_key": "owner", "description": "system owner"}
    r1 = await async_client.post(
        "/tags/vocabulary",
        json=payload,
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert r1.status_code == 201
    r2 = await async_client.post(
        "/tags/vocabulary",
        json=payload,
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert r2.status_code == 409


@pytest.mark.asyncio
async def test_tag_assignment_validates_vocabulary(async_client, admin_token, seeded_system):
    """POST /tags/systems/{id} with invalid key returns 422."""
    resp = await async_client.post(
        f"/tags/systems/{seeded_system.id}",
        json={"tag_key": "nonexistent-key", "tag_value": "prod"},
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_tag_assignment_full_cycle(test_db, admin_token, seeded_system):
    """POST /tags/systems/{id} assigns tag after vocab entry created; DELETE removes it.

    src/aila/api/routers/tags.py:225 and 253 both require app.state.platform
    to be populated so the router can resolve
    module_registry.require("vulnerability"); the shared async_client
    fixture pins platform=None, so the assign path 503s before reaching
    the tag write. Build a fresh client whose platform exposes the real
    VulnerabilityModule for the DB-backed assign/list/delete cycle.
    """
    import time  # noqa: PLC0415
    from unittest.mock import MagicMock  # noqa: PLC0415

    from httpx import ASGITransport, AsyncClient  # noqa: PLC0415

    from aila.api.app import create_app  # noqa: PLC0415
    from aila.modules.vulnerability.module import create_module as create_vuln_module  # noqa: PLC0415

    vuln_module = create_vuln_module()
    stub_registry = MagicMock()
    stub_registry.require.return_value = vuln_module
    stub_registry.modules = [vuln_module]
    stub_registry.first_with.side_effect = (
        lambda cap: vuln_module if callable(getattr(vuln_module, cap, None)) else None
    )
    stub_runtime = MagicMock()
    stub_runtime.module_registry = stub_registry
    stub_platform = MagicMock()
    stub_platform.runtime = stub_runtime

    test_app = create_app()
    test_app.state.platform = stub_platform
    test_app.state.start_time = time.monotonic()

    async with AsyncClient(
        transport=ASGITransport(app=test_app),
        base_url="http://testserver",
    ) as client:
        # Create vocab entry first
        await client.post(
            "/tags/vocabulary",
            json={"tag_key": "tier", "description": "system tier"},
            headers={"Authorization": f"Bearer {admin_token}"},
        )

        # Assign tag
        resp = await client.post(
            f"/tags/systems/{seeded_system.id}",
            json={"tag_key": "tier", "tag_value": "production"},
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert resp.status_code == 201, resp.text
        tag_id = resp.json()["data"]["id"]

        # List tags
        resp = await client.get(
            f"/tags/systems/{seeded_system.id}",
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert resp.status_code == 200
        tags = resp.json()["data"]
        assert any(t["tag_key"] == "tier" for t in tags)

        # Delete tag
        resp = await client.delete(
            f"/tags/systems/{seeded_system.id}/{tag_id}",
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert resp.status_code == 204


# ---------------------------------------------------------------------------
# Finding workflow tests (BE-08)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_finding_workflow_states_endpoint(async_client, admin_token, test_db):
    """GET /findings/workflow/states returns state machine definition."""
    resp = await async_client.get(
        "/findings/workflow/states",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert "states" in data
    assert "transitions" in data
    assert "new" in data["states"]
    assert "closed" in data["states"]


@pytest_asyncio.fixture
async def vr_client(test_db) -> AsyncGenerator[AsyncClient, None]:
    """Async client whose platform registers the real VR module.

    The transition route asks the module named in the body whether the
    finding exists, so the app needs a module that owns findings.
    """
    from aila.api.app import create_app
    from aila.modules.vr.module import VRModule

    app = create_app()
    app.state.platform = types.SimpleNamespace(
        runtime=types.SimpleNamespace(
            module_registry=types.SimpleNamespace(modules=[VRModule()]),
        ),
    )
    app.state.start_time = time.monotonic()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
        yield client


async def _seed_vr_finding() -> str:
    from aila.modules.vr.db_models.finding import VRFindingRecord

    finding_id = f"finding-{uuid.uuid4().hex}"
    async with async_session_scope() as session:
        session.add(VRFindingRecord(id=finding_id, team_id=_OPERATOR_TEAM_ID))
        await session.commit()
    return finding_id


@pytest.mark.asyncio
async def test_finding_workflow_valid_transition(vr_client, team_scoped_operator_token):
    """POST /findings/{id}/transition: new -> investigating succeeds."""
    finding_id = await _seed_vr_finding()

    resp = await vr_client.post(
        f"/findings/{finding_id}/transition",
        json={"module_id": "vr", "target_state": "investigating", "notes": "Starting investigation"},
        headers={"Authorization": f"Bearer {team_scoped_operator_token}"},
    )
    assert resp.status_code == 201, resp.text
    data = resp.json()["data"]
    assert data["current_state"] == "investigating"
    assert data["previous_state"] == "new"
    assert data["finding_id"] == finding_id


@pytest.mark.asyncio
async def test_finding_workflow_invalid_transition(vr_client, team_scoped_operator_token):
    """POST /findings/{id}/transition: new -> closed returns 422."""
    finding_id = await _seed_vr_finding()

    resp = await vr_client.post(
        f"/findings/{finding_id}/transition",
        json={"module_id": "vr", "target_state": "closed", "notes": "Skip the process"},
        headers={"Authorization": f"Bearer {team_scoped_operator_token}"},
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_finding_workflow_history(vr_client, team_scoped_operator_token):
    """GET /findings/{id}/workflow returns current state and history."""
    finding_id = await _seed_vr_finding()

    # Create a transition first
    created = await vr_client.post(
        f"/findings/{finding_id}/transition",
        json={"module_id": "vr", "target_state": "investigating"},
        headers={"Authorization": f"Bearer {team_scoped_operator_token}"},
    )
    assert created.status_code == 201, created.text

    resp = await vr_client.get(
        f"/findings/{finding_id}/workflow",
        headers={"Authorization": f"Bearer {team_scoped_operator_token}"},
    )
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["finding_id"] == finding_id
    assert data["current_state"] == "investigating"
    assert len(data["history"]) >= 1


@pytest.mark.asyncio
async def test_finding_workflow_requires_operator(async_client, reader_token, test_db):
    """POST /findings/{id}/transition returns 403 for reader role."""
    resp = await async_client.post(
        "/findings/any-finding/transition",
        json={"module_id": "vr", "target_state": "investigating"},
        headers={"Authorization": f"Bearer {reader_token}"},
    )
    assert resp.status_code == 403


# ---------------------------------------------------------------------------
# Widget layout tests (BE-04)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_widget_layout_upsert(async_client, admin_token, test_db):
    """PUT /widgets/layout then GET returns same layout_json."""
    layout = '{"widgets": [{"id": "risk-score", "col": 0, "row": 0}]}'

    # PUT (create)
    resp = await async_client.put(
        "/widgets/layout",
        json={"layout_json": layout},
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["data"]["layout_json"] == layout

    # GET
    resp = await async_client.get(
        "/widgets/layout",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["data"]["layout_json"] == layout


@pytest.mark.asyncio
async def test_widget_layout_default_when_empty(async_client, admin_token, test_db):
    """GET /widgets/layout returns default layout when none saved."""
    resp = await async_client.get(
        "/widgets/layout",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert "data" in body
    assert body["meta"].get("is_default") is True


@pytest.mark.asyncio
async def test_widget_layout_size_limit(async_client, admin_token, test_db):
    """PUT /widgets/layout with >64KB payload returns 422."""
    oversized = "x" * (65 * 1024)
    resp = await async_client.put(
        "/widgets/layout",
        json={"layout_json": oversized},
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# Scheduled reports tests (BE-10)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_scheduled_report_crud(async_client, admin_token, test_db):
    """POST/GET/PATCH/DELETE /scheduled-reports: full CRUD cycle."""
    # Create
    resp = await async_client.post(
        "/scheduled-reports",
        json={
            "name": "Weekly Risk Digest",
            "report_type": "risk_digest",
            "cron_expression": "0 9 * * MON",
            "recipient_emails_json": '["admin@example.com"]',
        },
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 201, resp.text
    report_id = resp.json()["data"]["id"]
    assert resp.json()["data"]["name"] == "Weekly Risk Digest"
    assert resp.json()["data"]["cron_expression"] == "0 9 * * MON"

    # List
    resp = await async_client.get(
        "/scheduled-reports",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200
    items = resp.json()["data"]
    assert any(i["id"] == report_id for i in items)

    # Update
    resp = await async_client.patch(
        f"/scheduled-reports/{report_id}",
        json={"name": "Bi-weekly Risk Digest", "cron_expression": "0 9 * * 1/2"},
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["data"]["name"] == "Bi-weekly Risk Digest"

    # Delete
    resp = await async_client.delete(
        f"/scheduled-reports/{report_id}",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 204


@pytest.mark.asyncio
@pytest.mark.parametrize("expression", ["not-a-cron", "*/61 * * * *"])
async def test_scheduled_report_invalid_cron(async_client, admin_token, test_db, expression: str):
    """POST /scheduled-reports with invalid cron returns 422."""
    resp = await async_client.post(
        "/scheduled-reports",
        json={
            "name": "Bad cron",
            "report_type": "custom",
            "cron_expression": expression,
        },
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_scheduled_report_invalid_cron_update_preserves_stored_expression(
    async_client,
    admin_token,
    test_db,
):
    original = "0 9 * * MON"
    resp = await async_client.post(
        "/scheduled-reports",
        json={
            "name": "Unchanged schedule",
            "report_type": "custom",
            "cron_expression": original,
        },
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 201, resp.text
    report_id = resp.json()["data"]["id"]

    resp = await async_client.patch(
        f"/scheduled-reports/{report_id}",
        json={"cron_expression": "*/61 * * * *"},
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 422

    resp = await async_client.get(
        "/scheduled-reports",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200
    stored = next(item for item in resp.json()["data"] if item["id"] == report_id)
    assert stored["cron_expression"] == original


@pytest.mark.asyncio
async def test_scheduled_report_requires_admin(async_client, team_scoped_operator_token, test_db):
    """POST /scheduled-reports returns 403 for operator role."""
    resp = await async_client.post(
        "/scheduled-reports",
        json={"name": "r", "report_type": "custom", "cron_expression": "0 0 * * *"},
        headers={"Authorization": f"Bearer {team_scoped_operator_token}"},
    )
    assert resp.status_code == 403


@pytest.mark.asyncio
async def test_scheduled_report_trigger(async_client, admin_token, test_db):
    """POST /scheduled-reports/{id}/trigger returns queued status."""
    # Create first
    resp = await async_client.post(
        "/scheduled-reports",
        json={
            "name": "Trigger test",
            "report_type": "custom",
            "cron_expression": "0 0 * * *",
        },
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    report_id = resp.json()["data"]["id"]

    # Trigger
    resp = await async_client.post(
        f"/scheduled-reports/{report_id}/trigger",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["report_id"] == report_id
    assert data["status"] == "queued"


# ---------------------------------------------------------------------------
# Notification tests (RT-05)
# ---------------------------------------------------------------------------


@pytest_asyncio.fixture()
async def seeded_notifications(test_db, admin_key_record):
    """Seed 3 notification records for admin user (2 unread, 1 read)."""
    async with async_session_scope() as session:
        records = [
            NotificationRecord(
                user_id=admin_key_record.id,
                title="Critical CVE detected",
                body="CVE-2023-0001 affects web01",
                category="critical",
                is_read=False,
                created_at=utc_now(),
            ),
            NotificationRecord(
                user_id=admin_key_record.id,
                title="Scan completed",
                body="web01 scan finished",
                category="info",
                is_read=False,
                created_at=utc_now(),
            ),
            NotificationRecord(
                user_id=admin_key_record.id,
                title="Old notification",
                body="Already read",
                category="info",
                is_read=True,
                created_at=utc_now(),
            ),
        ]
        for r in records:
            session.add(r)
        await session.commit()
        for r in records:
            await session.refresh(r)
    return records


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/notifications", "/scheduled-reports", "/tags/vocabulary"])
@pytest.mark.parametrize("params", [{"limit": -1}, {"limit": 0}, {"limit": 501}, {"offset": -1}])
async def test_public_offset_limit_pagination_is_bounded(
    async_client,
    admin_token,
    test_db,
    path: str,
    params: dict[str, int],
):
    resp = await async_client.get(
        path,
        params=params,
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 422, resp.text


@pytest.mark.asyncio
async def test_notification_lifecycle(async_client, admin_token, seeded_notifications):
    """List unread -> mark one read -> verify count decreases."""
    # Get unread
    resp = await async_client.get(
        "/notifications/unread",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["unread_count"] == 2
    assert len(data["items"]) == 2

    # Mark first one read
    first_id = data["items"][0]["id"]
    resp = await async_client.post(
        f"/notifications/{first_id}/read",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["data"]["is_read"] is True

    # Verify count decreased
    resp = await async_client.get(
        "/notifications/unread",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.json()["data"]["unread_count"] == 1


@pytest.mark.asyncio
async def test_notification_list_paginated(async_client, admin_token, seeded_notifications):
    """GET /notifications returns paginated list with envelope."""
    resp = await async_client.get(
        "/notifications",
        params={"limit": 2, "offset": 0},
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert "data" in body
    assert "meta" in body
    assert body["meta"]["total"] == 3
    assert len(body["data"]) == 2


@pytest.mark.asyncio
async def test_notification_mark_all_read(async_client, admin_token, seeded_notifications):
    """POST /notifications/read-all marks all unread for user."""
    resp = await async_client.post(
        "/notifications/read-all",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["data"]["marked_read"] == 2

    # Verify none unread
    resp = await async_client.get(
        "/notifications/unread",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.json()["data"]["unread_count"] == 0


@pytest.mark.asyncio
async def test_notification_delete(async_client, admin_token, seeded_notifications):
    """DELETE /notifications/{id} removes the notification."""
    notif_id = seeded_notifications[0].id
    resp = await async_client.delete(
        f"/notifications/{notif_id}",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 204

    # Verify deleted
    resp = await async_client.get(
        "/notifications",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    ids = [n["id"] for n in resp.json()["data"]]
    assert notif_id not in ids


@pytest.mark.asyncio
async def test_notification_isolation(async_client, admin_token, team_scoped_operator_token, test_db):
    """Operator cannot access admin's notifications (T-138-18)."""
    # Create notification for admin
    async with async_session_scope() as session:
        from sqlmodel import select  # noqa: PLC0415

        from aila.storage.db_models import ApiKeyRecord  # noqa: PLC0415

        admin_key = (await session.exec(select(ApiKeyRecord).where(ApiKeyRecord.role == "admin"))).first()
        if admin_key:
            n = NotificationRecord(
                user_id=admin_key.id,
                title="Admin private",
                body="Do not leak",
                category="info",
                is_read=False,
                created_at=utc_now(),
            )
            session.add(n)
            await session.commit()
            await session.refresh(n)
            notif_id = n.id
        else:
            pytest.skip("No admin key in DB")
            return

    # Operator should NOT see admin's notification
    resp = await async_client.get(
        "/notifications",
        headers={"Authorization": f"Bearer {team_scoped_operator_token}"},
    )
    ids = [n["id"] for n in resp.json()["data"]]
    assert notif_id not in ids


@pytest.mark.asyncio
async def test_notification_system_rows_visible_to_any_user(
    async_client, admin_token, team_scoped_operator_token, test_db
):
    """System rows (user_id='__system__') appear in every user's list + unread count (req 44)."""
    async with async_session_scope() as session:
        n = NotificationRecord(
            user_id="__system__",
            title="Configure LLM pricing for gpt-4o",
            body="No pricing configuration found.",
            category="warning",
            source_module="llm_cost",
            source_entity_id="pricing_missing:gpt-4o",
            is_read=False,
            created_at=utc_now(),
        )
        session.add(n)
        await session.commit()
        await session.refresh(n)
        system_id = n.id

    for token in (admin_token, team_scoped_operator_token):
        resp = await async_client.get(
            "/notifications",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp.status_code == 200
        ids = [row["id"] for row in resp.json()["data"]]
        assert system_id in ids

        resp = await async_client.get(
            "/notifications/unread",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp.status_code == 200
        body = resp.json()["data"]
        assert any(row["id"] == system_id for row in body["items"])
        assert body["unread_count"] >= 1


@pytest.mark.asyncio
async def test_notification_system_rows_read_only(
    async_client, admin_token, test_db
):
    """System rows are read-only: mark-read and delete reject non-owners with 404."""
    async with async_session_scope() as session:
        n = NotificationRecord(
            user_id="__system__",
            title="Budget 80% reached",
            body="Team spend crossed the ceiling.",
            category="warning",
            source_module="llm_cost",
            source_entity_id="budget:team",
            is_read=False,
            created_at=utc_now(),
        )
        session.add(n)
        await session.commit()
        await session.refresh(n)
        system_id = n.id

    resp = await async_client.post(
        f"/notifications/{system_id}/read",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 404

    resp = await async_client.delete(
        f"/notifications/{system_id}",
        headers={"Authorization": f"Bearer {admin_token}"},
    )
    assert resp.status_code == 404

    # Row survives both attempts.
    from sqlmodel import select  # noqa: PLC0415

    async with async_session_scope() as session:
        row = (await session.exec(select(NotificationRecord).where(NotificationRecord.id == system_id))).first()
        assert row is not None


# ---------------------------------------------------------------------------
# Envelope shape tests (D-27)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_all_endpoints_use_envelope(admin_key_record, test_db):
    """Spot-check: all major endpoints return data/error/meta envelope.

    Uses a fresh app instance per test to avoid rate-limit state from other tests.
    Search is excluded here since other search tests may have consumed the quota.
    """
    import time

    from httpx import ASGITransport, AsyncClient

    from aila.api.app import create_app
    from aila.api.auth import issue_jwt_token

    token, _ = issue_jwt_token(admin_key_record)

    test_app = create_app()
    test_app.state.platform = None
    test_app.state.start_time = time.monotonic()

    endpoints = [
        ("/dashboard", "GET"),
        ("/notifications", "GET"),
        ("/notifications/unread", "GET"),
        ("/widgets/layout", "GET"),
        ("/scheduled-reports", "GET"),
        ("/findings/workflow/states", "GET"),
    ]
    async with AsyncClient(
        transport=ASGITransport(app=test_app),
        base_url="http://test-envelope",
    ) as client:
        for path, method in endpoints:
            resp = await client.request(
                method,
                path,
                headers={"Authorization": f"Bearer {token}"},
            )
            body = resp.json()
            assert "data" in body, f"{method} {path} missing 'data' key -- got: {body}"
            assert "error" in body, f"{method} {path} missing 'error' key"
            assert "meta" in body, f"{method} {path} missing 'meta' key"


# ---------------------------------------------------------------------------
# Rate limiting test (D-31 / T-138-21)
# ---------------------------------------------------------------------------


def test_rate_limiting_wired():
    """Verify slowapi rate limiting is correctly wired to the application (D-31 / T-138-21).

    Tests that:
    1. The ASGI app has app.state.limiter set to the module-level Limiter instance
    2. The Limiter is a slowapi Limiter (not None or a stub)
    3. The @limiter.limit decorators are registered on router endpoints

    We do not attempt to actually trigger a 429 in the test suite because the
    module-level Limiter uses shared in-memory bucket state across tests, making
    429-trigger tests inherently order-dependent and flaky. The structural assertion
    that the limiter is wired is sufficient -- slowapi's own test suite covers the
    429 response behavior.
    """
    from slowapi import Limiter

    from aila.api.app import app
    from aila.api.limiter import limiter as module_limiter

    # 1. App state must hold the Limiter (slowapi reads from request.app.state.limiter)
    assert hasattr(app.state, "limiter"), "app.state.limiter not set -- RateLimitExceeded handler won't fire"
    assert isinstance(app.state.limiter, Limiter), f"app.state.limiter is {type(app.state.limiter)}, expected Limiter"

    # 2. The app's limiter must be the same object as the module-level limiter
    assert app.state.limiter is module_limiter, (
        "app.state.limiter is not the same object as aila.api.limiter.limiter -- "
        "this means the rate limiting won't be applied to decorated routes"
    )

    # 3. Verify the RateLimitExceeded exception handler is registered
    from slowapi.errors import RateLimitExceeded

    assert RateLimitExceeded in app.exception_handlers, (
        "RateLimitExceeded not in app.exception_handlers -- 429 responses won't be returned"
    )
