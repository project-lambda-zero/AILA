"""D301 variant fan-out: persisted ancestry and aggregate budget ceilings."""
from __future__ import annotations

import json
from dataclasses import dataclass
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from sqlmodel import select

from aila.modules.vr.agents import outcome_dispatcher as dispatcher_module
from aila.modules.vr.agents.outcome_dispatcher import OutcomeDispatcher
from aila.modules.vr.config_schema import VRConfigSchema
from aila.modules.vr.contracts import InvestigationKind, OutcomeKind
from aila.modules.vr.db_models import (
    VRInvestigationRecord,
    VRTargetRecord,
    VRWorkspaceRecord,
)
from aila.platform.uow import UnitOfWork


@dataclass
class _Caps:
    children: int = 4
    descendants: int = 16
    budget: float = 200.0

    async def get_int(self, key: str) -> int:
        if key == "variant_max_children_per_parent":
            return self.children
        if key == "variant_max_descendants":
            return self.descendants
        raise KeyError(key)

    async def get_float(self, key: str) -> float:
        if key == "variant_tree_budget_cap_usd":
            return self.budget
        raise KeyError(key)


class _Queue:
    def __init__(self) -> None:
        self.calls: list[dict] = []

    async def submit(self, **kwargs: object) -> None:
        self.calls.append(kwargs)


async def _seed_target() -> str:
    slug = uuid4().hex[:10]
    workspace_id = f"ws-variant-{slug}"
    target_id = f"tgt-variant-{slug}"
    async with UnitOfWork() as uow:
        uow.session.add(VRWorkspaceRecord(
            id=workspace_id, slug=workspace_id, name="variant caps",
        ))
        await uow.session.flush()
        uow.session.add(VRTargetRecord(
            id=target_id,
            workspace_id=workspace_id,
            display_name="variant target",
            kind="native_binary",
            primary_language="c",
        ))
        await uow.session.flush()
        await uow.session.commit()
    return target_id


async def _insert_investigation(
    target_id: str,
    *,
    investigation_id: str | None = None,
    parent_id: str | None = None,
    budget: float = 100.0,
) -> VRInvestigationRecord:
    resolved_id = investigation_id or f"inv-variant-{uuid4().hex[:10]}"
    row = VRInvestigationRecord(
        id=resolved_id,
        target_id=target_id,
        parent_investigation_id=parent_id,
        title="variant investigation",
        kind=InvestigationKind.VARIANT_HUNT.value,
        strategy_family="vulnerability_research.variant_hunt",
        cost_budget_usd=budget,
    )
    async with UnitOfWork() as uow:
        uow.session.add(row)
        await uow.session.commit()
    return VRInvestigationRecord(
        id=resolved_id,
        target_id=target_id,
        parent_investigation_id=parent_id,
        title="variant investigation",
        kind=InvestigationKind.VARIANT_HUNT.value,
        cost_budget_usd=budget,
    )


async def _read_investigation(investigation_id: str) -> VRInvestigationRecord:
    async with UnitOfWork() as uow:
        return (await uow.session.exec(
            select(VRInvestigationRecord).where(
                VRInvestigationRecord.id == investigation_id,
            ),
        )).one()


async def _descendants(root_id: str) -> list[VRInvestigationRecord]:
    async with UnitOfWork() as uow:
        return list((await uow.session.exec(
            select(VRInvestigationRecord).where(
                VRInvestigationRecord.parent_investigation_id == root_id,
            ),
        )).all())


def _dispatcher(monkeypatch: pytest.MonkeyPatch, caps: _Caps) -> tuple[OutcomeDispatcher, _Queue]:
    monkeypatch.setattr(dispatcher_module, "_cfg", caps)
    queue = _Queue()
    return OutcomeDispatcher(object(), task_queue_factory=lambda: queue), queue


def _patch_claim(
    monkeypatch: pytest.MonkeyPatch,
    dispatcher: OutcomeDispatcher,
    *,
    kind: OutcomeKind,
    investigation_id: str,
    payload: dict,
) -> None:
    claim = SimpleNamespace(
        found=True,
        won=True,
        skip_reason=None,
        outcome_kind=kind.value,
        payload_json=json.dumps(payload),
        investigation_id=investigation_id,
    )
    monkeypatch.setattr(
        "aila.platform.agents.outcome_dispatcher.claim_outcome_for_dispatch",
        AsyncMock(return_value=claim),
    )
    dispatcher._load_outcome_row = AsyncMock(return_value=None)  # type: ignore[method-assign]
    dispatcher._persist_dispatch_status = AsyncMock()  # type: ignore[method-assign]


def test_vr_schema_has_one_cumulative_turn_cap_and_shared_staging() -> None:
    fields = VRConfigSchema.model_fields
    assert "investigation_turn_cap" in fields
    assert "overall_turn_cap" not in fields
    assert "investigation_total_turn_cap" not in fields
    schema = VRConfigSchema()
    assert schema.source_staging_dir == "/data/vr-sources"
    assert schema.source_archive_max_uncompressed_bytes == 2 * 1024 * 1024 * 1024
    assert schema.source_archive_max_members == 200_000


@pytest.mark.asyncio
async def test_per_parent_cap_and_budget_debit(test_db, monkeypatch: pytest.MonkeyPatch) -> None:
    target_id = await _seed_target()
    root = await _insert_investigation(target_id)
    dispatcher, queue = _dispatcher(monkeypatch, _Caps(children=1))
    child_id = await dispatcher._spawn_variant_child(
        parent=root,
        parent_target_id=target_id,
        payload={"cost_budget_usd": 10.0},
    )
    assert (await _read_investigation(root.id)).cost_budget_usd == 90.0
    assert (await _read_investigation(child_id)).cost_budget_usd == 10.0
    assert len(queue.calls) == 1
    with pytest.raises(ValueError, match="variant_parent_cap_exceeded"):
        await dispatcher._spawn_variant_child(
            parent=root,
            parent_target_id=target_id,
            payload={"cost_budget_usd": 10.0},
        )
    assert (await _read_investigation(root.id)).cost_budget_usd == 90.0
    assert len(await _descendants(root.id)) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("dispatch_kwargs", "expected_user", "expected_grant"),
    [
        (
            {"user_id": "operator-1", "icuhub_grant_id": "grant-exact"},
            "operator-1",
            "grant-exact",
        ),
        ({}, "system", None),
    ],
    ids=["operator", "automatic_system"],
)
async def test_variant_dispatch_threads_exact_descendant_identity(
    test_db,
    monkeypatch: pytest.MonkeyPatch,
    dispatch_kwargs: dict,
    expected_user: str,
    expected_grant: str | None,
) -> None:
    target_id = await _seed_target()
    root = await _insert_investigation(target_id)
    parent = await _read_investigation(root.id)
    dispatcher, queue = _dispatcher(monkeypatch, _Caps())
    monkeypatch.setattr(dispatcher_module, "default_task_queue", lambda: queue)
    dispatcher._load_target_for_investigation = AsyncMock(  # type: ignore[method-assign]
        return_value=(SimpleNamespace(id=target_id), parent),
    )
    _patch_claim(
        monkeypatch,
        dispatcher,
        kind=OutcomeKind.VARIANT_HUNT_ORDER,
        investigation_id=root.id,
        payload={"cost_budget_usd": 10.0},
    )
    await dispatcher.dispatch("outcome-variant", **dispatch_kwargs)
    assert len(queue.calls) == 1
    assert queue.calls[0]["user_id"] == expected_user
    assert queue.calls[0]["icuhub_grant_id"] == expected_grant


@pytest.mark.asyncio
async def test_sub_investigation_dispatch_threads_exact_descendant_identity(
    test_db,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    target_id = await _seed_target()
    root = await _insert_investigation(target_id)
    parent = await _read_investigation(root.id)
    dispatcher, queue = _dispatcher(monkeypatch, _Caps())
    dispatcher._load_target_for_investigation = AsyncMock(  # type: ignore[method-assign]
        return_value=(SimpleNamespace(id=target_id), parent),
    )
    _patch_claim(
        monkeypatch,
        dispatcher,
        kind=OutcomeKind.SUB_INVESTIGATION,
        investigation_id=root.id,
        payload={"investigation": {
            "target_id": target_id,
            "kind": "discovery",
            "title": "Nested audit",
        }},
    )
    await dispatcher.dispatch(
        "outcome-sub",
        user_id="operator-1",
        icuhub_grant_id="grant-exact",
    )
    assert len(queue.calls) == 1
    assert queue.calls[0]["user_id"] == "operator-1"
    assert queue.calls[0]["icuhub_grant_id"] == "grant-exact"


@pytest.mark.asyncio
async def test_aggregate_descendant_cap(test_db, monkeypatch: pytest.MonkeyPatch) -> None:
    target_id = await _seed_target()
    root = await _insert_investigation(target_id)
    dispatcher, _ = _dispatcher(monkeypatch, _Caps(children=3, descendants=2))
    for _ in range(2):
        await dispatcher._spawn_variant_child(
            parent=root,
            parent_target_id=target_id,
            payload={"cost_budget_usd": 10.0},
        )
    with pytest.raises(ValueError, match="variant_descendant_cap_exceeded"):
        await dispatcher._spawn_variant_child(
            parent=root,
            parent_target_id=target_id,
            payload={"cost_budget_usd": 10.0},
        )
    assert len(await _descendants(root.id)) == 2
    assert (await _read_investigation(root.id)).cost_budget_usd == 80.0


@pytest.mark.asyncio
async def test_aggregate_descendant_budget_cap(test_db, monkeypatch: pytest.MonkeyPatch) -> None:
    target_id = await _seed_target()
    root = await _insert_investigation(target_id)
    dispatcher, _ = _dispatcher(monkeypatch, _Caps(descendants=10, budget=15.0))
    await dispatcher._spawn_variant_child(
        parent=root,
        parent_target_id=target_id,
        payload={"cost_budget_usd": 10.0},
    )
    with pytest.raises(ValueError, match="variant_tree_budget_exceeded"):
        await dispatcher._spawn_variant_child(
            parent=root,
            parent_target_id=target_id,
            payload={"cost_budget_usd": 10.0},
        )
    assert (await _read_investigation(root.id)).cost_budget_usd == 90.0
    assert len(await _descendants(root.id)) == 1


@pytest.mark.asyncio
async def test_persisted_ancestry_not_payload_controls_depth(
    test_db,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    target_id = await _seed_target()
    root = await _insert_investigation(target_id, budget=50.0)
    child = await _insert_investigation(target_id, parent_id=root.id, budget=50.0)
    monkeypatch.setattr(dispatcher_module, "MAX_VARIANT_DEPTH", 2)
    dispatcher, _ = _dispatcher(monkeypatch, _Caps())
    grandchild_id = await dispatcher._spawn_variant_child(
        parent=child,
        parent_target_id=target_id,
        payload={"cost_budget_usd": 10.0, "depth": 1},
    )
    grandchild = await _read_investigation(grandchild_id)
    assert grandchild.initial_question.startswith("[variant-depth=2]")
    with pytest.raises(ValueError, match="variant_depth_exceeded:depth=2"):
        await dispatcher._spawn_variant_child(
            parent=grandchild,
            parent_target_id=target_id,
            payload={"cost_budget_usd": 10.0, "depth": 1},
        )
