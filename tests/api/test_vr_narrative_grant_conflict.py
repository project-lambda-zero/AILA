"""VR narrative grant-conflict regression tests."""

from __future__ import annotations

import types
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from aila.api.auth import AuthContext, TeamContext
from aila.modules.vr.api_router import create_vr_router
from aila.modules.vr.contracts.investigation import InvestigationStatus
from aila.modules.vr.db_models import VRInvestigationRecord, VRTargetRecord, VRWorkspaceRecord
from aila.platform.services.icuhub import IcuHubGrantNotFoundError
from aila.platform.services.team_scope import team_context_scope
from aila.storage.database import async_session_scope

_REQUEST = types.SimpleNamespace(app=types.SimpleNamespace(state=types.SimpleNamespace()))


def _narrative_endpoint():
    for route in create_vr_router().routes:
        if (
            getattr(route, "path", None) == "/investigations/{investigation_id}/narrative"
            and "POST" in getattr(route, "methods", set())
        ):
            endpoint = getattr(route, "endpoint")
            return getattr(endpoint, "__wrapped__", endpoint)
    raise AssertionError("VR narrative route is not registered")


@pytest.mark.usefixtures("test_db")
async def test_narrative_maps_missing_icuhub_grant_to_conflict(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    auth = AuthContext(
        user_id="narrative-operator",
        role="operator",
        auth_type="user",
        team_id="team-narrative",
    )
    async with async_session_scope() as session:
        workspace = VRWorkspaceRecord(
            name="narrative-test",
            slug="narrative-test",
        )
        setattr(workspace, "team_id", auth.team_id)
        session.add(workspace)
        await session.flush()
        target = VRTargetRecord(
            workspace_id=workspace.id,
            display_name="narrative-target",
            kind="native_binary",
        )
        setattr(target, "team_id", auth.team_id)
        session.add(target)
        await session.flush()
        investigation = VRInvestigationRecord(
            target_id=target.id,
            title="narrative-investigation",
            status=InvestigationStatus.COMPLETED.value,
        )
        setattr(investigation, "team_id", auth.team_id)
        session.add(investigation)
        await session.commit()
        investigation_id = investigation.id

    monkeypatch.setattr(
        "aila.platform.tasks.queue.resolve_root_icuhub_grant",
        AsyncMock(side_effect=IcuHubGrantNotFoundError("grant is no longer active")),
    )

    queue = types.SimpleNamespace(submit=AsyncMock())
    monkeypatch.setattr("aila.modules.vr.api_router.default_task_queue", lambda: queue)

    with team_context_scope(TeamContext.from_auth(auth)):
        with pytest.raises(HTTPException) as caught:
            await _narrative_endpoint()(
                request=_REQUEST,
                investigation_id=investigation_id,
                body=None,
                auth=auth,
            )
    assert caught.value.status_code == 409
    queue.submit.assert_not_awaited()
