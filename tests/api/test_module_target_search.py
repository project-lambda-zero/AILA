"""UI06-006: SQL-side target discovery by trimmed name or exact id."""
from __future__ import annotations

from typing import Any
from uuid import uuid4

import pytest

from aila.api.auth import AuthContext
from aila.modules.malware.api_router import create_malware_router
from aila.modules.malware.contracts import TargetKind as MalwareTargetKind
from aila.modules.malware.db_models.target import MalwareTargetRecord
from aila.modules.malware.db_models.workspace import MalwareWorkspaceRecord
from aila.modules.vr.api_router import create_vr_router
from aila.modules.vr.db_models import VRTargetRecord, VRWorkspaceRecord
from aila.platform.contracts.enums import TargetStatus
from aila.storage.database import async_session_scope

pytestmark = pytest.mark.usefixtures("test_db")


class _Request:
    """The target list handlers immediately discard their request."""


def _endpoint(router: Any):
    return next(
        route.endpoint
        for route in router.routes
        if route.path == "/targets" and "GET" in route.methods
    )


@pytest.mark.parametrize("module", ("vr", "malware"))
async def test_target_q_trims_searches_names_and_ids_and_composes(module: str) -> None:
    suffix = uuid4().hex[:10]
    team_id = f"team-{suffix}"
    workspace_id = f"workspace-{suffix}"
    other_workspace_id = f"other-workspace-{suffix}"
    exact_id = f"exact-target-{suffix}"
    workspace_model: Any
    target_model: Any
    if module == "vr":
        list_targets = _endpoint(create_vr_router())
        workspace_model = VRWorkspaceRecord
        target_model = VRTargetRecord
        kind: Any = "android_apk"
    else:
        list_targets = _endpoint(create_malware_router())
        workspace_model = MalwareWorkspaceRecord
        target_model = MalwareTargetRecord
        kind = MalwareTargetKind.ANDROID_APK

    async with async_session_scope() as session:
        session.add_all([
            workspace_model(id=workspace_id, team_id=team_id, name="Primary", slug=workspace_id),
            workspace_model(
                id=other_workspace_id,
                team_id=team_id,
                name="Other",
                slug=other_workspace_id,
            ),
        ])
        await session.flush()
        targets = [
            target_model(
                id=exact_id,
                team_id=team_id,
                workspace_id=workspace_id,
                display_name="Unrelated label",
                kind="android_apk",
                status="active",
            ),
            target_model(
                team_id=team_id,
                workspace_id=workspace_id,
                display_name="Alpha One",
                kind="android_apk",
                status="active",
            ),
            target_model(
                team_id=team_id,
                workspace_id=workspace_id,
                display_name="alpha Two",
                kind="android_apk",
                status="active",
            ),
            target_model(
                team_id=team_id,
                workspace_id=workspace_id,
                display_name="Alpha Archived",
                kind="android_apk",
                status="archived",
            ),
            target_model(
                team_id=team_id,
                workspace_id=other_workspace_id,
                display_name="Alpha Other Workspace",
                kind="android_apk",
                status="active",
            ),
        ]
        session.add_all(targets)
        await session.commit()

    auth = AuthContext(
        user_id="reader",
        role="reader",
        auth_type="user",
        team_id=team_id,
    )

    async def search(q: str | None, **overrides: Any):
        kwargs: dict[str, Any] = {
            "request": _Request(),
            "auth": auth,
            "workspace_id": workspace_id,
            "kind": kind,
            "offset": 0,
            "limit": 200,
            "q": q,
        }
        if module == "vr":
            kwargs["target_status"] = TargetStatus.ACTIVE.value
        else:
            kwargs["status_filter"] = TargetStatus.ACTIVE
        kwargs.update(overrides)
        return await list_targets(**kwargs)

    # Case-insensitive display-name contains, trimming, workspace/kind/status
    # composition, and a total computed before offset/limit.
    page = await search("  AlPhA  ", offset=1, limit=1)
    assert page.meta["total"] == 2
    assert page.meta["offset"] == 1
    assert page.meta["limit"] == 1
    assert len(page.data) == 1
    assert page.data[0].display_name in {"Alpha One", "alpha Two"}

    exact = await search(f"  {exact_id}  ")
    assert exact.meta["total"] == 1
    assert [row.id for row in exact.data] == [exact_id]

    # An all-whitespace optional query is the same as omitting q, without
    # discarding the other composable filters.
    blank = await search("   ")
    unfiltered = await search(None)
    assert blank.meta["total"] == 3
    assert {row.id for row in blank.data} == {row.id for row in unfiltered.data}
