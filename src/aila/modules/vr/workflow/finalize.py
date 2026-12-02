"""Phase C (cutover): single ``investigation_finalize`` chokepoint.

The previous topology spread investigation finalization across four
race-prone paths:

  1. ``investigation_emit._maybe_trigger_synthesis`` fired ``all_outcomes``
     when every active branch had a terminal outcome.
  2. ``parent_reconciler._synthesize_no_finding_outcomes`` fired
     ``all_terminal_no_outcome`` (orphan close via audit_memo).
  3. ``parent_reconciler._close_rejected_outcomes`` fired
     ``rejected_quorum`` (primary REJECTED + quorum siblings agreed).
  4. ``investigation_reaper.sweep_cap_exceeded_investigations`` fired
     ``wall_clock_idle_grace`` (cap exceeded AND no recent branch
     activity).

Each path had its own broad-except wrapper, its own race window with
``investigation_emit``, and its own log format. An investigation that
silently slipped between paths could stay RUNNING for hours.

This module consolidates the trigger detection into ONE function with
a deterministic picker. The existing primitives (synthesis_agent,
outcome_dispatcher, arq_purge, the audit_memo writer) are reused via
delegation -- finalize does NOT reimplement domain logic. It is the
chokepoint that decides which existing primitive fires.

Trigger priority (first match wins):

    1. all_outcomes              -- fire synthesis
    2. rejected_quorum           -- fire close-rejected
    3. wall_clock_idle_grace     -- fire cap-exceeded
    4. all_terminal_no_outcome   -- fire synthesize-no-finding (orphan)

A fifth ``no_trigger`` outcome means "investigation is healthy and
still running"; the caller takes no action.

Two entry points expose the same primitive:

* :func:`finalize_investigation` -- called per-investigation, returns
  a structured :class:`FinalizeResult`. Used by ``investigation_emit``
  at cap-boundary and by the cron sweep below.
* :func:`sweep_finalizable_investigations` -- cron entry point. Walks
  RUNNING and PAUSED investigations and calls :func:`finalize_investigation`
  on each. Paused rows permit deterministic review/terminal settlement but
  never reserve synthesis LLM work. Registered via the generic
  :mod:`aila.platform.tasks.sweeps` registry.
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from typing import Any

import httpx
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import select

from aila.modules.vr._task_queue import default_task_queue
from aila.modules.vr.contracts import BranchStatus, InvestigationStatus
from aila.modules.vr.db_models import (
    VRInvestigationBranchRecord,
    VRInvestigationMessageRecord,
    VRInvestigationOutcomeRecord,
    VRInvestigationOutcomeReviewRecord,
    VRInvestigationRecord,
)
from aila.modules.vr.services.investigation_finalizers import (
    close_rejected_for_investigation,
    synthesize_no_finding_for_investigation,
)
from aila.modules.vr.services.investigation_reaper import (
    evaluate_cap_for_investigation,
)
from aila.platform.agents.synthesis_runner import (
    MAX_SYNTHESIS_ATTEMPTS,
    reserve_synthesis_attempt,
    synthesis_attempt_count,
)
from aila.platform.config_base import ModuleConfigReader
from aila.platform.contracts import utc_now
from aila.platform.services.branch_cleanup import close_orphan_branches_on_terminal
from aila.platform.services.factory import ServiceFactory
from aila.platform.services.investigation_caps import evaluate_investigation_caps
from aila.platform.services.outcome_review import (
    OUTCOME_STATE_APPROVED,
    OUTCOME_STATE_DISPATCHED,
    OUTCOME_STATE_REJECTED,
    VOTE_REJECT,
    compute_quorum,
    reconcile_outcome_review_worklist,
)
from aila.platform.uow import UnitOfWork

_log = logging.getLogger(__name__)
_cfg = ModuleConfigReader("vr")

__all__ = [
    "FinalizeResult",
    "FinalizeTrigger",
    "finalize_investigation",
    "sweep_finalizable_investigations",
]


# ----------------------------------------------------------------------
# Result + trigger taxonomy
# ----------------------------------------------------------------------


# Trigger names ARE operator-facing -- they appear in log lines and on the
# investigation's ``audit_memo`` outcome. Treat them as a stable enum
# rather than free-form strings.
class FinalizeTrigger:
    NO_TRIGGER: str = "no_trigger"
    ALL_OUTCOMES: str = "all_outcomes"
    REJECTED_QUORUM: str = "rejected_quorum"
    WALL_CLOCK_IDLE_GRACE: str = "wall_clock_idle_grace"
    ALL_TERMINAL_NO_OUTCOME: str = "all_terminal_no_outcome"
    NOT_RUNNING: str = "not_running"  # operator paused / already complete


@dataclass(slots=True, frozen=True)
class FinalizeResult:
    """Structured result of a single :func:`finalize_investigation` call.

    ``trigger`` is one of the :class:`FinalizeTrigger` constants. When
    no trigger fires (``NO_TRIGGER`` / ``NOT_RUNNING``) the caller takes
    no further action.

    ``action_taken`` describes the primitive that ran, e.g.
    ``"synthesis_enqueued:task_id=…"`` or
    ``"wall_clock_cap_exceeded:halted_branches=N"``. Empty when no
    action was taken.

    ``inv_id`` echoes the investigation id for log-correlation.
    """

    inv_id: str
    trigger: str
    action_taken: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "inv_id": self.inv_id,
            "trigger": self.trigger,
            "action": self.action_taken,
        }


# ----------------------------------------------------------------------
# Trigger picker (the deterministic part)
# ----------------------------------------------------------------------


def _outcome_payload(row: Any) -> dict[str, Any]:
    outcome_id = str(getattr(row, "id", "") or "<unknown>")
    try:
        payload = json.loads(getattr(row, "payload_json", None) or "{}")
    except (ValueError, TypeError) as exc:
        raise ValueError(
            f"Outcome {outcome_id} has malformed payload_json.",
        ) from exc
    if not isinstance(payload, dict):
        raise ValueError(
            f"Outcome {outcome_id} payload_json must contain a JSON object.",
        )
    return payload


def _eligible_terminal_statement(row: Any) -> bool:
    """Return whether a row is a real settled statement, not a projection.

    Approved/dispatched rows are eligible directly. Rejected rows remain
    eligible only when they carry a canonical contribution, explicit repeated
    negative settlement, or cited evidence; this preserves D295's negative
    contribution semantics without allowing empty rejected/projection rows to
    satisfy finalization.
    """
    if str(getattr(row, "id", "") or "").startswith("ledger-discovery-"):
        return False
    if getattr(row, "superseded_at", None) is not None:
        return False
    state = getattr(row, "state", None)
    if state in (OUTCOME_STATE_APPROVED, OUTCOME_STATE_DISPATCHED):
        return True
    if state != OUTCOME_STATE_REJECTED:
        return False
    payload = _outcome_payload(row)
    try:
        evidence = json.loads(getattr(row, "evidence_refs_json", None) or "[]")
    except (ValueError, TypeError):
        evidence = []
    return bool(
        payload.get("panel_contributions")
        or payload.get("negative_settlement")
        or evidence
    )


async def _reconcile_statement_reviews(investigation_id: str) -> dict[str, int]:
    """Consume canonical and projected draft/held statements without LLM work."""
    async def _dispatch(outcome_id: str) -> None:
        from aila.modules.vr.agents.outcome_dispatcher import OutcomeDispatcher

        dispatcher = OutcomeDispatcher(knowledge=ServiceFactory().knowledge)
        await dispatcher.dispatch(outcome_id)

    return await reconcile_outcome_review_worklist(
        investigation_id,
        outcome_model=VRInvestigationOutcomeRecord,
        branch_model=VRInvestigationBranchRecord,
        outcome_review_model=VRInvestigationOutcomeReviewRecord,
        message_model=VRInvestigationMessageRecord,
        veto_k=1,
        audit_stage="vr.outcome",
        dispatch_outcome=_dispatch,
    )

async def _detect_trigger(investigation_id: str) -> tuple[str, dict[str, Any]]:
    """Return ``(trigger_name, context)`` for an investigation.

    Single UoW; the four-condition decision tree runs inside it so
    state is consistent. The returned ``context`` carries the data
    handlers need (cap thresholds, idle window, active/terminal counts).
    """
    # Resolve via ConfigRegistry (env -> DB -> schema default). The
    # legacy VR_<KEY> env vars are no longer read here; operators who set
    # them via shell env should switch to the canonical AILA_VR_<KEY>
    # form or set values via PUT /config. See config_helpers.get_int /
    # get_float and VRConfigSchema.
    wallclock_hours = await _cfg.get_float("investigation_wall_clock_hours")
    turn_cap = await _cfg.get_int("investigation_turn_cap")
    message_cap = await _cfg.get_int("investigation_message_cap")
    now = utc_now()

    async with UnitOfWork() as uow:
        inv = (await uow.session.exec(
            select(VRInvestigationRecord)
            .where(VRInvestigationRecord.id == investigation_id)
        )).first()
        if inv is None:
            return (
                FinalizeTrigger.NOT_RUNNING,
                {"reason": "inv_not_found"},
            )
        if inv.status not in (
            InvestigationStatus.RUNNING.value,
            InvestigationStatus.PAUSED.value,
        ):
            return (
                FinalizeTrigger.NOT_RUNNING,
                {"reason": f"inv_status={inv.status}"},
            )

        # Branch counts.
        branch_rows = (await uow.session.exec(
            select(
                VRInvestigationBranchRecord.id,
                VRInvestigationBranchRecord.status,
                VRInvestigationBranchRecord.turn_count,
                VRInvestigationBranchRecord.updated_at,
            )
            .where(
                VRInvestigationBranchRecord.investigation_id == investigation_id,
            )
        )).all()
        active = [b for b in branch_rows if b.status == BranchStatus.ACTIVE.value]
        live = [
            b for b in branch_rows
            if b.status in (BranchStatus.ACTIVE.value, BranchStatus.PAUSED.value)
        ]
        terminal = [b for b in branch_rows if b not in live]

        # Outcomes per active branch -- needed to detect 'all_outcomes'
        # and 'rejected_quorum'.
        outcome_rows = (await uow.session.exec(
            select(
                VRInvestigationOutcomeRecord.id,
                VRInvestigationOutcomeRecord.branch_id,
                VRInvestigationOutcomeRecord.state,
                VRInvestigationOutcomeRecord.outcome_kind,
                VRInvestigationOutcomeRecord.payload_json,
                VRInvestigationOutcomeRecord.evidence_refs_json,
                VRInvestigationOutcomeRecord.superseded_at,
            )
            .where(
                VRInvestigationOutcomeRecord.investigation_id == investigation_id,
                VRInvestigationOutcomeRecord.superseded_at.is_(None),
            )
        )).all()
        eligible_rows = [row for row in outcome_rows if _eligible_terminal_statement(row)]
        outcomes_by_branch: dict[str, list[Any]] = {}
        for outcome in eligible_rows:
            outcomes_by_branch.setdefault(str(outcome.branch_id), []).append(outcome)

        primary = next(
            (row for row in outcome_rows if str(row.id) == str(inv.primary_outcome_id)),
            None,
        ) if inv.primary_outcome_id else None
        canonical = primary or (eligible_rows[0] if eligible_rows else None)
        canonical_payload = _outcome_payload(canonical) if canonical is not None else {}

        # Repeated-negative intake has already settled the primary statement.
        # Reuse the no-outcome closer only to flip status/cascade; its existing
        # primary guard preserves this payload and marker verbatim.
        if canonical_payload.get("negative_settlement"):
            return (
                FinalizeTrigger.ALL_TERMINAL_NO_OUTCOME,
                {"negative_settlement": True, "terminal_branches": len(terminal)},
            )

        # A bounded panel that exhausted its attempts must not be re-enqueued
        # by either emit or the cron sweep. Deterministic no-outcome settlement
        # is the explicit terminal state for this branch of the state machine.
        if (
            "panel_summary" not in canonical_payload
            and synthesis_attempt_count(canonical_payload) >= MAX_SYNTHESIS_ATTEMPTS
        ):
            return (
                FinalizeTrigger.ALL_TERMINAL_NO_OUTCOME,
                {
                    "synthesis_attempts_exhausted": True,
                    "attempts": synthesis_attempt_count(canonical_payload),
                    "terminal_branches": len(terminal),
                },
            )

        # Trigger 1: every active branch has an eligible non-projection
        # terminal statement. Paused investigations reconcile reviews and run
        # deterministic closers, but never reserve a fresh synthesis LLM call.
        coverage_branches = active or terminal
        all_outcomes_ready = bool(
            inv.primary_outcome_id is None
            and coverage_branches
            and all(
                str(branch.id) in outcomes_by_branch
                for branch in coverage_branches
            )
        )
        if all_outcomes_ready:
            if inv.status == InvestigationStatus.PAUSED.value:
                return (
                    FinalizeTrigger.NO_TRIGGER,
                    {"reason": "paused_synthesis_deferred"},
                )
            return (
                FinalizeTrigger.ALL_OUTCOMES,
                {"active_branches": len(coverage_branches), "outcomes": len(eligible_rows)},
            )

        # Trigger 2: resolve the primary by OUTCOME ID and count its actual
        # sibling rejection votes. The old branch_id comparison made this
        # trigger unreachable for ordinary outcome UUIDs.
        if primary is not None and primary.state == OUTCOME_STATE_REJECTED:
            rejected_votes = (await uow.session.exec(
                select(VRInvestigationOutcomeReviewRecord.id).where(
                    VRInvestigationOutcomeReviewRecord.outcome_id == primary.id,
                    VRInvestigationOutcomeReviewRecord.vote == VOTE_REJECT,
                )
            )).all()
            rejected_count = len(rejected_votes)
            quorum_threshold = compute_quorum(max(0, len(branch_rows) - 1))
            if rejected_count >= max(1, quorum_threshold):
                return (
                    FinalizeTrigger.REJECTED_QUORUM,
                    {
                        "primary_outcome_id": str(primary.id),
                        "rejected_votes": rejected_count,
                        "quorum": quorum_threshold,
                    },
                )

        # Trigger 3: one shared cap predicate for turns, messages, absolute
        # lifetime wall clock, and investigation dollar budget.
        decision = await evaluate_investigation_caps(
            uow.session,
            investigation=inv,
            branch_model=VRInvestigationBranchRecord,
            message_model=VRInvestigationMessageRecord,
            turn_cap=turn_cap,
            message_cap=message_cap,
            wallclock_hours=wallclock_hours,
            now=now,
        )
        if decision.breached:
            return (
                FinalizeTrigger.WALL_CLOCK_IDLE_GRACE,
                {
                    "trigger_subkind": decision.reason,
                    "total_turns": decision.total_turns,
                    "total_messages": decision.total_messages,
                    "elapsed_hours": decision.age_hours,
                    "cap_hours": wallclock_hours,
                },
            )

        # Trigger 4: all branches terminal and no real settled statement.
        # Projection-only, draft-only, and held-only investigations must never
        # be converted into a clean no-finding merely because they have rows.
        if (
            inv.primary_outcome_id is None
            and not live
            and terminal
            and not eligible_rows
        ):
            return (
                FinalizeTrigger.ALL_TERMINAL_NO_OUTCOME,
                {"terminal_branches": len(terminal)},
            )

        return (FinalizeTrigger.NO_TRIGGER, {})


# ----------------------------------------------------------------------
# Trigger handlers (delegate to existing primitives)
# ----------------------------------------------------------------------


async def _handle_all_outcomes(
    investigation_id: str,
    context: dict[str, Any],
) -> str:
    """Delegate to the existing synthesis path.

    ``investigation_emit._maybe_trigger_synthesis`` already enqueues a
    ``run_vr_synthesis`` task when every active branch has produced an
    outcome. We call the same enqueue here so finalize and the emit
    path produce identical behavior.
    """
    from .task import run_vr_synthesis

    reservation = await reserve_synthesis_attempt(
        investigation_id,
        investigation_model=VRInvestigationRecord,
        outcome_model=VRInvestigationOutcomeRecord,
    )
    if not reservation.get("allowed"):
        if reservation.get("exhausted"):
            exhausted_context = dict(context)
            exhausted_context["synthesis_attempts_exhausted"] = True
            return await _handle_all_terminal_no_outcome(
                investigation_id, exhausted_context,
            )
        return f"synthesis_disarmed:{reservation.get('reason')}"

    task_queue = default_task_queue()
    await task_queue.submit(
        track="vr",
        fn=run_vr_synthesis,
        kwargs={"investigation_id": investigation_id},
        user_id="system",
        group_id="vr_finalize",
        team_id=None,
    )
    return (
        f"synthesis_enqueued:branches={context.get('active_branches')}:"
        f"attempt={reservation.get('count')}/{MAX_SYNTHESIS_ATTEMPTS}"
    )


async def _handle_rejected_quorum(
    investigation_id: str,
    context: dict[str, Any],
) -> str:
    """Delegate to the per-id rejected-quorum closer.

    Implementation in
    :mod:`vr.services.investigation_finalizers` (canonical API surface);
    the underlying body lives in ``parent_reconciler._close_rejected_outcomes``
    until the next refactor moves it physically.
    """
    closed = await close_rejected_for_investigation(investigation_id)
    return (
        f"rejected_close:closed={closed} "
        f"votes={context.get('rejected_votes')}"
    )


async def _handle_wall_clock_idle_grace(
    investigation_id: str,
    context: dict[str, Any],
) -> str:
    """Delegate to the per-id cap-exceeded helper.

    Phase C extraction:
    :func:`investigation_reaper.evaluate_cap_for_investigation` runs the
    same decision tree as ``sweep_cap_exceeded_investigations`` but
    scoped to one inv id, so finalize doesn't pay the O(N) sweep cost
    when triggered per-investigation.
    """
    reason = await evaluate_cap_for_investigation(investigation_id)
    if reason is None:
        return (
            f"cap_eval_no_breach:subkind={context.get('trigger_subkind', 'wall_clock')}"
        )
    return (
        f"cap_exceeded:reason={reason} "
        f"subkind={context.get('trigger_subkind', 'wall_clock')}"
    )


async def _handle_all_terminal_no_outcome(
    investigation_id: str,
    context: dict[str, Any],
) -> str:
    """Delegate to the per-id orphan synthesizer.

    Implementation in :mod:`vr.services.investigation_finalizers`; the
    underlying body lives in
    ``parent_reconciler._synthesize_no_finding_outcomes`` until the next
    refactor moves it physically.
    """
    if context.get("synthesis_attempts_exhausted") or context.get("negative_settlement"):
        reason = (
            "synthesis_attempts_exhausted"
            if context.get("synthesis_attempts_exhausted")
            else "repeated_negative_settlement"
        )
        async with UnitOfWork() as uow:
            await close_orphan_branches_on_terminal(
                uow,
                investigation_id,
                branch_table=VRInvestigationBranchRecord.__tablename__,
                reason=reason,
                now=utc_now(),
            )
            await uow.commit()
    wrote = await synthesize_no_finding_for_investigation(investigation_id)
    return f"audit_memo_synthesized:wrote={wrote}"


_HANDLERS: dict[str, Any] = {
    FinalizeTrigger.ALL_OUTCOMES: _handle_all_outcomes,
    FinalizeTrigger.REJECTED_QUORUM: _handle_rejected_quorum,
    FinalizeTrigger.WALL_CLOCK_IDLE_GRACE: _handle_wall_clock_idle_grace,
    FinalizeTrigger.ALL_TERMINAL_NO_OUTCOME: _handle_all_terminal_no_outcome,
}


# ----------------------------------------------------------------------
# Public API
# ----------------------------------------------------------------------


async def finalize_investigation(investigation_id: str) -> FinalizeResult:
    """Detect the trigger condition for ``investigation_id`` and apply it.

    Returns a :class:`FinalizeResult` describing the trigger and the
    action taken. Idempotent: when no trigger fires (most ticks for a
    healthy running investigation), returns ``trigger=no_trigger`` and
    takes no action.

    Errors during handler invocation propagate to the caller -- the
    cron sweep wrapper logs and continues, but per-investigation
    callers (``investigation_emit``) may want to react.
    """
    review_summary = await _reconcile_statement_reviews(investigation_id)
    trigger, context = await _detect_trigger(investigation_id)
    if trigger in (FinalizeTrigger.NO_TRIGGER, FinalizeTrigger.NOT_RUNNING):
        action = ""
        if any(review_summary.get(key, 0) for key in ("approved", "rejected", "held")):
            action = f"review_reconciled:{review_summary}"
        return FinalizeResult(
            inv_id=investigation_id,
            trigger=trigger,
            action_taken=action,
        )

    handler = _HANDLERS[trigger]
    try:
        action = await handler(investigation_id, context)
    except (SQLAlchemyError, OSError, RuntimeError, ValueError, TypeError, TimeoutError, httpx.HTTPError) as exc:
        _log.warning(
            "finalize_investigation HANDLER_FAILED inv=%s trigger=%s err=%s",
            investigation_id, trigger, exc,
            exc_info=True,
        )
        action = f"handler_failed:{type(exc).__name__}:{exc}"

    _log.info(
        "finalize_investigation inv=%s trigger=%s action=%s context=%s",
        investigation_id, trigger, action, context,
    )
    return FinalizeResult(
        inv_id=investigation_id,
        trigger=trigger,
        action_taken=action,
    )


async def sweep_finalizable_investigations() -> dict[str, int]:
    """Walk RUNNING/PAUSED investigations and apply finalization per row.

    Registered as the ``vr.finalize`` sweep via the generic platform
    sweep registry. Replaces the prior 3-sweep pattern
    (``vr.investigation_reaper`` + ``vr.branch_reaper`` + the synth /
    close helpers inside ``vr.masvs_parent_reconciler``) with a single
    chokepoint.

    Returns ``{"finalized": N, "by_trigger": {...counts...}}``.
    """
    summary = {"finalized": 0}
    by_trigger: dict[str, int] = {}

    async with UnitOfWork() as uow:
        running_rows = (await uow.session.exec(
            select(VRInvestigationRecord.id)
            .where(
                VRInvestigationRecord.status.in_((
                    InvestigationStatus.RUNNING.value,
                    InvestigationStatus.PAUSED.value,
                )),
            )
        )).all()
        running_ids = [str(r) for r in running_rows]

    for inv_id in running_ids:
        try:
            result = await finalize_investigation(inv_id)
        except (SQLAlchemyError, OSError, RuntimeError, ValueError, TypeError, TimeoutError, httpx.HTTPError) as exc:
            # fix §350 -- surface traceback so a recurring per-inv
            # finalize failure (handler crash, DB unreachable) is
            # debuggable from the cron log alone.
            _log.warning(
                "sweep_finalizable_investigations: finalize failed inv=%s err=%s",
                inv_id, exc,
                exc_info=True,
            )
            by_trigger["error"] = by_trigger.get("error", 0) + 1
            continue
        if result.trigger in (
            FinalizeTrigger.NO_TRIGGER,
            FinalizeTrigger.NOT_RUNNING,
        ):
            continue
        summary["finalized"] += 1
        by_trigger[result.trigger] = by_trigger.get(result.trigger, 0) + 1

    if summary["finalized"]:
        _log.info(
            "sweep_finalizable_investigations: finalized=%d by_trigger=%s",
            summary["finalized"], by_trigger,
        )
    return {"finalized": summary["finalized"], **by_trigger}
