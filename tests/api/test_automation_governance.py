"""Team history, tombstone export, and export authorization tests."""
from __future__ import annotations

import uuid
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException, Request

from aila.api.auth import AuthContext
from aila.api.routers.automation import export_automation, list_schedule_runs
from aila.platform.automation.models import AutomationRunRecord, AutomationScheduleRecord
from aila.platform.automation.registry import AutomationAction, AutomationRegistry
from aila.storage.database import async_session_scope


def _request(registry: AutomationRegistry | None = None) -> Request:
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/automation/export",
            "headers": [],
            "query_string": b"",
            "client": ("127.0.0.1", 0),
            "app": SimpleNamespace(
                state=SimpleNamespace(automation_registry=registry)
            ),
        }
    )


def _auth(team_id: str, role: str = "admin") -> AuthContext:
    return AuthContext(
        user_id=f"admin-{team_id}",
        role=role,
        auth_type="user",
        team_id=team_id,
        home_team_id=team_id,
    )


async def _fixture() -> tuple[str, str]:
    schedule_id = str(uuid.uuid4())
    run_id = str(uuid.uuid4())
    occurrence = datetime.now(UTC)
    async with async_session_scope() as session:
        schedule = AutomationScheduleRecord(
            id=schedule_id,
            action_id="pentest.assess_target",
            target_name="target-1",
            cron_expression="0 * * * *",
            action_kwargs_json='{"campaign":{"virtual_key":"never-export"}}',
            enabled=False,
            created_by="owner-a",
            owner_user_id="owner-a",
            execution_user_id="owner-a",
            modified_by="admin-a",
            revision=3,
            deleted_by="admin-a",
            deleted_at=occurrence,
            deleted_reason="retired",
        )
        schedule.team_id = "team-a"  # type: ignore[attr-defined]
        session.add(schedule)
        session.add(
            AutomationRunRecord(
                id=run_id,
                schedule_id=schedule_id,
                team_id="team-a",
                schedule_revision=2,
                occurrence_at=occurrence,
                started_at=occurrence,
                finished_at=occurrence,
                outcome="submitted",
                task_id=str(uuid.uuid4()),
                linked_assessment_id="assessment-1",
            )
        )
        await session.commit()
    return schedule_id, run_id


@pytest.mark.usefixtures("test_db")
async def test_schedule_history_is_team_scoped_and_preserves_occurrence_links() -> None:
    schedule_id, run_id = await _fixture()
    response = await list_schedule_runs(
        _request(), schedule_id, limit=100, offset=0, auth=_auth("team-a")
    )
    assert [row.id for row in response.data] == [run_id]
    assert response.data[0].linked_assessment_id == "assessment-1"
    with pytest.raises(HTTPException) as caught:
        await list_schedule_runs(
            _request(), schedule_id, limit=100, offset=0, auth=_auth("team-b")
        )
    assert caught.value.status_code == 404


async def _export_assessments(
    *, session: Any, team_id: str, assessment_ids: list[str]
) -> list[dict[str, Any]]:
    del session
    assert team_id == "team-a"
    return [
        {
            "assessment_id": assessment_id,
            "purged": False,
            "origin": "scheduled",
            "source_fingerprint": "source-fp",
            "target_profile_fingerprint": "profile-fp",
            "campaign_fingerprint": "campaign-fp",
        }
        for assessment_id in assessment_ids
    ]


async def _export_governance(
    *, session: Any, team_id: str
) -> dict[str, list[dict[str, Any]]]:
    del session
    assert team_id == "team-a"
    created = datetime(2026, 1, 1, tzinfo=UTC)
    return {
        "source_mutations": [
            {
                "mutation_id": "mutation-2",
                "integration_id": "integration-1",
                "action": "connection_rotated",
                "actor_user_id": "admin-a",
                "occurred_at": created,
                "source_key": "lab",
                "credential_generation": 2,
                "enabled": True,
                "fingerprint": "connection-fp-2",
            }
        ],
        "authorizations": [
            {
                "authorization_id": "authorization-v1",
                "target_id": "target-1",
                "stage": "full",
                "status": "superseded",
                "version": 1,
                "approver_user_id": "approver-a",
                "created_at": created,
                "source_fingerprint": "source-fp",
                "profile_fingerprint": "profile-fp",
                "allow_recurring": False,
                "limits": {"attempts": 1},
            },
            {
                "authorization_id": "authorization-v2",
                "target_id": "target-1",
                "stage": "full",
                "status": "revoked",
                "version": 2,
                "approver_user_id": "approver-a",
                "created_at": created,
                "revoked_at": created,
                "revoked_by": "admin-a",
                "revocation_reason": "retired",
                "source_fingerprint": "source-fp",
                "campaign_fingerprint": "campaign-fp",
                "allow_recurring": True,
                "limits": {"attempts": 2},
            },
        ],
    }


def _export_registry(governance_exporter: Any = _export_governance) -> AutomationRegistry:
    registry = AutomationRegistry()
    registry.register(
        AutomationAction(
            action_id="pentest.assess_target",
            handler_fn=lambda **_kwargs: None,
            description="test",
            module_id="pentest",
            target_kind="pentest_target",
            validate_schedule=_validate,
            export_assessments=_export_assessments,
            export_governance=governance_exporter,
        )
    )
    return registry


async def _validate(**_kwargs: Any) -> None:
    return None


@pytest.mark.usefixtures("test_db")
async def test_team_admin_export_includes_tombstones_but_not_payload_secrets() -> None:
    schedule_id, _ = await _fixture()
    response = await export_automation(
        _request(_export_registry()), team_id=None, auth=_auth("team-a")
    )
    assert response.data.schema_version == "aila.automation.export.v1"
    assert response.data.team_id == "team-a"
    assert response.data.schedules[0].id == schedule_id
    assert response.data.schedules[0].deleted_at is not None
    serialized = response.data.model_dump_json()
    assert "never-export" not in serialized
    assert "virtual_key" not in serialized
    assert "assessment-1" in serialized
    assert response.data.assessments[0].purged is False
    assert response.data.assessments[0].source_fingerprint == "source-fp"
    governance = response.data.module_governance["pentest.assess_target"]
    assert len(governance.source_mutations) == 1
    assert governance.source_mutations[0].credential_generation == 2
    assert [entry.version for entry in governance.authorizations] == [1, 2]
    assert governance.authorizations[1].status == "revoked"
    assert governance.authorizations[1].revocation_reason == "retired"
    assert governance.authorizations[1].limits == {"attempts": 2}

    with pytest.raises(HTTPException) as caught:
        await export_automation(
            _request(), team_id="team-a", auth=_auth("team-b")
        )
    assert caught.value.status_code == 403
    with pytest.raises(HTTPException) as caught:
        await export_automation(
            _request(), team_id=None, auth=_auth("team-a", role="operator")
        )
    assert caught.value.status_code == 403


@pytest.mark.usefixtures("test_db")
async def test_governance_export_rejects_unallowlisted_secret_fields() -> None:
    await _fixture()

    async def unsafe_export(
        *, session: Any, team_id: str
    ) -> dict[str, list[dict[str, Any]]]:
        payload = await _export_governance(session=session, team_id=team_id)
        payload["source_mutations"][0]["raw_card"] = "must-not-export"
        return payload

    with pytest.raises(HTTPException) as caught:
        await export_automation(
            _request(_export_registry(unsafe_export)),
            team_id=None,
            auth=_auth("team-a"),
        )
    assert caught.value.status_code == 503
    assert "must-not-export" not in str(caught.value.detail)
