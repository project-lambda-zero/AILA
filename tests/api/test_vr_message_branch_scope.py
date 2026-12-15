"""VR operator messages accept only branches owned by the addressed investigation."""
from __future__ import annotations

import pytest
from httpx import AsyncClient
from sqlmodel import select

from aila.modules.vr.db_models import (
    VRInvestigationBranchRecord,
    VRInvestigationMessageRecord,
    VRInvestigationRecord,
    VRTargetRecord,
    VRWorkspaceRecord,
)
from aila.platform.uow import UnitOfWork

pytestmark = pytest.mark.asyncio


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _seed_investigations() -> dict[str, dict[str, str]]:
    seeded: dict[str, dict[str, str]] = {}
    async with UnitOfWork() as uow:
        for name in ("a", "b"):
            workspace = VRWorkspaceRecord(
                team_id="admin",  # type: ignore[call-arg]
                name=f"messages-{name}",
                slug=f"messages-{name}",
            )
            uow.session.add(workspace)
            await uow.session.flush()
            target = VRTargetRecord(
                team_id="admin",  # type: ignore[call-arg]
                workspace_id=workspace.id,
                display_name=f"target-{name}",
                kind="native_binary",
            )
            uow.session.add(target)
            await uow.session.flush()
            investigation = VRInvestigationRecord(
                team_id="admin",  # type: ignore[call-arg]
                target_id=target.id,
                title=f"investigation-{name}",
            )
            uow.session.add(investigation)
            await uow.session.flush()
            branch = VRInvestigationBranchRecord(
                investigation_id=investigation.id,
                status="active",
            )
            uow.session.add(branch)
            await uow.session.flush()
            seeded[name] = {
                "investigation_id": investigation.id,
                "branch_id": branch.id,
            }
        await uow.session.commit()
    return seeded


async def _message_count() -> int:
    async with UnitOfWork() as uow:
        return len((await uow.session.exec(  # type: ignore[attr-defined]
            select(VRInvestigationMessageRecord),
        )).all())


async def test_message_posts_to_owned_branch(
    async_client: AsyncClient,
    admin_token: str,
) -> None:
    seeded = await _seed_investigations()
    addressed = seeded["a"]

    response = await async_client.post(
        f"/vr/investigations/{addressed['investigation_id']}/messages",
        headers=_auth(admin_token),
        json={
            "text": "Inspect this branch",
            "explicit_intent": "steering",
            "branch_id": addressed["branch_id"],
        },
    )

    assert response.status_code == 201, response.text
    assert response.json()["data"]["branch_id"] == addressed["branch_id"]
    assert response.json()["data"]["investigation_id"] == addressed["investigation_id"]
    assert await _message_count() == 1


async def test_message_rejects_unknown_branch_without_persisting(
    async_client: AsyncClient,
    admin_token: str,
) -> None:
    seeded = await _seed_investigations()
    investigation_id = seeded["a"]["investigation_id"]

    response = await async_client.post(
        f"/vr/investigations/{investigation_id}/messages",
        headers=_auth(admin_token),
        json={
            "text": "Inspect an unknown branch",
            "explicit_intent": "steering",
            "branch_id": "unknown-branch",
        },
    )

    assert response.status_code == 404, response.text
    assert response.json()["detail"] == (
        f"Branch unknown-branch not found in investigation {investigation_id}."
    )
    assert await _message_count() == 0


async def test_message_rejects_cross_investigation_branch_without_persisting(
    async_client: AsyncClient,
    admin_token: str,
) -> None:
    seeded = await _seed_investigations()
    addressed = seeded["a"]
    other = seeded["b"]

    response = await async_client.post(
        f"/vr/investigations/{addressed['investigation_id']}/messages",
        headers=_auth(admin_token),
        json={
            "text": "Inspect another investigation's branch",
            "explicit_intent": "steering",
            "branch_id": other["branch_id"],
        },
    )

    assert response.status_code == 404, response.text
    assert response.json()["detail"] == (
        f"Branch {other['branch_id']} not found in investigation "
        f"{addressed['investigation_id']}."
    )
    assert await _message_count() == 0
