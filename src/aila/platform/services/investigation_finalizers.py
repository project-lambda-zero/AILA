"""Generic investigation finalizers -- implementation site.

Three helpers that handle generic investigation finalization
(rejected-quorum close, orphan no-finding synthesis, stale-branch
abandonment). Generic over the caller module's ORM record models,
the concrete raw table names touched by the raw-SQL INSERT + orphan
branch UPDATE, and the concrete outcome_kind + payload shape a
module wants written for the "every-terminal-branch, no outcome"
orphan case (VR writes an ``audit_memo``; malware writes a
``stalled_report``).

Two surface layers:

* **Sweep impls** (:func:`close_rejected_outcomes`,
  :func:`synthesize_no_finding_outcomes`,
  :func:`abandon_stale_branches_impl`) take a caller-supplied
  :class:`UnitOfWork`. Used by the cron sweep so the whole batch
  runs in one transaction.

* **Per-id wrappers** (:func:`close_rejected_for_investigation`,
  :func:`synthesize_no_finding_for_investigation`,
  :func:`abandon_stale_branches`) open their own
  :class:`UnitOfWork` and pass ``only_id=...`` where supported.
  Used by the finalize chokepoint so a per-investigation
  invocation is O(1) instead of an O(N) sweep scan.

Module binding contract: each module's
``services/investigation_finalizers.py`` wraps every callable here
in a module-level :func:`functools.partial` that pre-binds the
module's record models, the raw table names, the module's
``no_finding_outcome_kind``, the module-specific
``build_no_finding_payload`` callable, and the module's
``get_int`` config helper. Callers keep the same import site and
call-signature they have today.

Zero-turn guard (operator rule): investigations where every branch
reached terminal without completing a single reasoning turn never
actually ran -- they are LLM-outage / dispatch-crash / immediate
abandonment fallout, not a "we audited and found nothing" result.
The synthesizer marks them ``FAILED`` (retryable via reopen /
re-enqueue) instead of writing a hollow no-finding outcome that
reads as a clean completion. This guard is the platform default so
every module gets it.
"""
from __future__ import annotations

import json as _json
import logging
import uuid as _uuid
from collections.abc import Awaitable, Callable
from datetime import timedelta
from typing import Any

from sqlalchemy import Integer, func, text, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.sql.functions import coalesce
from sqlmodel import select

from aila.platform.contracts import utc_now
from aila.platform.contracts.enums import BranchStatus, InvestigationStatus
from aila.platform.llm.client import is_llm_recently_unhealthy
from aila.platform.services.branch_cleanup import (
    close_orphan_branches_on_terminal,
)
from aila.platform.services.resilience import (
    InfraDeathClassifier,
    get_default_resilience_layer,
)
from aila.platform.tasks.liveness import live_investigation_ids
from aila.platform.uow import UnitOfWork

# Module-level singleton -- the classifier is stateless. Sourced from the
# ResilienceLayer facade (RFC-07 acceptance bullet 2) so a future policy
# tweak (e.g. widening the retryable-infra set on the layer) reaches this
# finalizer without every consumer building its own classifier instance.
_INFRA_DEATH_CLASSIFIER: InfraDeathClassifier = (
    get_default_resilience_layer().classifier
)

_log = logging.getLogger(__name__)

# Pause blocks new agent/LLM work, not deterministic review settlement or
# terminal cascades based on rows already persisted.
_FINALIZABLE_INVESTIGATION_STATUSES = (
    InvestigationStatus.RUNNING.value,
    InvestigationStatus.PAUSED.value,
)

__all__ = [
    "abandon_stale_branches",
    "abandon_stale_branches_impl",
    "close_rejected_for_investigation",
    "close_rejected_outcomes",
    "synthesize_no_finding_for_investigation",
    "synthesize_no_finding_outcomes",
]


# ─────────────────────────────────────────────────────────────────
# Sweep impls (caller supplies UoW; cron uses one UoW per tick)
# ─────────────────────────────────────────────────────────────────


async def synthesize_no_finding_outcomes(
    uow: UnitOfWork,
    *,
    investigation_model: type,
    branch_model: type,
    branch_table: str,
    outcome_table: str,
    no_finding_outcome_kind: str,
    build_no_finding_payload: Callable[..., dict[str, Any]],
    only_id: str | None = None,
    orphan_terminal_status: str = InvestigationStatus.FAILED.value,
    get_int: Callable[[str], Awaitable[int]] | None = None,
    get_str: Callable[[str], Awaitable[str]] | None = None,
) -> int:
    """Synthesize a no-finding outcome for orphaned investigations.

    Operator rule: EVERY investigation must terminate with an outcome,
    no exceptions. The existing close paths only fire when an outcome
    already exists:

      - ``services/outcome_review.py:auto_approved_no_active_voters``:
        requires primary_outcome in ``draft`` state, gets approved.
      - :func:`close_rejected_outcomes`: requires primary_outcome
        in ``rejected``/``refuted`` state, closes after siblings vote.

    Gap: variant_hunt / audit investigations that never produced any
    outcome at all (agents abandoned without submitting).

    Optional ``only_id`` filters the orphan scan to one investigation.
    The finalize chokepoint passes this so per-id invocations are
    O(1) instead of O(N) scans.

    Two terminal shapes are written for the orphan case:

      - ``total_turns == 0`` -- mark investigation
        ``orphan_terminal_status`` (default ``FAILED``; VR binds
        ``STALLED``) with ``reason='zero_turn_no_progress'`` on the
        branch cleanup. No outcome row is written. When the status is
        ``STALLED`` the row stays resumable: stall_recovery flips it
        back to ``running`` and, finding no active branches, does an
        inv-level submit that re-runs setup and respawns a branch.
      - ``total_turns > 0``  -- write one outcome row using
        ``no_finding_outcome_kind`` + the payload from
        ``build_no_finding_payload``, mark investigation
        ``COMPLETED``, close orphan branches.

    Returns count of investigations resolved this tick.
    """
    # Do not synthesize no-finding outcomes while the LLM is unhealthy.
    # During an outage every branch fails its turn and gets driven
    # terminal with zero real work; synthesizing a no-finding outcome
    # then masks an infra failure as a clean audit. Mirror the guard
    # in :func:`abandon_stale_branches_impl` -- skip this tick and let
    # the branches resume once the LLM recovers.
    if is_llm_recently_unhealthy(600.0):
        _log.info(
            "synthesize_no_finding: skipping (LLM unhealthy within last "
            "10 min -- orphaned branches are outage fallout, not a real "
            "no-finding result)",
        )
        return 0

    inv = investigation_model
    branch = branch_model

    candidate_stmt = (
        select(
            inv.id,
            func.count(branch.id).label("branch_count"),
            func.sum(
                coalesce(
                    (
                        branch.status.in_(
                            (
                                BranchStatus.ABANDONED.value,
                                BranchStatus.COMPLETED.value,
                                BranchStatus.MERGED.value,
                                BranchStatus.PROMOTED.value,
                            ),
                        )
                    ).cast(Integer),
                    0,
                ),
            ).label("terminal_count"),
        )
        .select_from(inv)
        .join(branch, branch.investigation_id == inv.id, isouter=True)
        .where(inv.status.in_(_FINALIZABLE_INVESTIGATION_STATUSES))
        .group_by(inv.id)
    )
    if only_id is not None:
        candidate_stmt = candidate_stmt.where(inv.id == only_id)
    rows = (await uow.session.exec(candidate_stmt)).all()

    orphan_inv_ids: list[str] = []
    for row in rows:
        if not (hasattr(row, "__getitem__") and not isinstance(row, str)):
            continue
        inv_id = str(row[0])
        branch_count = int(row[1] or 0)
        terminal_count = int(row[2] or 0)
        if branch_count == 0:
            continue
        if terminal_count >= branch_count:
            orphan_inv_ids.append(inv_id)

    if not orphan_inv_ids:
        return 0

    now = utc_now()
    now_iso = now.isoformat()
    synthesized = 0

    # F2: resolve reconciler policy once per tick. Defaults preserve the
    # prior behavior (write the no-finding memo at ``approved`` with no
    # minimum-turns floor). Modules opt in by binding ``get_int`` /
    # ``get_str`` config readers; the keys resolve against the module's
    # ConfigRegistry namespace so a PUT /config lands on the next tick.
    no_finding_state = "approved"
    min_turns_before_close = 0
    if get_str is not None:
        raw_state = await get_str("reconciler_no_finding_state")
        if raw_state == "draft":
            no_finding_state = "draft"
    if get_int is not None:
        min_turns_before_close = max(0, await get_int("reconciler_min_turns_before_close"))

    for inv_id in orphan_inv_ids:
        # Issue #202: per-inv savepoint so a single row's failure
        # (constraint violation, transient DB error, concurrent
        # finalize race) isolates to that inv instead of rolling
        # back the whole batch's synthesizations.
        try:
            async with uow.session.begin_nested():
                if await _synthesize_one_no_finding(
                    uow,
                    inv_id=inv_id,
                    investigation_model=inv,
                    branch_model=branch,
                    branch_table=branch_table,
                    outcome_table=outcome_table,
                    no_finding_outcome_kind=no_finding_outcome_kind,
                    build_no_finding_payload=build_no_finding_payload,
                    now=now,
                    now_iso=now_iso,
                    orphan_terminal_status=orphan_terminal_status,
                    no_finding_state=no_finding_state,
                    min_turns_before_close=min_turns_before_close,
                ):
                    synthesized += 1
        except (SQLAlchemyError, RuntimeError) as exc:
            _log.warning(
                "synthesize_no_finding failed inv=%s: %s",
                inv_id, exc, exc_info=True,
            )
        continue

    if synthesized:
        await uow.commit()
        _log.info(
            "synthesized_no_finding_outcomes count=%d (first 5 ids=%s)",
            synthesized,
            ",".join(i[:8] for i in orphan_inv_ids[:5])
            + ("..." if len(orphan_inv_ids) > 5 else ""),
        )
    return synthesized


async def _synthesize_one_no_finding(
    uow: UnitOfWork,
    *,
    inv_id: str,
    investigation_model: type,
    branch_model: type,
    branch_table: str,
    outcome_table: str,
    no_finding_outcome_kind: str,
    build_no_finding_payload: Callable[..., dict[str, Any]],
    now: Any,
    now_iso: str,
    orphan_terminal_status: str = InvestigationStatus.FAILED.value,
    no_finding_state: str = "approved",
    min_turns_before_close: int = 0,
) -> bool:
    """Synthesize a no-finding outcome for one investigation.

    Extracted out of :func:`synthesize_no_finding_outcomes` so the
    per-inv work runs inside a savepoint. Returns ``True`` when the
    investigation reached a terminal state via this call; ``False``
    when a concurrent writer beat us to it or the inv had no
    branches to close.

    Investigation-first lock order (issue #177/#202): the inv row is
    locked BEFORE any branch or outcome write. The lock is also the
    concurrent-finalize guard -- a per-id finalize racing this
    sweep will block on the SELECT FOR UPDATE and then find the
    ``status == RUNNING`` guard fails, so no duplicate outcome is
    written and no branch cascade is double-run.
    """
    inv = investigation_model
    branch = branch_model

    # Lock the investigation row first. If a concurrent writer has
    # already flipped it terminal, skip -- their cascade owns the
    # branches and (if applicable) the outcome.
    locked_inv = (
        await uow.session.exec(
            select(inv)
            .where(inv.id == inv_id)
            .where(inv.status.in_(_FINALIZABLE_INVESTIGATION_STATUSES))
            .with_for_update(),
        )
    ).first()
    if not locked_inv or isinstance(locked_inv, type(None)):
        return False
    inv_row = (
        locked_inv[0]
        if hasattr(locked_inv, "__getitem__") and not isinstance(locked_inv, str)
        else locked_inv
    )
    existing_outcome: str | None = getattr(inv_row, "primary_outcome_id", None)

    if existing_outcome:
        await uow.session.exec(
            update(inv)
            .where(inv.id == inv_id)
            .where(inv.status.in_(_FINALIZABLE_INVESTIGATION_STATUSES))
            .values(
                status=InvestigationStatus.COMPLETED.value,
                stopped_at=now,
                updated_at=now,
            ),
        )
        await close_orphan_branches_on_terminal(
            uow, inv_id, branch_table=branch_table,
            reason="investigation_completed", now=now,
        )
        return True

    branch_rows = (
        await uow.session.exec(
            select(branch.id, branch.persona_voice, branch.turn_count, branch.closed_reason, branch.status)
            .where(branch.investigation_id == inv_id)
            .order_by(branch.turn_count.desc(), branch.created_at.asc()),
        )
    ).all()
    if not branch_rows:
        return False
    unwrapped: list[tuple[str, str, int, str | None, str]] = []
    for br in branch_rows:
        if hasattr(br, "__getitem__") and not isinstance(br, str):
            unwrapped.append(
                (str(br[0]), str(br[1] or "?"), int(br[2] or 0), br[3], str(br[4] or "?")),
            )
    if not unwrapped:
        return False

    proposer_branch_id = unwrapped[0][0]
    total_turns = sum(r[2] for r in unwrapped)
    # A zero-turn investigation never actually ran -- every branch
    # reached terminal without completing a single reasoning turn
    # (LLM outage, dispatch crash, or immediate abandonment). This
    # is a failure, not a "we audited and found nothing" result.
    # Mark it FAILED (retryable via reopen / re-enqueue) instead of
    # synthesizing a hollow no-finding outcome that reads as a
    # clean completion. Platform default so every module gets it.
    if total_turns == 0:
        await uow.session.exec(
            update(inv)
            .where(inv.id == inv_id)
            .where(inv.status.in_(_FINALIZABLE_INVESTIGATION_STATUSES))
            .values(
                status=orphan_terminal_status,
                stopped_at=now,
                updated_at=now,
            ),
        )
        await close_orphan_branches_on_terminal(
            uow, inv_id, branch_table=branch_table,
            reason="zero_turn_no_progress", now=now,
        )
        _log.info(
            "synthesize_no_finding: inv=%s marked %s (0 turns "
            "across %d branches -- never ran, not synthesizing a "
            "no-finding outcome)",
            inv_id, orphan_terminal_status.upper(), len(unwrapped),
        )
        return True

    # RFC-07 first increment: before writing a clean no-finding
    # outcome for a multi-turn investigation, check whether the
    # trailing branch closures look like infra death (LLM outage,
    # stale-branch abandonment, provider transport failure). The
    # outer function already skips the whole tick when the LLM is
    # currently unhealthy; this guard catches the case where the
    # LLM recovered between the last dead turn and this finalizer
    # tick, so is_llm_recently_unhealthy reads healthy but the
    # branches themselves closed on infra signals. Feeding pseudo
    # error-class strings derived from each branch's closed_reason
    # keeps the classifier PURE and testable without a DB.
    recent_turn_errors: list[str] = []
    for (_bid, _persona, _turns, closed_reason, _status) in unwrapped:
        if closed_reason and closed_reason.startswith("stale_no_progress_"):
            recent_turn_errors.append("stale_no_progress")
    llm_unhealthy_at_close = is_llm_recently_unhealthy(600.0)
    verdict = _INFRA_DEATH_CLASSIFIER.classify(
        branch_turn_count=total_turns,
        recent_turn_errors=recent_turn_errors,
        llm_unhealthy_at_close=llm_unhealthy_at_close,
    )
    if verdict == "infra_death":
        await uow.session.exec(
            update(inv)
            .where(inv.id == inv_id)
            .where(inv.status.in_(_FINALIZABLE_INVESTIGATION_STATUSES))
            .values(
                status=orphan_terminal_status,
                stopped_at=now,
                updated_at=now,
            ),
        )
        await close_orphan_branches_on_terminal(
            uow, inv_id, branch_table=branch_table,
            reason="auto_closed_infra", now=now,
        )
        _log.warning(
            "synthesize_no_finding: inv=%s downgraded to %s "
            "(infra_death: %d turns across %d branches; "
            "recent_errors=%s llm_unhealthy=%s -- retryable via "
            "reopen / re-enqueue)",
            inv_id, orphan_terminal_status.upper(), total_turns, len(unwrapped),
            ",".join(recent_turn_errors) or "none",
            llm_unhealthy_at_close,
        )
        return True

    # F2: minimum-turns floor. When configured (> 0), an orphaned
    # investigation where NO branch reached the floor has not done
    # enough work to justify a clean no-finding memo. Route it to the
    # resumable terminal status instead of writing a hollow outcome;
    # stall recovery re-dispatches it. Default 0 keeps prior behavior.
    if min_turns_before_close > 0 and all(
        r[2] < min_turns_before_close for r in unwrapped
    ):
        await uow.session.exec(
            update(inv)
            .where(inv.id == inv_id)
            .where(inv.status.in_(_FINALIZABLE_INVESTIGATION_STATUSES))
            .values(
                status=orphan_terminal_status,
                stopped_at=now,
                updated_at=now,
            ),
        )
        await close_orphan_branches_on_terminal(
            uow, inv_id, branch_table=branch_table,
            reason="below_min_turns_floor", now=now,
        )
        _log.info(
            "synthesize_no_finding: inv=%s marked %s (max branch turns "
            "%d < floor %d across %d branches -- not enough work to "
            "synthesize a no-finding outcome; resumable)",
            inv_id, orphan_terminal_status.upper(),
            max(r[2] for r in unwrapped), min_turns_before_close,
            len(unwrapped),
        )
        return True

    summary_text = (
        "Investigation auto-closed by reconciler: every branch "
        "reached a terminal state without proposing a finding. "
        f"{len(unwrapped)} branches consumed {total_turns} total "
        "turns. Per-branch outcome:"
    )
    per_branch = [
        {
            "persona": p,
            "turns": t,
            "status": s,
            "closed_reason": cr or "n/a",
        }
        for (_bid, p, t, cr, s) in unwrapped
    ]
    payload = build_no_finding_payload(
        summary_text=summary_text,
        per_branch=per_branch,
        total_turns=total_turns,
        now_iso=now_iso,
    )

    outcome_id = str(_uuid.uuid4())
    # Issue #202: ``ON CONFLICT (id) DO NOTHING`` so a duplicate uuid
    # (astronomically unlikely, but the guard costs nothing) is a
    # no-op rather than a savepoint-aborting IntegrityError. The
    # real concurrency guard is the investigation-first
    # SELECT ... FOR UPDATE above, plus the ``WHERE status='running'``
    # filter on the inv UPDATE -- a concurrent per-id finalize that
    # already flipped this inv terminal will find no matching row
    # and this savepoint returns cleanly without touching anything
    # else in the batch.
    await uow.session.exec(
        text(
            f"""
            INSERT INTO {outcome_table} (
                id, investigation_id, branch_id, outcome_kind,
                payload_json, confidence, evidence_refs_json,
                accepted_by_operator, accepted_at,
                dispatch_status, dispatch_target,
                created_at, state
            ) VALUES (
                :id, :inv_id, :branch_id, :kind,
                :payload, :confidence, :evidence,
                false, NULL,
                'skipped', NULL,
                :now, :state
            )
            ON CONFLICT (id) DO NOTHING
            """,
        ),
        params={
            "id": outcome_id,
            "inv_id": inv_id,
            "branch_id": proposer_branch_id,
            "kind": no_finding_outcome_kind,
            "payload": _json.dumps(payload),
            "confidence": "caveated",
            "evidence": "[]",
            "now": now,
            # Clamp to the two valid states; a direct caller passing
            # anything else falls back to the prior ``approved`` shape.
            "state": "draft" if no_finding_state == "draft" else "approved",
        },
    )
    await uow.session.exec(
        update(inv)
        .where(inv.id == inv_id)
        .where(inv.status.in_(_FINALIZABLE_INVESTIGATION_STATUSES))
        .values(
            primary_outcome_id=outcome_id,
            status=InvestigationStatus.COMPLETED.value,
            stopped_at=now,
            updated_at=now,
        ),
    )
    await close_orphan_branches_on_terminal(
        uow, inv_id, branch_table=branch_table,
        reason="investigation_completed", now=now,
    )
    return True


async def close_rejected_outcomes(
    uow: UnitOfWork,
    *,
    investigation_model: type,
    branch_model: type,
    outcome_model: type,
    outcome_review_model: type,
    only_id: str | None = None,
) -> int:
    """Force-close investigations whose primary outcome was REJECTED by quorum.

    Mirror of the ``auto_approved_no_active_voters`` path in
    ``services/outcome_review.py`` but for the rejection direction:
    once ``evaluate_quorum`` flips an outcome ``draft -> rejected``
    (reject_count >= quorum_k), the investigation has no auto-close
    path -- it sits at ``status=running`` waiting for some other branch
    to propose an alternative outcome. In practice the other branches
    are already deep in their own audits and rarely produce a competing
    outcome, so the investigation runs forever.

    Policy: when ``primary_outcome.state in {rejected, refuted}`` AND
    every active non-proposer branch has either voted on the rejected
    outcome OR is itself abandoned/completed, the rejection is
    effectively final. Mark the investigation ``completed`` with
    ``pause_reason='operator'`` (closest valid enum value), abandon any
    remaining active branches with
    ``closed_reason='outcome_rejected_by_quorum'``.

    Optional ``only_id`` filters the candidate scan to one
    investigation.

    Returns the count of investigations closed this tick.
    """
    inv = investigation_model
    out = outcome_model
    branch = branch_model
    review = outcome_review_model

    candidate_stmt = (
        select(inv.id, inv.primary_outcome_id, out.branch_id)
        .join(out, out.id == inv.primary_outcome_id)
        .where(inv.status.in_(_FINALIZABLE_INVESTIGATION_STATUSES))
        .where(out.state.in_(("rejected", "refuted")))
    )
    if only_id is not None:
        candidate_stmt = candidate_stmt.where(inv.id == only_id)
    candidates = (await uow.session.exec(candidate_stmt)).all()
    if not candidates:
        return 0

    outcome_ids = [outcome_id for _, outcome_id, _ in candidates]
    investigation_ids = [inv_id for inv_id, _, _ in candidates]
    voter_rows = (await uow.session.exec(
        select(review.outcome_id, review.reviewer_branch_id)
        .where(review.outcome_id.in_(outcome_ids)),
    )).all()
    voters_by_outcome: dict[str, set[str]] = {}
    for reviewed_outcome_id, reviewer_branch_id in voter_rows:
        if reviewer_branch_id:
            voters_by_outcome.setdefault(str(reviewed_outcome_id), set()).add(
                str(reviewer_branch_id),
            )

    active_rows = (await uow.session.exec(
        select(branch.investigation_id, branch.id)
        .where(branch.investigation_id.in_(investigation_ids))
        .where(branch.status == BranchStatus.ACTIVE.value),
    )).all()
    active_by_investigation: dict[str, set[str]] = {}
    for active_inv_id, active_branch_id in active_rows:
        if active_branch_id:
            active_by_investigation.setdefault(str(active_inv_id), set()).add(
                str(active_branch_id),
            )

    closed = 0
    for inv_id, outcome_id, proposer_branch_id in candidates:
        voted = voters_by_outcome.get(str(outcome_id), set()).copy()
        voted.add(str(proposer_branch_id))
        active_ids = active_by_investigation.get(str(inv_id), set())

        if active_ids - voted:
            continue

        # Issue #202: lock the investigation row BEFORE writing the
        # branch cascade so this path obeys the platform-wide
        # investigation-first lock order (see investigation_reaper.
        # _flip_branches_and_inv_to_completed and
        # services/investigation_lifecycle). Guarding the load with
        # ``status == RUNNING`` also lets a concurrent terminal flip
        # win without this loop clobbering it.
        target_inv = (
            await uow.session.exec(
                select(inv)
                .where(inv.id == inv_id)
                .where(inv.status.in_(_FINALIZABLE_INVESTIGATION_STATUSES))
                .with_for_update(),
            )
        ).first()
        if not target_inv or isinstance(target_inv, type(None)):
            # Another writer already flipped this investigation
            # terminal between the candidate scan and now. Skip;
            # the winner's cascade owns the branches.
            continue
        await uow.session.exec(
            update(branch)
            .where(branch.investigation_id == inv_id)
            .where(branch.status.in_((
                BranchStatus.ACTIVE.value,
                BranchStatus.PAUSED.value,
            )))
            .values(
                status=BranchStatus.ABANDONED.value,
                closed_reason="outcome_rejected_by_quorum",
                closed_at=utc_now(),
                updated_at=utc_now(),
            ),
        )
        t = target_inv[0] if hasattr(target_inv, "__getitem__") and not isinstance(target_inv, str) else target_inv
        t.status = InvestigationStatus.COMPLETED.value
        t.pause_reason = "operator"
        t.stopped_at = utc_now()
        t.updated_at = utc_now()
        uow.session.add(t)
        closed += 1
        _log.info(
            "rejected_outcome_closed inv=%s outcome=%s",
            inv_id, outcome_id,
        )

    if closed:
        await uow.commit()
    return closed


async def abandon_stale_branches_impl(
    uow: UnitOfWork,
    *,
    branch_model: type,
    get_int: Callable[[str], Awaitable[int]],
) -> int:
    """Abandon active branches that have stopped making progress.

    Two failure modes observed in production:

      1. ``turn_count=0`` since the dispatcher created the branch hours
         ago -- the first turn never queued (lost task, dead worker,
         dependency wait that never resolved). These are dead from
         birth.
      2. ``turn_count>=1`` but ``updated_at`` is many hours old -- the
         agent made some progress, then the task chain broke (auto-
         steering operator message logged but no engine reply, ARQ
         orphan, OmniRoute crash). The branch sits ``status=active`` so
         it blocks the parent investigation from auto-completing.

    Thresholds (tunable via the caller module's ConfigRegistry
    namespace):
      ``stale_branch_frozen_min`` (default 30): minutes of inactivity
        before a branch with ``turn_count < 5`` is abandoned.
      ``stale_branch_halted_min`` (default 120): minutes of
        inactivity before a branch with ``turn_count >= 5`` is
        abandoned.

    LLM-outage gate (operator rule): branches sitting idle through
    an LLM endpoint outage are NOT stalled -- they are waiting for work.
    Abandoning them in that window destroys real progress because the
    workflow couldn't run their next turn. Skip the whole abandonment
    step when the LLM has had any error in the trailing 10 min without
    a more recent success.

    Returns the count of branches abandoned this tick.
    """
    if is_llm_recently_unhealthy(600.0):
        _log.info(
            "stale_branches: skipping abandonment (LLM unhealthy "
            "within last 10 min -- branches waiting for work, not "
            "stalled)",
        )
        return 0
    frozen_min = await get_int("stale_branch_frozen_min")
    halted_min = await get_int("stale_branch_halted_min")
    branch = branch_model
    now = utc_now()
    frozen_cutoff = now - timedelta(minutes=frozen_min)
    halted_cutoff = now - timedelta(minutes=halted_min)

    # §92 single-liveness-authority -- never abandon a branch whose
    # investigation has a live running task. ``turn_count`` and
    # ``updated_at`` only advance when a turn commits, so a branch
    # mid-first-turn on the slow node looks frozen for the whole turn
    # (measured tens of minutes). The reaper-shared liveness predicate is
    # the one truthful "a worker is running this right now" signal; a
    # live investigation's turn chain is not broken, so its branches are
    # not stale. When nothing is live (a genuinely stalled investigation)
    # the set is empty and abandonment proceeds exactly as before.
    live_ids = await live_investigation_ids(uow.session)

    frozen_stmt = (
        update(branch)
        .where(branch.status == BranchStatus.ACTIVE.value)
        .where(branch.turn_count < 5)
        .where(branch.updated_at < frozen_cutoff)
    )
    if live_ids:
        frozen_stmt = frozen_stmt.where(
            branch.investigation_id.not_in(list(live_ids)),  # type: ignore[union-attr]
        )
    frozen_result = await uow.session.exec(
        frozen_stmt.values(
            status=BranchStatus.ABANDONED.value,
            closed_reason=f"stale_no_progress_frozen_{frozen_min}min",
            closed_at=now,
            updated_at=now,
        ),
    )
    frozen_count = getattr(frozen_result, "rowcount", 0) or 0

    halted_stmt = (
        update(branch)
        .where(branch.status == BranchStatus.ACTIVE.value)
        .where(branch.turn_count >= 5)
        .where(branch.updated_at < halted_cutoff)
    )
    if live_ids:
        halted_stmt = halted_stmt.where(
            branch.investigation_id.not_in(list(live_ids)),  # type: ignore[union-attr]
        )
    halted_result = await uow.session.exec(
        halted_stmt.values(
            status=BranchStatus.ABANDONED.value,
            closed_reason=f"stale_no_progress_halted_{halted_min}min",
            closed_at=now,
            updated_at=now,
        ),
    )
    halted_count = getattr(halted_result, "rowcount", 0) or 0

    total = frozen_count + halted_count
    if total:
        await uow.commit()
        _log.info(
            "stale_branches_abandoned frozen=%d halted=%d total=%d",
            frozen_count, halted_count, total,
        )
    return total


# ─────────────────────────────────────────────────────────────────
# Per-id wrappers (each opens its own UoW)
# ─────────────────────────────────────────────────────────────────


async def close_rejected_for_investigation(
    investigation_id: str,
    *,
    investigation_model: type,
    branch_model: type,
    outcome_model: type,
    outcome_review_model: type,
) -> int:
    """Per-id wrapper for :func:`close_rejected_outcomes`.

    Returns 1 when the investigation closed this call, 0 when the
    quorum-rejected condition didn't hold.
    """
    async with UnitOfWork() as uow:
        closed = await close_rejected_outcomes(
            uow,
            investigation_model=investigation_model,
            branch_model=branch_model,
            outcome_model=outcome_model,
            outcome_review_model=outcome_review_model,
            only_id=investigation_id,
        )
        await uow.commit()
    return closed


async def synthesize_no_finding_for_investigation(
    investigation_id: str,
    *,
    investigation_model: type,
    branch_model: type,
    branch_table: str,
    outcome_table: str,
    no_finding_outcome_kind: str,
    build_no_finding_payload: Callable[..., dict[str, Any]],
    orphan_terminal_status: str = InvestigationStatus.FAILED.value,
    get_int: Callable[[str], Awaitable[int]] | None = None,
    get_str: Callable[[str], Awaitable[str]] | None = None,
) -> int:
    """Per-id wrapper for :func:`synthesize_no_finding_outcomes`.

    Returns 1 when a no-finding outcome was written (or a zero-turn
    resumable close was performed), 0 when the orphan condition didn't
    hold. ``orphan_terminal_status`` controls the terminal status for
    the zero-turn / infra-death orphan close (default FAILED; VR binds
    STALLED so stall_recovery re-dispatches instead of hard-failing).
    """
    async with UnitOfWork() as uow:
        wrote = await synthesize_no_finding_outcomes(
            uow,
            investigation_model=investigation_model,
            branch_model=branch_model,
            branch_table=branch_table,
            outcome_table=outcome_table,
            no_finding_outcome_kind=no_finding_outcome_kind,
            build_no_finding_payload=build_no_finding_payload,
            only_id=investigation_id,
            orphan_terminal_status=orphan_terminal_status,
            get_int=get_int,
            get_str=get_str,
        )
        await uow.commit()
    return wrote


async def abandon_stale_branches(
    *,
    branch_model: type,
    get_int: Callable[[str], Awaitable[int]],
) -> int:
    """Per-id-less wrapper (sweep-shaped) for
    :func:`abandon_stale_branches_impl`.

    Stale-branch detection is naturally a sweep -- the LLM-outage
    gate and frozen/halted thresholds apply across all active
    branches.
    """
    async with UnitOfWork() as uow:
        flipped = await abandon_stale_branches_impl(
            uow, branch_model=branch_model, get_int=get_int,
        )
        await uow.commit()
    return flipped
