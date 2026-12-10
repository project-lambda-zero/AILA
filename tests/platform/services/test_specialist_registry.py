"""User-extensible specialist-agent registry CRUD + lookup."""
from __future__ import annotations

import pytest

from aila.api.auth import TeamContext
from aila.platform.services.specialist_registry import (
    CrossTeamSpecialistError,
    SpecialistAgentCreate,
    SpecialistAgentRegistry,
)
from aila.platform.services.team_scope import current_team_context, team_context_scope


async def test_seed_defaults_is_idempotent(test_db) -> None:
    del test_db
    reg = SpecialistAgentRegistry()
    first = await reg.seed_defaults("vr")
    assert first == 10  # 3 core (halvar, maddie, renzo) + 7 specialists (snake, jak, kratos, lara, gordon, garrett, ratchet)
    again = await reg.seed_defaults("vr")
    assert again == 0  # nothing re-inserted
    names = {s.name for s in await reg.list_by_module("vr")}
    assert names == {"halvar", "maddie", "renzo", "snake", "jak", "kratos", "lara", "gordon", "garrett", "ratchet"}


async def test_resolve_capability_specialist_vs_core(test_db) -> None:
    del test_db
    reg = SpecialistAgentRegistry()
    await reg.seed_defaults("vr")
    # A registered specialist resolves to its capability.
    assert await reg.resolve_capability("vr", "snake") == "binary-audit"
    # A core role (agent_type='core') resolves to None -> walks all phases.
    assert await reg.resolve_capability("vr", "halvar") is None


async def test_user_defined_specialist_crud(test_db) -> None:
    del test_db
    reg = SpecialistAgentRegistry()
    created = await reg.upsert(SpecialistAgentCreate(
        module_id="vr", name="kernel", capability="kernel-audit",
        strategy_family="vr.kernel", description="Linux kernel specialist",
    ))
    assert created.name == "kernel"
    assert created.capability == "kernel-audit"
    assert created.strategy_family == "vr.kernel"

    found = await reg.find_by_capability("vr", "kernel-audit")
    assert found is not None
    assert found.name == "kernel"

    # Update in place (upsert on the same module+name).
    updated = await reg.upsert(SpecialistAgentCreate(
        module_id="vr", name="kernel", capability="kernel-audit",
        description="updated", enabled=False,
    ))
    assert updated.enabled is False
    # Disabled specialist no longer resolves.
    assert await reg.resolve_capability("vr", "kernel") is None
    assert await reg.find_by_capability("vr", "kernel-audit") is None

    assert await reg.delete("vr", "kernel") is True
    assert await reg.delete("vr", "kernel") is False


async def test_module_scoping_isolates_specialists(test_db) -> None:
    del test_db
    reg = SpecialistAgentRegistry()
    await reg.seed_defaults("vr")
    await reg.seed_defaults("malware")
    vr_names = {s.name for s in await reg.list_by_module("vr")}
    mw_names = {s.name for s in await reg.list_by_module("malware")}
    assert "vincent" in mw_names
    assert "vincent" not in vr_names  # malware-only specialist
    # Each specialist name resolves to its capability within its own module.
    assert await reg.resolve_capability("vr", "snake") == "binary-audit"
    assert await reg.resolve_capability("malware", "alucard") == "re"


async def test_team_scope_reads_globals_and_routes_own_capability(test_db) -> None:
    """The production ambient scope must not hide NULL-team built-ins."""
    del test_db
    reg = SpecialistAgentRegistry()
    await reg.upsert(
        SpecialistAgentCreate(
            module_id="vr", name="b-private", capability="team-b-only",
        ),
        team_id="team-b",
        is_admin=True,
    )
    ctx_a = TeamContext(team_id="team-a", is_admin=False)

    with team_context_scope(ctx_a):
        assert await reg.seed_defaults("vr") == 10
        assert await reg.seed_defaults("vr") == 0
        own = await reg.upsert(SpecialistAgentCreate(
            module_id="vr", name="a-binary", capability="binary-audit",
        ))
        assert own.team_id == "team-a"

        module_rows = await reg.list_by_module("vr")
        module_names = {row.name for row in module_rows}
        assert {
            "halvar", "maddie", "renzo", "snake", "jak", "kratos",
            "lara", "gordon", "garrett", "ratchet", "a-binary",
        } == module_names
        assert "b-private" not in module_names

        # Exercise both the direct all-modules method and list_by_module's
        # delegation to it with the caller identity taken from ambient scope.
        assert {row.name for row in await reg.list_all()} == module_names
        assert {row.name for row in await reg.list_by_module("all")} == module_names

        global_snake = await reg.get_by_name("vr", "snake")
        assert global_snake is not None
        assert global_snake.team_id is None
        assert await reg.get_by_name("vr", "b-private") is None

        # An own-team specialist wins over the global specialist with the
        # same capability; a capability private to team-b stays invisible.
        routed = await reg.find_by_capability("vr", "binary-audit")
        assert routed is not None
        assert routed.name == "a-binary"
        assert await reg.find_by_capability("vr", "team-b-only") is None
        assert await reg.resolve_capability("vr", "snake") == "binary-audit"
        assert await reg.resolve_capability("vr", "b-private") is None
        assert current_team_context() is ctx_a

    with team_context_scope(TeamContext(team_id="team-b", is_admin=False)):
        assert await reg.seed_defaults("vr") == 0
        # Team-b has no binary-audit override, so routing falls back to the
        # global built-in rather than team-a's private row.
        routed = await reg.find_by_capability("vr", "binary-audit")
        assert routed is not None
        assert routed.name == "snake"
        assert await reg.get_by_name("vr", "a-binary") is None


async def test_team_scope_upsert_delete_authorization(test_db) -> None:
    """Unscoped-by-listener lookups still enforce explicit write ownership."""
    del test_db
    reg = SpecialistAgentRegistry()
    global_spec = SpecialistAgentCreate(
        module_id="vr", name="global-write", capability="binary-audit",
    )
    other_spec = SpecialistAgentCreate(
        module_id="vr", name="b-write", capability="exploit-dev",
    )
    await reg.upsert(global_spec, team_id=None, is_admin=True)
    await reg.upsert(other_spec, team_id="team-b", is_admin=True)

    with team_context_scope(TeamContext(team_id="team-a", is_admin=False)):
        own_spec = SpecialistAgentCreate(
            module_id="vr", name="a-write", capability="kernel-audit",
        )
        created = await reg.upsert(own_spec)
        updated = await reg.upsert(own_spec.model_copy(
            update={"description": "updated by owner"},
        ))
        assert updated.id == created.id
        assert updated.team_id == "team-a"
        assert updated.description == "updated by owner"

        with pytest.raises(CrossTeamSpecialistError):
            await reg.upsert(global_spec)
        with pytest.raises(CrossTeamSpecialistError):
            await reg.upsert(other_spec)

        assert await reg.delete("vr", "global-write") is False
        assert await reg.delete("vr", "b-write") is False
        assert await reg.delete("vr", "a-write") is True
        assert await reg.delete("vr", "a-write") is False

    assert await reg.get_by_name("vr", "global-write") is not None
    assert await reg.get_by_name("vr", "b-write") is not None
