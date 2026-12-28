"""E-2 -- bound the re-enqueue self-heal thrash.

When quorum keeps rejecting terminal outcomes, the setup self-heal forks a
fresh ``primary_reenqueue_after_terminal`` branch each time no live primary
remains. Before this fix nothing bounded that loop: a live investigation
churned 47 such branches, each running 0-1 turns before being abandoned.

``state_investigation_setup`` now counts prior abandoned re-enqueue branches.
At ``MAX_REENQUEUE_CYCLES`` with no accepted outcome it refuses to fork
again, marks the investigation ``stalled`` (resumable), and posts one
operator message. Below the threshold it still forks (no regression), and an
accepted outcome always lets a fresh round proceed.
"""
from __future__ import annotations

import json

from sqlmodel import select

from aila.modules.vr.db_models import (
    VRInvestigationBranchRecord,
    VRInvestigationMessageRecord,
    VRInvestigationOutcomeRecord,
    VRInvestigationOutcomeReviewRecord,
    VRInvestigationRecord,
    VRTargetRecord,
    VRWorkspaceRecord,
)
from aila.platform.contracts.enums import BranchStatus, InvestigationStatus
from aila.platform.services.outcome_review import OUTCOME_STATE_APPROVED
from aila.platform.uow import UnitOfWork
from aila.platform.workflows.investigation_setup_base import (
    MAX_REENQUEUE_CYCLES,
    InvestigationStateBindings,
    InvestigationStateHooks,
    state_investigation_setup,
)

_STALL_KEY = "reenqueue_thrash_stalled"


class _FakePatternStore:
    """Stand-in pattern store: the setup pattern lookup is best-effort."""

    async def applicable(self, **kwargs: object) -> list[object]:
        del kwargs
        return []


async def _spawn_noop(**kwargs: object) -> None:
    """No-op sibling spawn -- the panel wiring is out of scope for E-2."""
    del kwargs


async def _seed(
    inv: str,
    *,
    abandoned_reenqueues: int,
    accepted_outcome: bool = False,
) -> None:
    """Seed the FK chain plus ``abandoned_reenqueues`` prior primary
    branches, each a ``primary_reenqueue_after_terminal`` fork that ended
    abandoned. No live primary remains, so setup enters the fork path.
    """
    ws_id, tgt_id = f"ws-{inv}", f"tgt-{inv}"
    async with UnitOfWork() as uow:
        uow.session.add(VRWorkspaceRecord(id=ws_id, name="ws", slug=ws_id))
        await uow.session.flush()
        uow.session.add(
            VRTargetRecord(
                id=tgt_id,
                workspace_id=ws_id,
                display_name="tgt",
                kind="native_binary",
            ),
        )
        await uow.session.flush()
        uow.session.add(
            VRInvestigationRecord(
                id=inv,
                target_id=tgt_id,
                title="seed",
                kind="audit",
                status=InvestigationStatus.RUNNING.value,
                strategy_family="vulnerability_research.audit",
            ),
        )
        await uow.session.flush()
        for i in range(abandoned_reenqueues):
            uow.session.add(
                VRInvestigationBranchRecord(
                    id=f"{inv}-re{i}",
                    investigation_id=inv,
                    parent_branch_id=None,
                    status=BranchStatus.ABANDONED.value,
                    persona_voice="halvar",
                    fork_reason="primary_reenqueue_after_terminal",
                    closed_reason="investigation_stalled",
                ),
            )
        if accepted_outcome:
            uow.session.add(
                VRInvestigationOutcomeRecord(
                    investigation_id=inv,
                    branch_id=f"{inv}-re0",
                    outcome_kind="direct_finding",
                    confidence="high",
                    state=OUTCOME_STATE_APPROVED,
                    payload_json=json.dumps({"answer": "confirmed sink"}),
                ),
            )
        await uow.session.commit()


def _bindings() -> InvestigationStateBindings:
    return InvestigationStateBindings(
        inv_model=VRInvestigationRecord,
        branch_model=VRInvestigationBranchRecord,
        target_model=VRTargetRecord,
        outcome_model=VRInvestigationOutcomeRecord,
        outcome_review_model=VRInvestigationOutcomeReviewRecord,
        message_model=VRInvestigationMessageRecord,
        primary_persona_value="halvar",
        unspecified_persona_value="unspecified",
        spawn_fn=_spawn_noop,
        pattern_store_factory=_FakePatternStore,
    )


async def _run_setup(inv: str) -> None:
    handler = state_investigation_setup(_bindings(), InvestigationStateHooks())
    await handler({"investigation_id": inv}, None)


async def _investigation(inv: str) -> VRInvestigationRecord:
    async with UnitOfWork() as uow:
        return (await uow.session.exec(
            select(VRInvestigationRecord).where(
                VRInvestigationRecord.id == inv,
            ),
        )).one()


async def _live_primary_count(inv: str) -> int:
    async with UnitOfWork() as uow:
        rows = (await uow.session.exec(
            select(VRInvestigationBranchRecord.id).where(
                VRInvestigationBranchRecord.investigation_id == inv,
                VRInvestigationBranchRecord.parent_branch_id.is_(None),
                VRInvestigationBranchRecord.status
                == BranchStatus.ACTIVE.value,
            ),
        )).all()
        return len(rows)


async def _stall_messages(inv: str) -> list[VRInvestigationMessageRecord]:
    async with UnitOfWork() as uow:
        return (await uow.session.exec(
            select(VRInvestigationMessageRecord).where(
                VRInvestigationMessageRecord.investigation_id == inv,
                VRInvestigationMessageRecord.auto_steering_key == _STALL_KEY,
            ),
        )).all()


async def test_reenqueue_cap_stalls_at_threshold(test_db) -> None:
    """At MAX_REENQUEUE_CYCLES abandoned re-enqueues with no accepted
    outcome, setup does NOT fork a new primary and marks the investigation
    stalled with one operator message."""
    del test_db
    inv = "inv-e2-stall"
    await _seed(inv, abandoned_reenqueues=MAX_REENQUEUE_CYCLES)
    await _run_setup(inv)

    assert await _live_primary_count(inv) == 0, "must not fork another primary"
    row = await _investigation(inv)
    assert row.status == InvestigationStatus.STALLED.value
    assert row.stopped_at is not None
    msgs = await _stall_messages(inv)
    assert len(msgs) == 1, "exactly one operator stall message expected"


async def test_reenqueue_below_threshold_still_forks(test_db) -> None:
    """Below the threshold the self-heal still forks a fresh primary and the
    investigation stays running (no regression)."""
    del test_db
    inv = "inv-e2-forks"
    await _seed(inv, abandoned_reenqueues=MAX_REENQUEUE_CYCLES - 1)
    await _run_setup(inv)

    assert await _live_primary_count(inv) == 1, "expected a fresh primary fork"
    row = await _investigation(inv)
    assert row.status == InvestigationStatus.RUNNING.value
    assert await _stall_messages(inv) == []


async def test_reenqueue_cap_bypassed_by_accepted_outcome(test_db) -> None:
    """An accepted outcome at the threshold still lets a fresh round fork --
    the stall guard only fires when no outcome was ever accepted."""
    del test_db
    inv = "inv-e2-accepted"
    await _seed(
        inv,
        abandoned_reenqueues=MAX_REENQUEUE_CYCLES,
        accepted_outcome=True,
    )
    await _run_setup(inv)

    assert await _live_primary_count(inv) == 1, "accepted outcome must not stall"
    row = await _investigation(inv)
    assert row.status == InvestigationStatus.RUNNING.value
    assert await _stall_messages(inv) == []
