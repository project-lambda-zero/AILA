"""E-1 -- reviewer rejection feedback is fed into the re-enqueued primary.

When quorum rejects a terminal outcome, the setup self-heal forks a fresh
primary branch. Before this fix the fork inherited the prior primary's case
state but NOT the reviewer objections, so the new branch re-derived and
re-submitted the identical refuted finding every re-enqueue cycle.

Two guards:

1. ``state_investigation_setup`` injects the reviewer objections as a
   ``_directive.prior_rejection_feedback`` observable into the forked
   branch's ``case_state_json``.
2. ``HonestVulnResearcher._load_prior_outcomes`` returns the sibling review
   comments alongside each prior outcome so the prompt can surface WHY a
   prior submission was refuted.
"""
from __future__ import annotations

import json
from types import SimpleNamespace

from sqlmodel import select

from aila.modules.vr.agents.vuln_researcher import HonestVulnResearcher
from aila.modules.vr.db_models import (
    VRInvestigationBranchRecord,
    VRInvestigationOutcomeRecord,
    VRInvestigationOutcomeReviewRecord,
    VRInvestigationRecord,
    VRTargetRecord,
    VRWorkspaceRecord,
)
from aila.platform.services.outcome_review import (
    OUTCOME_STATE_REJECTED,
    VOTE_ABSTAIN,
    VOTE_REJECT,
)
from aila.platform.uow import UnitOfWork
from aila.platform.workflows.investigation_setup_base import (
    InvestigationStateBindings,
    InvestigationStateHooks,
    state_investigation_setup,
)

_REJECT_COMMENT = (
    "The db.getXpath().evaluate() sink exists at Foo.java:42; the draft "
    "claim that no sink is present is refuted."
)
_REJECTED_ANSWER = "No injectable sink reachable from the request handler."


class _FakePatternStore:
    """Stand-in pattern store: the setup pattern lookup is best-effort."""

    async def applicable(self, **kwargs: object) -> list[object]:
        del kwargs
        return []


async def _spawn_noop(**kwargs: object) -> None:
    """No-op sibling spawn -- the panel wiring is out of scope for E-1."""
    del kwargs


async def _seed(
    inv: str,
    *,
    prior_primary_status: str = "abandoned",
    outcome_state: str = OUTCOME_STATE_REJECTED,
    review_vote: str = VOTE_REJECT,
    review_comment: str = _REJECT_COMMENT,
) -> str:
    """Seed the FK chain: workspace + target + investigation + a terminal
    prior primary + a rejected outcome + one reviewer objection.

    Returns the prior primary branch id.
    """
    ws_id, tgt_id = f"ws-{inv}", f"tgt-{inv}"
    prior_primary_id = f"pp-{inv}"
    reviewer_id = f"rv-{inv}"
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
                strategy_family="vulnerability_research.audit",
            ),
        )
        await uow.session.flush()
        uow.session.add(
            VRInvestigationBranchRecord(
                id=prior_primary_id,
                investigation_id=inv,
                parent_branch_id=None,
                status=prior_primary_status,
                persona_voice="halvar",
                fork_reason="primary",
                closed_reason="vetoed_by_quorum",
            ),
        )
        uow.session.add(
            VRInvestigationBranchRecord(
                id=reviewer_id,
                investigation_id=inv,
                parent_branch_id=prior_primary_id,
                status="abandoned",
                persona_voice="maddie",
            ),
        )
        await uow.session.flush()
        outcome = VRInvestigationOutcomeRecord(
            investigation_id=inv,
            branch_id=prior_primary_id,
            outcome_kind="direct_finding",
            confidence="high",
            state=outcome_state,
            payload_json=json.dumps({"answer": _REJECTED_ANSWER}),
        )
        uow.session.add(outcome)
        await uow.session.flush()
        uow.session.add(
            VRInvestigationOutcomeReviewRecord(
                outcome_id=outcome.id,
                reviewer_branch_id=reviewer_id,
                reviewer_persona="maddie",
                vote=review_vote,
                comment=review_comment,
            ),
        )
        await uow.session.commit()
    return prior_primary_id


def _bindings() -> InvestigationStateBindings:
    return InvestigationStateBindings(
        inv_model=VRInvestigationRecord,
        branch_model=VRInvestigationBranchRecord,
        target_model=VRTargetRecord,
        outcome_model=VRInvestigationOutcomeRecord,
        outcome_review_model=VRInvestigationOutcomeReviewRecord,
        primary_persona_value="halvar",
        unspecified_persona_value="unspecified",
        spawn_fn=_spawn_noop,
        pattern_store_factory=_FakePatternStore,
    )


async def _run_setup(inv: str) -> None:
    handler = state_investigation_setup(_bindings(), InvestigationStateHooks())
    await handler({"investigation_id": inv}, None)


async def _forked_primary(inv: str) -> VRInvestigationBranchRecord:
    async with UnitOfWork() as uow:
        return (await uow.session.exec(
            select(VRInvestigationBranchRecord).where(
                VRInvestigationBranchRecord.investigation_id == inv,
                VRInvestigationBranchRecord.fork_reason
                == "primary_reenqueue_after_terminal",
            ),
        )).one()


async def test_reenqueue_injects_rejection_feedback_directive(test_db) -> None:
    """The forked primary's case_state carries the reviewer objection under
    the ``_directive.prior_rejection_feedback`` key."""
    del test_db
    inv = "inv-e1-inject"
    await _seed(inv)
    await _run_setup(inv)

    fork = await _forked_primary(inv)
    data = json.loads(fork.case_state_json or "{}")
    obs = data.get("observables") or {}
    directive = obs.get("_directive.prior_rejection_feedback")
    assert directive, "rejection-feedback directive missing from forked branch"
    assert _REJECT_COMMENT in directive
    assert _REJECTED_ANSWER in directive
    assert "maddie" in directive


async def test_reenqueue_skips_when_no_reject_comment(test_db) -> None:
    """An abstain (or comment-less) review does not fabricate a directive --
    the fork path only feeds forward genuine rejection objections."""
    del test_db
    inv = "inv-e1-abstain"
    await _seed(inv, review_vote=VOTE_ABSTAIN)
    await _run_setup(inv)

    fork = await _forked_primary(inv)
    data = json.loads(fork.case_state_json or "{}")
    obs = data.get("observables") or {}
    assert "_directive.prior_rejection_feedback" not in obs


async def test_load_prior_outcomes_includes_review_comments(test_db) -> None:
    """``_load_prior_outcomes`` surfaces the reviewer comment text so the
    prompt can show why a prior submission was refuted."""
    del test_db
    inv = "inv-e1-priors"
    await _seed(inv)

    researcher = HonestVulnResearcher(
        reasoning_engine=SimpleNamespace(),  # type: ignore[arg-type]
        investigation_id=inv,
        branch_id=f"pp-{inv}",
    )
    priors = await researcher._load_prior_outcomes()  # noqa: SLF001

    assert len(priors) == 1
    reviews = priors[0].get("reviews") or []
    assert any(
        r.get("vote") == "reject" and _REJECT_COMMENT in (r.get("comment") or "")
        for r in reviews
    )
