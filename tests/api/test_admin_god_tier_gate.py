"""Global control-plane gates use platform identity, not effective team scope."""
from __future__ import annotations

import pytest
from fastapi import HTTPException

from aila.api.auth import AuthContext
from aila.api.routers import (
    admin_dead_letter,
    admin_eval,
    admin_journal_replay,
    admin_lifecycle,
    admin_prompts,
    admin_reconcile,
    admin_teams,
    admin_workflows,
    audit,
    config,
    knowledge,
    mcp_instances,
    oidc,
    platform_corpus,
    platform_patching,
    platform_sandbox,
    retrieval_eval,
    tasks,
)

_GATED = [
    (admin_teams, "_require_admin"),
    (admin_dead_letter, "_require_admin"),
    (admin_workflows, "_require_admin"),
    (admin_eval, "_require_admin"),
    (admin_journal_replay, "_require_admin"),
    (admin_lifecycle, "_require_admin"),
    (admin_prompts, "_require_admin"),
    (admin_reconcile, "_require_admin"),
    (audit, "_require_platform_admin"),
    (config, "_require_platform_admin"),
    (knowledge, "_require_admin"),
    (mcp_instances, "_require_admin"),
    (oidc, "_require_platform_admin"),
    (platform_corpus, "_require_admin"),
    (platform_patching, "_require_admin"),
    (platform_sandbox, "_require_admin"),
    (retrieval_eval, "_require_admin"),
    (tasks, "_require_platform_admin"),
]
_SCOPE_COPY_GATED = {
    admin_teams,
    admin_dead_letter,
    admin_workflows,
    admin_eval,
    admin_lifecycle,
    admin_prompts,
    config,
    mcp_instances,
    tasks,
}


def _auth(
    team_id: str | None,
    role: str = "admin",
    *,
    home_team_id: str | None = None,
    is_platform_admin: bool = False,
) -> AuthContext:
    return AuthContext(
        user_id="u1",
        role=role,
        auth_type="user",
        team_id=team_id,
        home_team_id=home_team_id,
        is_platform_admin=is_platform_admin,
    )


async def _call_gate(mod, helper: str, ctx: AuthContext) -> AuthContext:
    return await getattr(mod, helper)(ctx=ctx)


@pytest.mark.parametrize(("mod", "helper"), _GATED)
async def test_unscoped_platform_admin_allowed(mod, helper: str) -> None:
    ctx = _auth(team_id=None, is_platform_admin=True)
    assert await _call_gate(mod, helper, ctx) is ctx


@pytest.mark.parametrize(("mod", "helper"), _GATED)
async def test_selected_platform_admin_retains_global_access(mod, helper: str) -> None:
    ctx = _auth(team_id="team-a", is_platform_admin=True)
    assert await _call_gate(mod, helper, ctx) is ctx


@pytest.mark.parametrize(("mod", "helper"), _GATED)
async def test_permanent_team_admin_refused(mod, helper: str) -> None:
    ctx = _auth(team_id="team-a", home_team_id="team-a")
    with pytest.raises(HTTPException) as excinfo:
        await _call_gate(mod, helper, ctx)
    assert excinfo.value.status_code == 403
    if mod in _SCOPE_COPY_GATED:
        assert "platform administrator without a team scope" in excinfo.value.detail


@pytest.mark.parametrize(("mod", "helper"), _GATED)
async def test_non_admin_refused(mod, helper: str) -> None:
    ctx = _auth(team_id="team-a", home_team_id="team-a", role="operator")
    with pytest.raises(HTTPException) as excinfo:
        await _call_gate(mod, helper, ctx)
    assert excinfo.value.status_code == 403
