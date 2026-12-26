"""Team-scoped VR investigation cancellation route regression tests."""

from __future__ import annotations

import types
from uuid import uuid4

import pytest
from fastapi import HTTPException

from aila.api.auth import AuthContext, TeamContext
from aila.modules.vr.api_router import create_vr_router
from aila.modules.vr.contracts.investigation import InvestigationStatus
from aila.modules.vr.db_models import (
    VRInvestigationBranchRecord,
    VRInvestigationRecord,
    VRTargetRecord,
    VRWorkspaceRecord,
)
from aila.platform.services.team_scope import team_context_scope
from aila.storage.database import async_session_scope

_REQ = types.SimpleNamespace(app=types.SimpleNamespace(state=types.SimpleNamespace(platform=None)))


def _endpoint():
    for route in create_vr_router().routes:
        if (
            getattr(route, "path", None) == "/investigations/{investigation_id}/cancel"
            and "POST" in getattr(route, "methods", set())
        ):
            return getattr(route, "endpoint")
    raise AssertionError("VR cancel route is not registered")


def _auth(team_id: str) -> AuthContext:
    return AuthContext(
        user_id=f"u-{uuid4().hex[:8]}",
        role="operator",
        auth_type="user",
        team_id=team_id,
    )


async def _call(endpoint, auth: AuthContext, investigation_id: str):
    with team_context_scope(TeamContext.from_auth(auth)):
        return await endpoint(
            request=_REQ,
            auth=auth,
            investigation_id=investigation_id,
        )


async def _seed(team: str) -> types.SimpleNamespace:
    suffix = uuid4().hex[:8]
    async with async_session_scope() as session:
        workspace = VRWorkspaceRecord(
            team_id=team,
            name="cancel-test",
            slug=f"cancel-{suffix}",
        )
        session.add(workspace)
        await session.flush()
        target = VRTargetRecord(
            team_id=team,
            workspace_id=workspace.id,
            display_name="cancel-target",
            kind="native_binary",
        )
        session.add(target)
        await session.flush()
        investigation = VRInvestigationRecord(
            team_id=team,
            target_id=target.id,
            title="cancel-investigation",
            status=InvestigationStatus.RUNNING.value,
        )
        session.add(investigation)
        await session.flush()
        branch = VRInvestigationBranchRecord(
            investigation_id=investigation.id,
            status="active",
        )
        session.add(branch)
        await session.commit()
        return types.SimpleNamespace(
            investigation_id=investigation.id,
            branch_id=branch.id,
        )


@pytest.fixture(autouse=True)
def _no_external_arq(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _no_purge(*_args, **_kwargs) -> int:
        return 0

    monkeypatch.setattr(
        "aila.platform.services.investigation_lifecycle.purge_arq_jobs_for_investigation",
        _no_purge,
    )


@pytest.mark.usefixtures("test_db")
async def test_cancel_is_team_scoped_and_idempotent() -> None:
    owner_team = f"team-{uuid4().hex[:8]}"
    other_team = f"team-{uuid4().hex[:8]}"
    seed = await _seed(owner_team)
    endpoint = _endpoint()

    with pytest.raises(HTTPException) as caught:
        await _call(endpoint, _auth(other_team), seed.investigation_id)
    assert caught.value.status_code == 404
    async with async_session_scope() as session:
        running = await session.get(VRInvestigationRecord, seed.investigation_id)
        assert running is not None
        assert running.status == InvestigationStatus.RUNNING.value

    result = await _call(endpoint, _auth(owner_team), seed.investigation_id)
    assert result.data.status == InvestigationStatus.CANCELLED
    assert result.meta["action"] == "cancelled"
    async with async_session_scope() as session:
        branch = await session.get(VRInvestigationBranchRecord, seed.branch_id)
        assert branch is not None
        assert branch.status == "abandoned"

    repeated = await _call(endpoint, _auth(owner_team), seed.investigation_id)
    assert repeated.data.status == InvestigationStatus.CANCELLED
    assert repeated.meta["action"] == "already_cancelled"
