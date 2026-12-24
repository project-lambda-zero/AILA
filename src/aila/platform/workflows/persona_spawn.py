"""Platform persona sibling spawn (RFC-02 Phase 3).

Two-phase atomic spawn of one branch per persona for an investigation,
extracted from the vr and malware setup states (which were a
byte-identical ``s/vr/malware/`` copy). The module binds its concrete
branch model, table names, persona tuple, task function, ARQ track and
group, and the case_state strip composition; the platform never names a
module.

Phase 1 (atomic UnitOfWork, one commit): lock the inv row so parallel
spawn ticks serialize; group every existing branch by persona and pick
the winner (an ``operator_reopen:`` branch always wins, then highest
turn_count, then newest); reactivate the winner to a fresh slot
(turn_count 0, stripped case_state, prior messages archived (superseded) so the
tool-failure breaker starts clean); abandon duplicates; and INSERT a
branch for every persona without one. Any raise rolls the whole panel
back -- either all siblings resolve to a stable id or none do.

Phase 2 (best-effort): submit one worker task per resolved branch. A
single enqueue failure logs and continues because the branch row
already persists from phase 1, so a reaper-on-cursor sweep can resubmit
it. An empty ``siblings`` tuple is a valid no-op for single-agent
modules.
"""
from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from sqlalchemy import text as _sql_text
from sqlmodel import select as _select

from aila.platform.contracts import utc_now
from aila.platform.exceptions import WorkerUnreachableError
from aila.platform.tasks.liveness import live_branch_ids
from aila.platform.uow import UnitOfWork

if TYPE_CHECKING:
    from aila.platform.eval.routing_learner import RoutingRecommendation

_log = logging.getLogger(__name__)

# Minimum evidence multiplier the sizing-hint consumer requires before
# it takes the recommendation seriously enough to cap siblings. The
# learner's own ``min_evidence_per_task_type`` guards each task_type
# individually; this second gate scales with panel width so a
# 3-persona panel with 12 samples on the top task_type gets the
# capped spawn while a 3-persona panel with only 6 samples spawns
# everyone. Kept module-level so a test can monkey-patch it.
_SIZING_HINT_EVIDENCE_MULTIPLIER: int = 4
# Minimum absolute score the top-ranked task_type must clear before the
# sizing hint reduces sibling count. Below this the router treats the
# recommendation as "no clear winner" and spawns the full panel; the
# learner's cost-weight-penalised score is bounded on [-1, 1] so a
# 0.5 floor is comfortably above chance.
_SIZING_HINT_MIN_TOP_SCORE: float = 0.5

__all__ = [
    "SiblingSpawnResult",
    "spawn_persona_siblings",
    "spawn_specialist_branch",
]


@dataclass(frozen=True)
class SiblingSpawnResult:
    """Outcome of one spawn call, for logging and tests."""

    reactivated: list[str] = field(default_factory=list)
    inserted: list[str] = field(default_factory=list)
    abandoned: list[str] = field(default_factory=list)
    enqueued: list[str] = field(default_factory=list)


def _cap_siblings_by_sizing_hint(
    siblings: tuple[Any, ...],
    sizing_hint: RoutingRecommendation | None,
) -> tuple[Any, ...]:
    """Reduce ``siblings`` when the routing recommendation is confident.

    Returns ``siblings`` unchanged when:
      * ``sizing_hint`` is None (caller has no evidence),
      * the hint carries fewer than ``_SIZING_HINT_EVIDENCE_MULTIPLIER *
        len(siblings)`` total samples (evidence too thin to prune),
      * the top task_type score is below
        :data:`_SIZING_HINT_MIN_TOP_SCORE` (no clear winner),
      * the persona tuple is already 1 or empty (nothing to cap).

    Otherwise caps the returned tuple to the top ``ceil(len(siblings)/2)``
    personas by position, on the assumption that the persona tuple is
    ordered by module convention with the most-signal-carrying voices
    first. This is a conservative sizing consumer -- it never spawns
    ZERO siblings (leaves at least one non-primary voice) and never
    increases the caller's original list.
    """
    if sizing_hint is None or len(siblings) <= 1:
        return siblings
    if sizing_hint.total_samples < _SIZING_HINT_EVIDENCE_MULTIPLIER * len(siblings):
        return siblings
    if not sizing_hint.ranked_task_types:
        return siblings
    top_score = sizing_hint.ranked_task_types[0].score
    if top_score < _SIZING_HINT_MIN_TOP_SCORE:
        return siblings
    # Halve the panel (rounded up) so at least one non-primary voice
    # survives to keep the dialectic real. The persona tuple order is
    # a module convention -- the module chooses which personas rank
    # highest by placing them first in the sibling tuple.
    keep = max(1, (len(siblings) + 1) // 2)
    capped = siblings[:keep]
    _log.info(
        "persona_spawn.sizing_hint capped siblings %d -> %d "
        "target_kind=%s top_task_type=%s top_score=%.3f samples=%d",
        len(siblings), len(capped),
        sizing_hint.target_kind,
        sizing_hint.ranked_task_types[0].task_type,
        top_score, sizing_hint.total_samples,
    )
    return capped


async def spawn_persona_siblings(
    investigation_id: str,
    primary_branch_id: str,
    team_id: str | None,
    *,
    siblings: tuple[Any, ...],
    branch_model: type[Any],
    inv_table: str,
    message_table: str,
    task_fn: Callable[..., Awaitable[Any]],
    track: str,
    group_id: str,
    task_queue: Any,
    strip_case_state: Callable[[str], str],
    reactivation_filter: Callable[[list[Any]], Awaitable[set[str]]] | None = None,
    sizing_hint: RoutingRecommendation | None = None,
) -> SiblingSpawnResult:
    """Spawn / reuse one branch per persona for ``investigation_id``.

    ``siblings`` is a tuple of persona members carrying a ``.value``
    string. ``strip_case_state`` composes the module's reject/directive
    strip helpers so a reactivated or freshly forked persona starts from
    the same clean baseline. ``reactivation_filter`` receives all completed
    winners in one call and returns the subset of branch ids with pending
    review work; batching that decision avoids two outcome reads per branch.

    ``sizing_hint`` is the pre-execution :class:`RoutingRecommendation`
    from :meth:`aila.platform.eval.routing_learner.RoutingLearner.recommend`
    computed by the investigation-setup path before this call. When the
    recommendation carries enough evidence and a clear top task_type,
    the sibling tuple is capped to the top half of the persona list --
    saving budget on investigations whose target_kind + task_type has a
    well-known good route. A hint of None (or insufficient evidence /
    no clear winner) leaves the sibling tuple untouched, preserving
    the pre-RFC-08 behaviour.
    """
    siblings = _cap_siblings_by_sizing_hint(siblings, sizing_hint)
    result = SiblingSpawnResult()
    if not siblings:
        return result

    # Phase 1 -- atomic dedup + reactivate + insert new branches. On any
    # exception inside the `async with` block the UoW rolls back: no
    # branch INSERT survives, no status flip persists.
    sibling_branch_ids: dict[str, str] = {}  # persona_value -> branch_id
    async with UnitOfWork() as uow:
        # Serialize concurrent spawn calls per-investigation. Without
        # this lock, the primary task and N sibling tasks landing in
        # parallel workers each read all_branches at once, all see a
        # persona missing, and all INSERT a duplicate. SELECT FOR UPDATE
        # on the inv row gives spawn a per-investigation mutex.
        await uow.session.execute(
            _sql_text(
                f"SELECT id FROM {inv_table} WHERE id = :id FOR UPDATE"
            ).bindparams(id=investigation_id),
        )

        all_branches = (await uow.session.exec(
            _select(branch_model).where(
                branch_model.investigation_id == investigation_id,
            )
        )).all()

        # Group by persona. An ``operator_reopen:<userid>`` branch always
        # wins regardless of turn_count (the operator explicitly created
        # it to drive a fresh pass); otherwise the most-turns branch
        # wins, with created_at as the tertiary tiebreaker so the newest
        # reopen is not silently abandoned as a duplicate.
        def _branch_priority(b: Any) -> tuple[int, int, float]:
            is_reopen = (b.fork_reason or "").startswith("operator_reopen:")
            created_ts = b.created_at.timestamp() if b.created_at else 0.0
            return (1 if is_reopen else 0, b.turn_count, created_ts)

        best_by_persona: dict[str, Any] = {}
        for b in all_branches:
            if not b.persona_voice:
                continue
            existing = best_by_persona.get(b.persona_voice)
            if existing is None or _branch_priority(b) > _branch_priority(existing):
                best_by_persona[b.persona_voice] = b

        branch_by_id = {b.id: b for b in all_branches}
        completed_winners = [
            b for b in best_by_persona.values() if b.status == "completed"
        ]
        if reactivation_filter is None:
            reactivatable_completed = {b.id for b in completed_winners}
        else:
            reactivatable_completed = await reactivation_filter(completed_winners)

        zero_turn_losers = [
            b for b in all_branches
            if b.persona_voice
            and b.id != best_by_persona[b.persona_voice].id
            and b.turn_count == 0
            and b.status == "abandoned"
        ]
        live_loser_ids = await live_branch_ids(
            uow.session, [b.id for b in zero_turn_losers],
        )
        message_candidate_ids = [
            b.id for b in zero_turn_losers if b.id not in live_loser_ids
        ]
        message_counts: dict[str, int] = {}
        if message_candidate_ids:
            count_rows = (await uow.session.execute(
                _sql_text(
                    f"SELECT branch_id, COUNT(*) AS message_count FROM {message_table} "
                    "WHERE branch_id = ANY(:branch_ids) GROUP BY branch_id"
                ).bindparams(branch_ids=message_candidate_ids),
            )).all()
            message_counts = {
                str(row[0]): int(row[1] or 0) for row in count_rows
            }

        branch_ids_to_supersede: list[str] = []
        branches_to_delete: list[Any] = []

        # Reactivate the winner per persona; abandon duplicates.
        for b in all_branches:
            if not b.persona_voice:
                continue
            best = best_by_persona.get(b.persona_voice)
            if best is None:
                continue
            if b.id == best.id:
                # Winner -- reactivate as a fresh slot (turn_count 0,
                # stripped case_state, prior messages archived (superseded)) so the
                # cap math, steering directives, rejected-hypothesis
                # lists, and tool-failure breaker all start clean.
                #
                # RFC-13 SETUP IDEMPOTENCY (2026-07-26): this reset MUST
                # only fire for terminal branches (``abandoned`` /
                # ``completed``). An ``active`` / ``paused`` winner is a
                # live branch -- resetting turn_count and DELETEing its
                # messages here would wipe an investigation mid-run every
                # time setup re-ran (e.g. on the auto_continue re-enqueue
                # path). The status guard below is the single load-bearing
                # check; do NOT relax it. investigation_setup relies on
                # this contract when it calls spawn_fn on every setup
                # invocation for a RUNNING investigation.
                _reactivate = b.status in ("abandoned", "completed")
                if (
                    _reactivate
                    and b.status == "completed"
                    and b.id not in reactivatable_completed
                ):
                    # Completed branch with no pending review work left --
                    # leave it completed. Resurrecting it here (turn_count
                    # reset, prior messages archived (superseded)) with nothing to review
                    # is the deliberation churn: every setup re-entry reset
                    # already-voted siblings, so a fully-deliberated split
                    # finding never let the investigation settle (it cycled
                    # until the auto_continue cap). The predicate returns
                    # True only while an unvoted pending draft exists.
                    _reactivate = False
                    _log.info(
                        "auto_deliberation: NOT reactivating completed %s "
                        "branch %s -- no unvoted pending draft (deliberation "
                        "complete)",
                        b.persona_voice, b.id,
                    )
                if _reactivate:
                    b.status = "active"
                    b.closed_reason = ""
                    b.closed_at = None
                    b.turn_count = 0
                    b.case_state_json = strip_case_state(
                        b.case_state_json or "{}",
                    )
                    uow.session.add(b)
                    # Soft-supersede prior transcript rather than deleting
                    # so the operator-visible history and audit trail
                    # survive reactivation. Agent-context reads filter on
                    # ``superseded_at IS NULL`` to reconstruct a fresh
                    # slate.
                    branch_ids_to_supersede.append(b.id)
                    result.reactivated.append(b.id)
                    _log.info(
                        "auto_deliberation: reactivated %s branch %s "
                        "(turn_count + case_state + breaker reset to fresh)",
                        b.persona_voice, b.id,
                    )
            elif (
                b.turn_count == 0
                and b.status == "abandoned"
                and b.id in live_loser_ids
            ):
                # §92 single-liveness-authority -- this zero-turn
                # abandoned loser has a live worker task running a turn on
                # it RIGHT NOW. Its turn_count is still 0 only because the
                # first turn on the slow node has not committed yet, and
                # the stale-branch sweep flipped it to ``abandoned``
                # mid-turn. Hard-deleting it here would DELETE its rows
                # out from under the in-flight message write, raising a
                # ForeignKeyViolationError that crashes the live turn to
                # ``__crashed__``. Leave the row; a later spawn pass with
                # no live task on the branch GCs it. Same reaper-shared
                # liveness signal the stale-branch sweep now consults.
                result.abandoned.append(b.id)
                _log.info(
                    "auto_deliberation: SKIP hard-delete of zero-turn "
                    "abandoned %s branch %s -- a live task is running a "
                    "turn on it (keeping row to avoid FK-crashing the "
                    "in-flight message write)",
                    b.persona_voice, b.id,
                )
            elif b.turn_count == 0 and b.status == "abandoned":
                # Zero-turn abandoned branch from a prior stall/reopen
                # cycle with NO live task on it. GC only when the branch
                # has zero messages -- a branch that ever carried a
                # transcript row (even a setup message) must be KEPT so
                # the superseded rows still have their FK parent for
                # display + audit. Zero-message branches are safe to
                # hard-delete because there's nothing to reference them.
                _mcount = message_counts.get(b.id, 0)
                if _mcount == 0:
                    branches_to_delete.append(b)
                    result.abandoned.append(b.id)
                    _log.info(
                        "auto_deliberation: hard-deleted stale zero-turn "
                        "abandoned %s branch %s (keeping %s)",
                        b.persona_voice, b.id, best.id,
                    )
                else:
                    # Message-bearing branch -- archive the transcript
                    # via soft-supersede and leave the branch as
                    # abandoned (its current status). The row is kept so
                    # the superseded messages retain their FK parent.
                    branch_ids_to_supersede.append(b.id)
                    result.abandoned.append(b.id)
                    _log.info(
                        "auto_deliberation: archived transcript on "
                        "zero-turn abandoned %s branch %s and kept the "
                        "branch row (message-bearing; keeping %s)",
                        b.persona_voice, b.id, best.id,
                    )
            elif b.status not in ("abandoned",):
                b.status = "abandoned"
                b.closed_reason = "duplicate_persona_cleanup"
                b.closed_at = utc_now()
                uow.session.add(b)
                result.abandoned.append(b.id)
                _log.info(
                    "auto_deliberation: abandoned duplicate %s branch %s "
                    "(turns=%d, keeping %s)",
                    b.persona_voice, b.id, b.turn_count, best.id,
                )

        if branch_ids_to_supersede:
            await uow.session.execute(
                _sql_text(
                    f"UPDATE {message_table} "
                    "SET superseded_at = :ts "
                    "WHERE branch_id = ANY(:branch_ids) "
                    "AND superseded_at IS NULL"
                ).bindparams(ts=utc_now(), branch_ids=branch_ids_to_supersede),
            )
        if branches_to_delete:
            delete_ids = [b.id for b in branches_to_delete]
            await uow.session.execute(
                _sql_text(
                    f"UPDATE {branch_model.__tablename__} "
                    "SET parent_branch_id = NULL "
                    "WHERE parent_branch_id = ANY(:branch_ids)"
                ).bindparams(branch_ids=delete_ids),
            )
            for branch_to_delete in branches_to_delete:
                await uow.session.delete(branch_to_delete)

        # INSERT new branches for personas without one, in this same UoW
        # so the whole panel is all-or-nothing. Inherit the primary's
        # case_state through the same strip the reactivation path uses.
        parent = (await uow.session.exec(
            _select(branch_model).where(branch_model.id == primary_branch_id)
        )).first()
        parent_case_state = (
            (parent.case_state_json or "{}") if parent is not None else "{}"
        )
        inherited_case_state = strip_case_state(parent_case_state)
        # RFC-13/03 -- panel siblings inherit the primary branch's
        # strategy_family (or the investigation's family when the primary
        # still lacks one from a pre-2026-08 INSERT). ``BranchPool.fork``
        # applies the same rule; keeping the two spawn paths symmetric
        # means the strategy grouping never regresses to the empty-string
        # bucket that hid 351 live branches in the dormancy audit.
        inherited_family: str | None = None
        if parent is not None:
            inherited_family = parent.strategy_family
        if not inherited_family or not str(inherited_family).strip():
            inv_row = (await uow.session.execute(
                _sql_text(
                    f"SELECT strategy_family FROM {inv_table} WHERE id = :id"
                ).bindparams(id=investigation_id),
            )).first()
            if inv_row is not None:
                candidate = inv_row[0]
                if candidate and str(candidate).strip():
                    inherited_family = str(candidate)

        # Backfill missing strategy_family on the primary itself + every
        # reactivated winner so a stale row from before this landed inherits
        # the family on the next setup pass rather than staying NULL.
        if inherited_family:
            if parent is not None and (
                not parent.strategy_family
                or not str(parent.strategy_family).strip()
            ):
                parent.strategy_family = inherited_family
                uow.session.add(parent)
            for reactivated_id in result.reactivated:
                reactivated_row = branch_by_id.get(reactivated_id)
                if reactivated_row is not None and (
                    not reactivated_row.strategy_family
                    or not str(reactivated_row.strategy_family).strip()
                ):
                    reactivated_row.strategy_family = inherited_family
                    uow.session.add(reactivated_row)

        for persona in siblings:
            existing_branch = best_by_persona.get(persona.value)
            if existing_branch is not None:
                sibling_branch_ids[persona.value] = existing_branch.id
                continue
            child = branch_model(
                investigation_id=investigation_id,
                parent_branch_id=primary_branch_id,
                status="active",
                persona_voice=persona.value,
                strategy_family=inherited_family,
                fork_reason=f"auto_deliberation:{persona.value}",
                fork_at_turn=0,
                case_state_json=inherited_case_state,
                turn_count=0,
                branch_cost_usd=0.0,
            )
            uow.session.add(child)
            await uow.session.flush()  # populate child.id within the UoW
            sibling_branch_ids[persona.value] = child.id
            result.inserted.append(child.id)

        await uow.commit()

    # Phase 2 -- best-effort enqueue per resolved branch.
    #
    # RFC-13 DEDUP CONTRACT (2026-07-26): these submits go through the
    # normal (bypass_dedup=False) TaskQueue path. The dedup search there
    # is branch-scoped (see aila.platform.tasks.queue.TaskQueue.submit
    # "Branch-scoped soft dedup"), so if an auto_continue task is
    # already in-flight for the same (investigation_id, branch_id) --
    # even though its input_hash was UUID-mixed by ``bypass_dedup=True``
    # on the caller side -- this submit returns that existing task's
    # handle rather than enqueueing a duplicate.
    for persona in siblings:
        sibling_branch_id = sibling_branch_ids.get(persona.value)
        if not sibling_branch_id:
            continue
        try:
            await task_queue.submit(
                track=track,
                fn=task_fn,
                kwargs={
                    "investigation_id": investigation_id,
                    "branch_id": sibling_branch_id,
                },
                group_id=group_id,
                team_id=team_id,
            )
            result.enqueued.append(f"{persona.value}={sibling_branch_id[:8]}")
        except (
            WorkerUnreachableError, OSError, RuntimeError, ValueError, TypeError,
        ) as exc:
            _log.warning(
                "auto_deliberation: enqueue failed persona=%s branch=%s "
                "err=%s (branch row persists; reaper-on-cursor can resubmit)",
                persona.value, sibling_branch_id, exc,
                exc_info=True,
            )

    if result.enqueued:
        _log.info(
            "auto_deliberation: spawned siblings for %s: %s",
            investigation_id, result.enqueued,
        )
    return result


async def spawn_specialist_branch(
    investigation_id: str,
    primary_branch_id: str,
    team_id: str | None,
    *,
    specialist_name: str,
    branch_model: type[Any],
    inv_table: str,
    task_fn: Callable[..., Awaitable[Any]],
    track: str,
    group_id: str,
    task_queue: Any,
    strip_case_state: Callable[[str], str],
) -> str | None:
    """Spawn one on-demand specialist branch (``persona_voice`` = name).

    Called by a module's setup for each ratified ``request_specialist``
    capability (resolved to a registry specialist). Idempotent: if a branch
    with this ``persona_voice`` already exists for the investigation (in any
    non-abandoned state), returns its id without spawning, so re-running
    setup does not fork duplicates. The branch's capability is resolved from
    the specialist registry in setup (persona_voice -> capability), which
    threads ``_branch_capability`` so the dispatch hub routes it to the
    capability-scoped phases. Returns the branch id (existing or new).
    """
    async with UnitOfWork() as uow:
        await uow.session.execute(
            _sql_text(
                f"SELECT id FROM {inv_table} WHERE id = :id FOR UPDATE"
            ).bindparams(id=investigation_id),
        )
        existing = (await uow.session.exec(
            _select(branch_model).where(
                branch_model.investigation_id == investigation_id,
                branch_model.persona_voice == specialist_name,
                branch_model.status != "abandoned",
            )
        )).first()
        if existing is not None:
            return existing.id
        parent = (await uow.session.exec(
            _select(branch_model).where(branch_model.id == primary_branch_id)
        )).first()
        parent_case_state = (
            (parent.case_state_json or "{}") if parent is not None else "{}"
        )
        child = branch_model(
            investigation_id=investigation_id,
            parent_branch_id=primary_branch_id,
            status="active",
            persona_voice=specialist_name,
            fork_reason=f"specialist_request:{specialist_name}",
            fork_at_turn=0,
            case_state_json=strip_case_state(parent_case_state),
            turn_count=0,
            branch_cost_usd=0.0,
        )
        uow.session.add(child)
        await uow.session.flush()
        branch_id = child.id
        await uow.commit()

    try:
        await task_queue.submit(
            track=track,
            fn=task_fn,
            kwargs={
                "investigation_id": investigation_id,
                "branch_id": branch_id,
            },
            group_id=group_id,
            team_id=team_id,
        )
        _log.info(
            "specialist spawn: %s branch %s for %s",
            specialist_name, branch_id, investigation_id,
        )
    except (
        WorkerUnreachableError, OSError, RuntimeError, ValueError, TypeError,
    ) as exc:
        _log.warning(
            "specialist spawn: enqueue failed name=%s branch=%s err=%s "
            "(branch row persists; a later setup pass can resubmit)",
            specialist_name, branch_id, exc,
        )
    return branch_id
