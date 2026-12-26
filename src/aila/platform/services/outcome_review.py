"""Draft-outcome review platform service (RFC-04 Phase 1).

Lifecycle of one outcome:

    new outcome row written
              |
              v
        state='draft'  <-- one branch terminal-submitted
              |
              v
   sibling branches review
   (vote='approve' | 'reject' | 'request_edit' | 'abstain')
              |
       +------+------+
       |             |
   approve_count   reject_count
   >= QUORUM_K     >= VETO_K
       |             |
       v             v
   state='approved'  state='rejected'
       |             |
       v             v
  dispatcher fires   branches resume;
       |             outcome stays as
       v             permanent record
  state='dispatched'

Quorum threshold ``QUORUM_K`` = ``min(N, max(2, ceil(N/2)))`` for N
non-proposing siblings. A two-branch panel therefore has K=1 and can actually
settle. Statements with no active voter move to the durable ``held`` state;
the review-worklist reconciler re-evaluates them when votes or active voters
arrive. Pause holds new work but does not hide or terminalize a statement.

Veto threshold ``VETO_K`` is caller-supplied (kwarg). VR historically used
``veto_k=1`` (a single reject vetoes the whole outcome). Malware raised
its veto_k to 2 after an observed bug let correct ANALYSIS_REPORTs be
killed by a lone sibling reject built on a tool-bug false-negative --
raising to 2 keeps the veto as a kill switch but requires the kill to
be a chorus, not a solo. Rejects below the threshold are still recorded
(the proposing branch sees them and can react / edit) but do not
trigger the state flip.

In addition to voting, agents can call :func:`edit_outcome` to directly
merge patches into a draft outcome's ``payload_json``. Direct edit is
gated to ``state='draft'``; edits on approved / rejected / dispatched
rows fail closed so the dispatched artifact stays the source of truth
for downstream consumers. This is the IMMEDIATE-merge counterpart to
the existing ``request_edit`` vote (which only suggests edits the
synthesis agent picks up on the next pass).

Generic over the module: every model-coupled function takes the record
models as keyword parameters. Each module binds those parameters via
module-level ``functools.partial`` so the exported callables carry
stable identity and the module's call sites stay unchanged.

This module is the single source of truth for:
  * vote upsert (one row per branch per outcome)
  * quorum evaluation (approve quorum) + veto evaluation (reject quorum)
  * direct edit of draft payload (any active branch on the investigation)
  * state transition (draft -> approved | rejected)
  * sibling halt on approved
  * downstream dispatch trigger on approved
"""
from __future__ import annotations

import json
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlmodel import delete as _delete
from sqlmodel import select as _select

from aila.platform.contracts import utc_now
from aila.platform.contracts.enums import BranchStatus, OperatorIntent, SenderKind
from aila.platform.contracts.mcp_payload import PayloadKind
from aila.platform.llm.sanitize import sanitize_input
from aila.platform.services.audit import record_audit_event
from aila.platform.uow import UnitOfWork

__all__ = [
    "EDIT_OUTCOME_PROTECTED_KEYS",
    "OUTCOME_STATE_APPROVED",
    "OUTCOME_STATE_DISPATCHED",
    "OUTCOME_STATE_DRAFT",
    "OUTCOME_STATE_HELD",
    "OUTCOME_STATE_REJECTED",
    "VOTE_ABSTAIN",
    "VOTE_APPROVE",
    "VOTE_NOT_READY",
    "VOTE_REJECT",
    "VOTE_REQUEST_EDIT",
    "EditOutcomeResult",
    "QuorumOutcome",
    "compute_quorum",
    "edit_outcome",
    "evaluate_quorum",
    "post_draft_review_request",
    "reconcile_outcome_review_worklist",
    "set_outcome_state",
    "summarize_outcome_for_review",
    "upsert_review",
]

_log = logging.getLogger(__name__)


OUTCOME_STATE_DRAFT = "draft"
OUTCOME_STATE_HELD = "held"
OUTCOME_STATE_APPROVED = "approved"
OUTCOME_STATE_REJECTED = "rejected"
OUTCOME_STATE_DISPATCHED = "dispatched"

_REVIEWABLE_STATES = frozenset({OUTCOME_STATE_DRAFT, OUTCOME_STATE_HELD})

VOTE_APPROVE = "approve"
VOTE_REJECT = "reject"
VOTE_REQUEST_EDIT = "request_edit"
VOTE_ABSTAIN = "abstain"
# ``not_ready`` is a first-class vote: the reviewer branch acknowledges
# the draft but declines to approve or reject yet, carrying a stated
# blocker in ``review.comment``. It does NOT move approve or reject
# quorum (mirror of abstain in that regard) BUT it counts as a
# response, so a draft where every non-proposing sibling voted
# not_ready is held in DRAFT with a ``blocked_pending_evidence`` reason
# rather than the ``held_for_operator_no_active_voters`` fallback that
# would otherwise fire when quorum never assembles.
VOTE_NOT_READY = "not_ready"

_VALID_VOTES = frozenset({
    VOTE_APPROVE, VOTE_REJECT, VOTE_REQUEST_EDIT, VOTE_ABSTAIN, VOTE_NOT_READY,
})


def summarize_outcome_for_review(
    payload_json: str | None,
    *,
    max_chars: int = 1600,
) -> str:
    """Human-readable excerpt of a draft outcome for a reviewer prompt.

    A sibling voting on a draft needs to see the CLAIMS it must verify,
    not a raw JSON prefix (the prior ``payload_json[:400]`` handed the
    reviewer brace + key plumbing and cut the finding mid-token, so a
    reviewer could not judge the draft and abstained). This pulls the
    finding text out of the payload -- ``answer`` for vr,
    ``headline_verdict`` / ``summary`` for malware -- plus a few
    high-signal fields, sanitises it so a pasted tool-result cannot
    hijack the reviewer prompt, and bounds it to ``max_chars``. Falls
    back to a compact dump of the non-empty top-level keys when no
    recognised finding field is present.
    """
    try:
        data = json.loads(payload_json or "{}")
    except (ValueError, TypeError):
        data = {}
    if not isinstance(data, dict):
        return sanitize_input(str(data)[:max_chars]) or "(empty draft payload)"

    parts: list[str] = []
    for key in ("answer", "headline_verdict", "summary"):
        val = data.get(key)
        if isinstance(val, str) and val.strip():
            parts.append(val.strip())
            break

    vf = data.get("vulnerable_function")
    if isinstance(vf, str) and vf.strip():
        parts.append(f"vulnerable_function: {vf.strip()}")
    comps = data.get("affected_components")
    if isinstance(comps, list) and comps:
        parts.append(
            "affected_components: " + ", ".join(str(c) for c in comps[:8]),
        )
    fam = data.get("family_attribution")
    if isinstance(fam, str) and fam.strip():
        parts.append(f"family_attribution: {fam.strip()}")

    if not parts:
        compact = {
            k: v for k, v in data.items()
            if v and k != "panel_contributions"
        }
        if not compact:
            return "(empty draft payload)"
        parts.append(json.dumps(compact))

    text = "\n".join(parts).strip()
    if len(text) > max_chars:
        text = text[:max_chars] + " [...truncated]"
    return sanitize_input(text) or "(empty draft payload)"


# Keys agents are NEVER permitted to overwrite via direct edit. These
# are either system-owned book-keeping (panel_contributions, audit
# stamps) or fields that route the outcome through downstream
# dispatch -- letting an agent rewrite them via a merge would silently
# bypass the workflow gates. Vote / state / dispatch concerns belong
# to the review / dispatcher paths; the edit_outcome action is
# scoped to author-side content fields (answer, summary, iocs,
# capabilities, family_attribution, report_body, supporting_observation_ids,
# provenance, contract).
EDIT_OUTCOME_PROTECTED_KEYS: frozenset[str] = frozenset({
    "panel_contributions",
    "panel_summary",
    "verifier_report",
    "applied_by_synthesis",
})


@dataclass(slots=True)
class QuorumOutcome:
    """Result of evaluating quorum on a draft outcome."""

    outcome_id: str
    new_state: str  # 'draft' | 'held' | 'approved' | 'rejected'
    approve_count: int
    reject_count: int
    request_edit_count: int
    abstain_count: int
    quorum_k: int
    siblings_active: int
    transition_occurred: bool
    transition_reason: str = ""
    # RFC-04 (#6): not_ready is a first-class vote (records a
    # blocker without moving approve or reject quorum). Defaults to 0
    # so callers that ignore it round-trip byte-identically with the
    # pre-#6 shape.
    not_ready_count: int = 0


@dataclass(slots=True)
class EditOutcomeResult:
    """Result of a direct edit-outcome call."""

    outcome_id: str
    applied: bool
    rejected_keys: list[str]
    merged_keys: list[str]
    prior_state: str
    reason: str = ""


def compute_quorum(non_proposing_sibling_count: int) -> int:
    """Return an achievable majority without lowering the two-vote floor.

    The floor is capped by the number of eligible non-proposers. Thus a
    two-branch investigation needs its one sibling to approve, while larger
    panels retain ``max(2, ceil(N/2))``. Closed branches remain in the static
    denominator so abandonment cannot manufacture approval.

    >>> compute_quorum(0)
    0
    >>> compute_quorum(1)
    1
    >>> compute_quorum(2)
    2
    >>> compute_quorum(5)
    3
    """
    if non_proposing_sibling_count <= 0:
        return 0
    floor = max(2, (non_proposing_sibling_count + 1) // 2)
    return min(non_proposing_sibling_count, floor)


def _veto_reason(reject_count: int, veto_k: int) -> str:
    """Reproduce each module's historical transition-reason string.

    VR (``veto_k=1``) produced ``vetoed_by_N_sibling(s)`` with no suffix.
    Malware (``veto_k=2``) appended ``_veto_k=2`` to signal the raised
    threshold. Keep both wire formats verbatim so audit rows written
    before Phase 1 stay grep-comparable against rows written after.
    """
    suffix = f"_veto_k={veto_k}" if veto_k > 1 else ""
    plural = "s" if reject_count > 1 else ""
    return f"vetoed_by_{reject_count}_sibling{plural}{suffix}"


def set_outcome_state(
    uow: UnitOfWork,
    outcome: Any,
    new_state: str,
    *,
    reason: str,
    audit_stage: str,
) -> bool:
    """Single point for ``<module>_investigation_outcomes.state`` writes.

    Fix §20 -- every direct ``outcome.state = ...`` write goes through
    this helper so the audit trail (``AuditEventRecord`` in the
    platform audit table) records the prior->new transition plus the
    caller-supplied reason. Without that row a forensic question of
    'who flipped this outcome and when' has only ``_log.info`` chatter
    to chase.

    Caller still owns the commit boundary -- this helper adds the
    outcome row + the audit row to the active session and returns.

    Args:
        uow: Active UnitOfWork. The outcome row was already loaded
            via ``uow.session`` so the same session adds both writes.
        outcome: ORM-attached outcome row.
        new_state: Target state. One of ``OUTCOME_STATE_*``.
        reason: Human-readable explanation (e.g. ``"approved_3_of_3_required"``,
            ``"dispatched_by_outcome_dispatcher"``). Stored in the
            audit row's ``details_json``.
        audit_stage: Module-scoped audit stage label (``"vr.outcome"``,
            ``"malware.outcome"``). Bound per-module via ``functools.partial``.

    Returns:
        True when a transition occurred (prior_state != new_state);
        False when ``outcome.state`` already equals ``new_state``
        (no-op call, no audit row written).

    §14 known callers (single source of truth for outcome state
    transitions across the codebase):
      - ``services/outcome_review.evaluate_quorum`` -- draft -> approved /
        rejected based on sibling votes.
      - ``agents/outcome_dispatcher._update_outcome_status`` --
        approved -> dispatched on successful downstream ship.
    The synthesis_agent path (``agents/synthesis_agent``) does NOT
    write ``outcome.state`` -- it updates ``payload_json`` and
    ``confidence`` on the canonical row and flips investigation
    ``status`` instead; the outcome's state continues to be owned by
    the two callers above. New writers MUST route through this
    helper.

    Phase B note. Phase B routes outcome state transitions through
    the workflow engine (one transition row in
    ``workflow_state_transitions``, no direct column write). When
    that lands this helper becomes a thin wrapper that delegates to
    the engine; the call sites here stay unchanged.
    """
    prior_state = outcome.state
    if prior_state == new_state:
        return False
    outcome.state = new_state
    uow.session.add(outcome)

    # Audit trail. Platform-owned audit table -- same table the
    # workflow engine writes its transition rows to (engine.py:1000)
    # so an operator querying by run_id sees a single chronological
    # stream of state changes.
    record_audit_event(
        uow.session,
        run_id=outcome.investigation_id,
        stage=audit_stage,
        action=f"outcome_state:{prior_state}->{new_state}",
        target=f"outcome:{outcome.id}",
        details={
            "outcome_id": outcome.id,
            "prior_state": prior_state,
            "new_state": new_state,
            "reason": reason,
        },
    )
    _log.info(
        "outcome_state STATE %s -> %s outcome=%s reason=%s",
        prior_state, new_state, outcome.id, reason,
    )
    return True


async def edit_outcome(
    *,
    outcome_id: str,
    editor_branch_id: str,
    patches: dict[str, Any],
    comment: str = "",
    outcome_model: Any,
    branch_model: Any,
    audit_stage: str,
) -> EditOutcomeResult:
    """Directly merge patches into a draft outcome's ``payload_json``.

    Counterpart to the deferred ``request_edit`` vote: that path stores
    suggested edits on the review row and waits for the next synthesis
    pass to pick them up. This path applies the merge IMMEDIATELY so a
    sibling spotting a missing IOC or a wrong capability ID can fix the
    draft without waiting for the proposing branch to re-submit or for
    synthesis to fire.

    Args:
        outcome_id: Outcome to patch.
        editor_branch_id: Branch performing the edit. Audited; does
            not need to be the proposing branch -- any active branch
            on the investigation can edit (matches the operator's
            design intent that siblings can act on each other's
            drafts directly).
        patches: Top-level keys to merge into ``payload_json``. Keys in
            :data:`EDIT_OUTCOME_PROTECTED_KEYS` are dropped from the merge
            and reported via ``rejected_keys`` -- these are workflow-
            owned fields the agent surface MUST NOT rewrite.
        comment: Free-form rationale carried into the audit row.
        outcome_model: Module-scoped ORM outcome record model.
        branch_model: Module-scoped ORM branch record model.
        audit_stage: Module-scoped audit stage label.

    Returns:
        :class:`EditOutcomeResult` with ``applied`` indicating whether
        the merge changed any value, ``merged_keys`` listing the keys
        actually written, and ``rejected_keys`` listing the
        protected-key drops (if any). ``reason`` is non-empty when the
        edit was refused outright (non-draft state, missing outcome,
        empty patch set).

    Raises:
        ValueError: outcome row not found, or the editor branch row
            doesn't exist on this investigation.

    State gate: only ``state == 'draft'`` outcomes are editable. Edits
    on approved / rejected / dispatched rows are refused with a
    ``reason`` so the caller can steer the agent back to either
    submitting a fresh outcome (rejected case) or stopping (dispatched
    case is terminal).

    Audit: every applied edit writes one ``AuditEventRecord`` row to
    the platform audit table with action ``"outcome_edit"``, including
    the merged + rejected key lists and the editor's comment. A
    forensic question of 'who changed this draft and when' resolves
    against the same chronological stream that already carries
    ``outcome_state`` and workflow transitions.
    """
    if not patches:
        return EditOutcomeResult(
            outcome_id=outcome_id,
            applied=False,
            rejected_keys=[],
            merged_keys=[],
            prior_state="",
            reason="empty_patch_set",
        )

    async with UnitOfWork() as uow:
        outcome = (await uow.session.exec(
            _select(outcome_model).where(
                outcome_model.id == outcome_id,
            ),
        )).first()
        if outcome is None:
            raise ValueError(f"outcome {outcome_id} not found")

        editor = (await uow.session.exec(
            _select(branch_model).where(
                branch_model.id == editor_branch_id,
            ),
        )).first()
        if editor is None:
            raise ValueError(
                f"editor branch {editor_branch_id} not found",
            )
        if editor.investigation_id != outcome.investigation_id:
            raise ValueError(
                f"editor branch {editor_branch_id} is on investigation "
                f"{editor.investigation_id}, but outcome {outcome_id} "
                f"belongs to {outcome.investigation_id}",
            )

        prior_state = outcome.state
        if prior_state != OUTCOME_STATE_DRAFT:
            _log.info(
                "edit_outcome REFUSED outcome=%s state=%s editor=%s -- "
                "only draft outcomes are editable",
                outcome_id, prior_state, editor_branch_id,
            )
            return EditOutcomeResult(
                outcome_id=outcome_id,
                applied=False,
                rejected_keys=[],
                merged_keys=[],
                prior_state=prior_state,
                reason=f"state={prior_state}_not_editable",
            )

        # Drop protected keys from the patch set BEFORE the merge.
        # Keys agents are not allowed to write get reported in
        # ``rejected_keys`` so the caller can steer the agent.
        clean_patches: dict[str, Any] = {}
        rejected: list[str] = []
        for key, value in patches.items():
            if key in EDIT_OUTCOME_PROTECTED_KEYS:
                rejected.append(key)
                continue
            clean_patches[key] = value
        if not clean_patches:
            _log.info(
                "edit_outcome NO_OP outcome=%s editor=%s -- every patch "
                "key was protected (rejected=%s)",
                outcome_id, editor_branch_id, rejected,
            )
            return EditOutcomeResult(
                outcome_id=outcome_id,
                applied=False,
                rejected_keys=rejected,
                merged_keys=[],
                prior_state=prior_state,
                reason="all_keys_protected",
            )

        try:
            payload = json.loads(outcome.payload_json or "{}")
        except (TypeError, ValueError):
            payload = {}
        if not isinstance(payload, dict):
            payload = {}

        merged: list[str] = []
        for key, value in clean_patches.items():
            if payload.get(key) != value:
                payload[key] = value
                merged.append(key)
        if not merged:
            # Patch values equal what's already on the row -- nothing
            # to commit but still log so an agent re-issuing the same
            # patch every turn shows up in the trail.
            _log.info(
                "edit_outcome IDEMPOTENT outcome=%s editor=%s -- patch "
                "matches current payload",
                outcome_id, editor_branch_id,
            )
            return EditOutcomeResult(
                outcome_id=outcome_id,
                applied=False,
                rejected_keys=rejected,
                merged_keys=[],
                prior_state=prior_state,
                reason="no_change",
            )

        outcome.payload_json = json.dumps(payload)
        uow.session.add(outcome)

        record_audit_event(
            uow.session,
            run_id=outcome.investigation_id,
            stage=audit_stage,
            action="outcome_edit",
            target=f"outcome:{outcome.id}",
            details={
                "outcome_id": outcome.id,
                "editor_branch_id": editor_branch_id,
                "merged_keys": merged,
                "rejected_keys": rejected,
                "comment": comment[:1024] if comment else "",
            },
        )
        await uow.commit()
        _log.info(
            "edit_outcome APPLIED outcome=%s editor=%s merged=%s "
            "rejected=%s",
            outcome_id, editor_branch_id, merged, rejected,
        )
        return EditOutcomeResult(
            outcome_id=outcome_id,
            applied=True,
            rejected_keys=rejected,
            merged_keys=merged,
            prior_state=prior_state,
        )


async def upsert_review(
    *,
    outcome_id: str,
    reviewer_branch_id: str,
    vote: str,
    comment: str = "",
    suggested_edits: dict[str, Any] | None = None,
    outcome_model: Any,
    branch_model: Any,
    outcome_review_model: Any,
) -> Any:
    """Insert-or-update one sibling's vote on a draft outcome.

    Idempotent per (outcome_id, reviewer_branch_id): the latest call
    replaces any prior vote from the same branch. Caller is responsible
    for separately calling :func:`evaluate_quorum` after the upsert
    completes -- the two are split so a transaction can group several
    reviews and evaluate quorum once at the end.

    Raises ``ValueError`` on unknown vote string, missing outcome row,
    or missing reviewer branch row.

    ``suggested_edits_json`` contract (fix §170)
    --------------------------------------------
    When ``vote == 'request_edit'`` the agent may attach a
    ``suggested_edits`` payload (e.g. ``{"confidence": "weak"}``,
    ``{"answer": "corrected text"}``). That payload is persisted on the
    review row as ``suggested_edits_json`` and is **consumed by the
    synthesis runner**: :meth:`SynthesisRunnerBase._load_reviews` reads
    every review row on the canonical outcome and
    :meth:`_render_user_prompt` surfaces the vote + comment +
    suggested_edits to the synthesiser, which folds the requested
    corrections + dissent into the consolidated verdict. That render
    step is the one place suggested edits reach the outcome narrative.

    Structured per-row semantics for downstream readers:

    - ``suggested_edits_json``      stored as JSON (this function).
    - ``applied_by_synthesis: bool`` IMPLICIT contract -- there is no
      column for it; the synthesis agent's panel-merge step is the
      sole consumer and operates idempotently (its ``panel_summary``
      marker on the canonical outcome means the merge has incorporated
      every review row visible at synthesis time). A future ``applied_at``
      column on the review row would let the synthesis agent record
      provenance per suggestion, but the current contract is "all
      review rows belonging to the canonical outcome MUST be reread
      on every synthesis run" -- no per-row applied bit required.

    DESIGN (fix §170): chose option (b) from prior design notes §4 --
    synthesis-agent consumption rather than a frontend Apply button.
    Rationale: (a) needs a frontend project + operator-gated API + a
    second write path on the canonical outcome; (b) reuses the
    existing synthesis chokepoint that ALREADY merges per-persona
    contributions, runs without operator clicks, and folds the
    correction into the same panel_summary the operator already reads.
    The two-path version (a)+(b) was rejected as a duplicate-write
    risk against Golden Rule #19 (don't repeat yourself).
    """
    if vote not in _VALID_VOTES:
        raise ValueError(
            f"unknown vote {vote!r}; expected one of {sorted(_VALID_VOTES)}",
        )
    suggested = suggested_edits or {}

    async with UnitOfWork() as uow:
        outcome = (await uow.session.exec(
            _select(outcome_model).where(
                outcome_model.id == outcome_id,
            ).with_for_update(),
        )).first()
        if outcome is None:
            raise ValueError(f"outcome {outcome_id} not found")

        reviewer = (await uow.session.exec(
            _select(branch_model).where(
                branch_model.id == reviewer_branch_id,
            ),
        )).first()
        if reviewer is None:
            raise ValueError(
                f"reviewer branch {reviewer_branch_id} not found",
            )

        # Wipe any prior vote from this branch on this outcome -- the
        # UNIQUE(outcome_id, reviewer_branch_id) constraint forces the
        # delete-then-insert dance because sqlmodel doesn't expose an
        # ON CONFLICT helper across dialects.
        await uow.session.exec(
            _delete(outcome_review_model).where(
                outcome_review_model.outcome_id == outcome_id,
                outcome_review_model.reviewer_branch_id
                == reviewer_branch_id,
            ),
        )

        row = outcome_review_model(
            outcome_id=outcome_id,
            reviewer_branch_id=reviewer_branch_id,
            reviewer_persona=reviewer.persona_voice or "unknown",
            vote=vote,
            comment=comment,
            suggested_edits_json=json.dumps(suggested),
        )
        uow.session.add(row)
        await uow.commit()
        await uow.session.refresh(row)

    # fix §170 -- the suggested edits are consumed by the synthesis
    # runner: SynthesisRunnerBase._load_reviews reads every review row
    # on the canonical outcome and the module's _render_user_prompt
    # folds each vote + comment + suggested_edits into the synthesiser
    # prompt, so the consolidated verdict honors the requested change.
    # DESIGN: option (b) -- agent-driven consumption at synthesis time
    # rather than a frontend-Apply path. Synthesis runs once every panel
    # branch is terminal and is idempotent (its panel_summary marker on
    # the canonical outcome means the fold has incorporated every review
    # row visible at synthesis time), so no per-row applied flag is
    # needed. The INFO line records that a suggestion is staged for the
    # next synthesis fold.
    if suggested:
        _log.info(
            "outcome_review.suggested_edits_staged -- "
            "outcome=%s branch=%s persona=%s vote=%s edits_keys=%s. "
            "Folded into the consolidated verdict by SynthesisRunner "
            "on next synthesis (see fix §170 in "
            "services/outcome_review.upsert_review).",
            outcome_id, reviewer_branch_id, row.reviewer_persona, vote,
            sorted(suggested.keys()),
        )
    _log.info(
        "outcome_review UPSERT outcome=%s branch=%s persona=%s vote=%s",
        outcome_id, reviewer_branch_id, row.reviewer_persona, vote,
    )
    return row


async def evaluate_quorum(
    outcome_id: str,
    *,
    outcome_model: Any,
    branch_model: Any,
    outcome_review_model: Any,
    veto_k: int,
    audit_stage: str,
) -> QuorumOutcome:
    """Tally reviews + flip state if a threshold is reached.

    Returns a snapshot of vote counts AND whether the state moved this
    call. When ``new_state`` is APPROVED, the caller (usually the
    review tool handler or an API endpoint) is responsible for
    triggering the actual dispatch via ``OutcomeDispatcher.dispatch``.

    Sibling halt happens here: when state flips to APPROVED, every
    sibling branch with ``status == 'active'`` and no terminal outcome
    submitted yet is closed with reason ``sibling_outcome_approved``.
    This frees worker capacity immediately -- without the halt, siblings
    keep being re-enqueued and burn turns on a question already
    answered.

    Veto semantics: the reject-quorum threshold is ``veto_k`` (module-
    bound). A reject vote row is stored even when it does not reach
    the threshold -- the proposing branch reads it and can react /
    edit -- but the state flip only fires at ``reject_count >= veto_k``.
    Evaluated BEFORE the approve branch so a tally tied at
    ``approve==quorum_k`` and ``reject==veto_k`` still resolves to
    rejected (chorus-kill beats chorus-ship).
    """
    async with UnitOfWork() as uow:
        # fix #166 -- lock the outcome row for the duration of this
        # UnitOfWork so concurrent evaluate_quorum calls (turn_runner
        # + investigation_emit re-entry) serialize on the same row.
        # The SELECT is followed by a read-modify-write on
        # ``outcome.state`` via set_outcome_state; without FOR UPDATE
        # two callers can both read state == DRAFT, both decide, and
        # the last commit wins -- an approve and a reject then resolve
        # to whichever committed last. Same pattern as
        # ``claim_outcome_for_dispatch`` in outcome_dispatch.py.
        outcome = (await uow.session.exec(
            _select(outcome_model).where(
                outcome_model.id == outcome_id,
            ).with_for_update(),
        )).first()
        if outcome is None:
            raise ValueError(f"outcome {outcome_id} not found")

        prior_state = outcome.state or OUTCOME_STATE_DRAFT
        investigation_id = outcome.investigation_id
        proposing_branch_id = outcome.branch_id

        # Tally votes.
        reviews = (await uow.session.exec(
            _select(outcome_review_model).where(
                outcome_review_model.outcome_id == outcome_id,
            ).with_for_update(),
        )).all()
        approve_count = sum(1 for r in reviews if r.vote == VOTE_APPROVE)
        reject_count = sum(1 for r in reviews if r.vote == VOTE_REJECT)
        request_edit_count = sum(
            1 for r in reviews if r.vote == VOTE_REQUEST_EDIT
        )
        abstain_count = sum(1 for r in reviews if r.vote == VOTE_ABSTAIN)
        not_ready_count = sum(1 for r in reviews if r.vote == VOTE_NOT_READY)
        # ``total_recorded`` = every persisted response from a
        # non-proposing sibling. Used below to distinguish the
        # all-siblings-said-not_ready case from the truly-no-voters
        # fallback so the operator-hold banner does not fire when the
        # panel is actively signaling "pending evidence".
        total_recorded = (
            approve_count + reject_count + request_edit_count
            + abstain_count + not_ready_count
        )

        # Count siblings that exist to review (any non-proposing branch
        # in the same investigation). Closed branches still count as
        # eligible reviewers -- they could have voted before closing --
        # but we don't expect new votes from them.
        siblings = (await uow.session.exec(
            _select(branch_model).where(
                branch_model.investigation_id == investigation_id,
                branch_model.id != proposing_branch_id,
            ).with_for_update(),
        )).all()
        non_proposing_count = len(siblings)
        quorum_k = compute_quorum(non_proposing_count)
        # ACTIVE siblings are the only ones the halt loop touches. The
        # ``PAUSED`` filter below is defensive -- PAUSED is already not
        # in ACTIVE, but if someone broadens this filter later the halt
        # guard at the per-sibling loop will still skip them.
        active_siblings = [
            b for b in siblings if b.status == BranchStatus.ACTIVE.value
        ]
        # fix §78 -- count PAUSED siblings as "potentially voting once
        # resumed". The no-active-voters auto-approve must NOT fire
        # when there are PAUSED siblings that could vote later; treating
        # them as dead voters would let the operator's pause survive a
        # silent auto-approval and a phantom resume on a terminal
        # investigation.
        paused_siblings_count = sum(
            1 for b in siblings if b.status == BranchStatus.PAUSED.value
        )

        new_state = prior_state
        transition_reason = ""

        # If the gate is a no-op (no siblings, K=0) and state is still
        # draft, auto-approve. The dispatcher would otherwise refuse a
        # legitimately complete single-branch investigation.
        if (
            prior_state in _REVIEWABLE_STATES
            and quorum_k == 0
        ):
            new_state = OUTCOME_STATE_APPROVED
            transition_reason = "auto_approved_no_siblings"

        # A reconciler reopens a held statement when a voter becomes active.
        # A subsequent approval or veto below can settle it in the same pass.
        if prior_state == OUTCOME_STATE_HELD and active_siblings:
            new_state = OUTCOME_STATE_DRAFT
            transition_reason = "review_reopened_active_voters"

        # No active voter is a durable HOLD, not an invisible draft subtype.
        # Paused panels also enter HELD: pause prevents new LLM work, but the
        # worklist and any existing votes remain reviewable and reconcilable.
        if (
            prior_state in _REVIEWABLE_STATES
            and quorum_k > 0
            and not active_siblings
            and (approve_count + reject_count) < quorum_k
        ):
            new_state = OUTCOME_STATE_HELD
            if paused_siblings_count:
                transition_reason = (
                    f"paused_review_pending_approve={approve_count}_"
                    f"reject={reject_count}_paused={paused_siblings_count}_"
                    f"k={quorum_k}"
                )
            elif total_recorded >= 1 and not_ready_count == total_recorded:
                transition_reason = (
                    f"blocked_pending_evidence_"
                    f"not_ready={not_ready_count}_k={quorum_k}"
                )
            else:
                transition_reason = (
                    f"held_for_operator_no_active_voters_"
                    f"approve={approve_count}_reject={reject_count}_"
                    f"abstain={abstain_count}_not_ready={not_ready_count}_"
                    f"k={quorum_k}"
                )

        # Reject veto: requires ``veto_k`` concurring rejects before the
        # state flips. Evaluated BEFORE the approve branch so a quorum
        # tied at approve=K and reject=veto_k still resolves to
        # rejected (chorus-kill beats a chorus-ship). Rejects short of
        # veto_k stay advisory -- the vote row exists, the proposing
        # branch sees it in its prompt, but the dispatcher is not
        # blocked.
        if (
            prior_state in _REVIEWABLE_STATES
            and reject_count >= veto_k
        ):
            new_state = OUTCOME_STATE_REJECTED
            transition_reason = _veto_reason(reject_count, veto_k)

        elif (
            prior_state in _REVIEWABLE_STATES
            and approve_count >= quorum_k
        ):
            new_state = OUTCOME_STATE_APPROVED
            transition_reason = (
                f"approved_{approve_count}_of_{quorum_k}_required"
            )

        transition_occurred = new_state != prior_state
        if transition_occurred:
            # fix §20 -- route the state write through set_outcome_state
            # so the audit trail (AuditEventRecord) captures the
            # prior->new flip alongside the quorum derivation reason.
            set_outcome_state(
                uow,
                outcome,
                new_state,
                reason=transition_reason,
                audit_stage=audit_stage,
            )
            # Sibling halt on approval. Closed (=ABANDONED) so the
            # branch stops being re-enqueued and the UI shows it as
            # done rather than perpetually active.
            if new_state == OUTCOME_STATE_APPROVED:
                for sibling in active_siblings:
                    # fix §78 -- defensive guard: skip PAUSED branches
                    # should they ever appear in active_siblings (the filter
                    # above currently excludes them, but a future change
                    # could broaden it). Operator-paused branches must
                    # NOT be flipped to ABANDONED here -- the pause is
                    # the operator's explicit hold; halting via ABANDONED
                    # would lose that semantic and prevent resume.
                    if sibling.status == BranchStatus.PAUSED.value:
                        continue
                    sibling.status = BranchStatus.ABANDONED.value
                    sibling.closed_reason = (
                        f"sibling_outcome_approved:{outcome_id}"
                    )
                    sibling.closed_at = utc_now()
                    uow.session.add(sibling)
                _log.info(
                    "outcome_review HALT_SIBLINGS outcome=%s "
                    "halted_count=%d",
                    outcome_id, len(active_siblings),
                )
            await uow.commit()
            _log.info(
                "outcome_review STATE %s -> %s outcome=%s reason=%s "
                "approve=%d reject=%d k=%d siblings=%d",
                prior_state, new_state, outcome_id, transition_reason,
                approve_count, reject_count, quorum_k, non_proposing_count,
            )

    return QuorumOutcome(
        outcome_id=outcome_id,
        new_state=new_state,
        approve_count=approve_count,
        reject_count=reject_count,
        request_edit_count=request_edit_count,
        abstain_count=abstain_count,
        not_ready_count=not_ready_count,
        quorum_k=quorum_k,
        siblings_active=len(active_siblings),
        transition_occurred=transition_occurred,
        transition_reason=transition_reason,
    )


async def post_draft_review_request(
    *,
    investigation_id: str,
    outcome_id: str,
    proposing_branch_id: str,
    proposing_persona: str,
    outcome_kind: str,
    confidence: str,
    payload_summary: str,
    message_model: Any,
) -> str:
    """Post a system-authored message that tells every sibling there's
    a draft outcome up for review.

    Lands at OPERATOR position on the next prompt for every branch
    (same shape auto_steering uses). The message text spells out
    exactly how to respond: call the ``submit_outcome_review`` action
    with vote and rationale.

    Idempotent: if a review-request message for the same outcome was
    already posted, this is a no-op and returns the existing message
    id. Without this guard, every re-entry of the ``investigation_emit``
    state (e.g. after a sibling vote, after a workflow restart, after
    operator pause/resume) re-posts the same notice, producing the spam
    pattern operators have reported.
    """
    auto_steering_key = f"draft_review_request:{outcome_id}"
    text = (
        f"*** DRAFT OUTCOME UP FOR REVIEW ***\n"
        f"\n"
        f"{proposing_persona} (branch {proposing_branch_id[:8]}) submitted "
        f"a {outcome_kind} outcome for review with confidence={confidence}.\n"
        f"\n"
        f"Outcome id: {outcome_id}\n"
        f"\n"
        f"Summary:\n{payload_summary}\n"
        f"\n"
        f"This outcome will NOT dispatch until siblings corroborate it. "
        f"Your next turn MUST be a submit_outcome_review action with one "
        f"of these votes:\n"
        f"  - approve       -- you have independently verified the claims "
        f"and they hold.\n"
        f"  - reject        -- at least one claim is wrong (file path, "
        f"line number, semantics). One reject vetoes the whole outcome.\n"
        f"  - request_edit  -- claims are mostly right but need correction. "
        f"Include suggested_edits with specific changes.\n"
        f"  - abstain       -- you have not investigated this code path "
        f"and cannot judge.\n"
        f"\n"
        f"DO NOT keep generating new hypotheses while a draft is up -- "
        f"review the existing one. The submit_outcome_review action "
        f"requires you to GROUND every claim against actual source via "
        f"audit_mcp.read_lines / read_function before you can approve. "
        f"If you cannot ground a claim, vote reject or abstain."
    )
    # fix §248 -- exact-key dedup via the indexed ``auto_steering_key``
    # column added by migration 063 (originally for auto_steering, but
    # the column is generic -- it's the canonical "system-authored
    # message dedup sentinel"). No new migration needed.
    #
    # Why no separate ``dedup_key`` column: 063 already provides the
    # exact shape we need -- VARCHAR(128) NULL with a partial UNIQUE
    # index on (investigation_id, auto_steering_key) WHERE NOT NULL,
    # and a composite index for the read path. Adding a parallel
    # ``dedup_key`` column would duplicate schema for the same purpose;
    # we reuse the existing column and document the name as historical.
    #
    # Atomicity: we fire the INSERT first and rely on the UNIQUE
    # constraint for racing concurrent callers (same pattern auto_steering
    # uses, see fix §338). If two parallel re-entries of investigation_emit
    # both miss the read check, the second INSERT raises IntegrityError;
    # we look up the surviving row and return its id. No SELECT FOR
    # UPDATE needed because the unique constraint provides the
    # serialization point at write time.
    async with UnitOfWork() as uow:
        # Idempotency: skip if a request for the same outcome already exists.
        existing = (await uow.session.exec(
            _select(message_model)
            .where(
                message_model.investigation_id == investigation_id,
            )
            .where(
                message_model.auto_steering_key == auto_steering_key,
            )
            .limit(1),
        )).first()
        if existing is not None:
            return existing.id

        msg = message_model(
            investigation_id=investigation_id,
            branch_id=proposing_branch_id,
            # fix §250 -- system-authored. Previously OPERATOR (the only
            # broadcast-tagged kind). The researcher-agent broadcast
            # filter expanded to {OPERATOR, SYSTEM} so siblings still see
            # this message; SenderKind enum + the filter update ship
            # together in this commit.
            sender_kind=SenderKind.SYSTEM.value,
            sender_id="outcome_review",
            payload_kind=PayloadKind.TEXT.value,
            payload_json=json.dumps({
                "text": text,
                "auto_steering_key": auto_steering_key,
                "outcome_id": outcome_id,
            }),
            operator_intent=OperatorIntent.STEERING.value,
            # fix §248 -- populate the indexed dedup column so the
            # UNIQUE constraint catches concurrent re-entry races.
            auto_steering_key=auto_steering_key,
            created_at=utc_now(),
        )
        uow.session.add(msg)
        # fix §251 -- ``uow.commit()`` is the canonical UnitOfWork API:
        # ``platform/uow.py`` defines it as a thin wrapper around
        # ``self.session.commit()``. Both call shapes commit the
        # currently-open transaction, but ``uow.commit()`` is preferred
        # so the UoW remains the single coordination point if it ever
        # grows additional hooks (audit, team-context flush, etc.).
        try:
            await uow.commit()
        except IntegrityError:
            # fix §248 -- race window between the read check and the
            # write: a concurrent re-entry inserted the same key
            # first. Roll back the failed insert (auto on session
            # exit) and look up the surviving row in a fresh UoW.
            await uow.rollback()
            _log.info(
                "outcome_review.post_draft_review_request race-deduped "
                "inv=%s outcome=%s key=%s",
                investigation_id, outcome_id, auto_steering_key,
            )
            async with UnitOfWork() as lookup:
                surviving = (await lookup.session.exec(
                    _select(message_model)
                    .where(
                        message_model.investigation_id
                        == investigation_id,
                    )
                    .where(
                        message_model.auto_steering_key
                        == auto_steering_key,
                    )
                    .limit(1),
                )).first()
                if surviving is None:
                    # Unique-violation but no surviving row? DB is in
                    # an unexpected state; surface loudly.
                    raise
                return surviving.id
        await uow.session.refresh(msg)
        return msg.id


async def reconcile_outcome_review_worklist(
    investigation_id: str,
    *,
    outcome_model: Any,
    branch_model: Any,
    outcome_review_model: Any,
    message_model: Any,
    veto_k: int,
    audit_stage: str,
    dispatch_outcome: Callable[[str], Awaitable[Any]] | None = None,
) -> dict[str, int]:
    """Re-evaluate every visible draft/held statement on an investigation.

    This is the consumer for projected discoveries as well as canonical
    submissions. Review notices use their existing investigation-scoped
    idempotency key, so repeated sweeps do not spam messages. Existing votes
    can move HELD rows to APPROVED/REJECTED; newly active voters reopen HELD
    rows to DRAFT. A module-supplied dispatcher ships newly approved rows.

    No LLM is called here. Consequently the reconciler is safe while an
    investigation is paused, and deterministic terminalization can proceed
    without violating the operator's token-spend stop.
    """
    summary = {
        "scanned": 0,
        "evaluated": 0,
        "approved": 0,
        "rejected": 0,
        "held": 0,
        "dispatched": 0,
        "failed": 0,
    }
    async with UnitOfWork() as uow:
        rows = (await uow.session.exec(
            _select(outcome_model)
            .where(outcome_model.investigation_id == investigation_id)
            .where(outcome_model.superseded_at.is_(None))
            .where(outcome_model.state.in_(tuple(_REVIEWABLE_STATES)))
            .order_by(outcome_model.created_at.asc())
        )).all()
        worklist = [(str(row.id), str(row.branch_id)) for row in rows]

    for outcome_id, proposing_branch_id in worklist:
        summary["scanned"] += 1
        try:
            async with UnitOfWork() as uow:
                outcome = (await uow.session.exec(
                    _select(outcome_model).where(outcome_model.id == outcome_id)
                )).first()
                proposer = (await uow.session.exec(
                    _select(branch_model).where(branch_model.id == proposing_branch_id)
                )).first()
            if outcome is None or proposer is None:
                summary["failed"] += 1
                continue
            await post_draft_review_request(
                investigation_id=investigation_id,
                outcome_id=outcome_id,
                proposing_branch_id=proposing_branch_id,
                proposing_persona=proposer.persona_voice or "unknown",
                outcome_kind=outcome.outcome_kind,
                confidence=outcome.confidence,
                payload_summary=summarize_outcome_for_review(outcome.payload_json),
                message_model=message_model,
            )
            verdict = await evaluate_quorum(
                outcome_id,
                outcome_model=outcome_model,
                branch_model=branch_model,
                outcome_review_model=outcome_review_model,
                veto_k=veto_k,
                audit_stage=audit_stage,
            )
            summary["evaluated"] += 1
            if verdict.new_state == OUTCOME_STATE_APPROVED:
                summary["approved"] += 1
                if dispatch_outcome is not None:
                    await dispatch_outcome(outcome_id)
                    summary["dispatched"] += 1
            elif verdict.new_state == OUTCOME_STATE_REJECTED:
                summary["rejected"] += 1
            elif verdict.new_state == OUTCOME_STATE_HELD:
                summary["held"] += 1
        except (
            SQLAlchemyError, OSError, RuntimeError, ValueError, TypeError,
            TimeoutError,
        ) as exc:
            summary["failed"] += 1
            _log.warning(
                "outcome_review reconcile failed inv=%s outcome=%s err=%s",
                investigation_id, outcome_id, exc, exc_info=True,
            )
    return summary
