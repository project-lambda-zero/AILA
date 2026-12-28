"""Investigation setup state factory (RFC-02 Phase 4).

Extracted from the vr and malware setup states, which were byte-identical
apart from the CVE-intel weaving. That weaving is now the optional
``resolve_cve_intel`` hook: vr binds a resolver, malware leaves it unset
and the ``cve_intel`` output is an empty list the malware loop ignores.

The module binds its record models, primary persona, sibling-spawn
function, pattern-store factory, and auto-deliberation toggle; the
platform owns the stale-branch self-heal, orphan-abandon, status-flip
whitelist, and knowledge-transfer pattern lookup. One implementation
forces one behavior across every module.
"""
from __future__ import annotations

import json
import logging
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Protocol

from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import select as _select

from aila.platform.agents.auto_steering import post_manual_steering
from aila.platform.contracts import utc_now
from aila.platform.contracts.enums import BranchStatus, InvestigationStatus
from aila.platform.services.investigation_lifecycle import (
    branch_recovery_kwargs,
    merge_branch_recovery_state,
)
from aila.platform.services.outcome_review import (
    OUTCOME_STATE_APPROVED,
    OUTCOME_STATE_DISPATCHED,
    OUTCOME_STATE_REJECTED,
    VOTE_REJECT,
)
from aila.platform.services.specialist_registry import SpecialistAgentRegistry
from aila.platform.uow import UnitOfWork
from aila.platform.workflows.types import StateResult

if TYPE_CHECKING:
    from aila.platform.agents.tool_execution import ToolExecutionResult
    from aila.platform.contracts.reasoning import ReasoningTurnDecision
    from aila.platform.eval.routing_learner import (
        RoutingRecommendation,
        RoutingSample,
    )

_log = logging.getLogger(__name__)

__all__ = [
    "ActionDispatcher",
    "MAX_REENQUEUE_CYCLES",
    "InvestigationStateBindings",
    "InvestigationStateHooks",
    "state_investigation_setup",
]

# E-2 -- ceiling on the number of ``primary_reenqueue_after_terminal``
# branches the setup self-heal will fork for one investigation. Each prior
# cycle that ended ABANDONED with no accepted outcome counts once; at the
# ceiling setup stops forking and marks the investigation STALLED
# (resumable via recovery) rather than spinning a fresh no-progress branch
# on every re-enqueue. One live investigation churned 47 such branches
# before this bound landed.
MAX_REENQUEUE_CYCLES: int = 3

# Dedup key for the single operator message posted when re-enqueue thrash
# trips the ceiling. Scoped per investigation by the auto-steering
# partial-unique index, so exactly one un-acked stall notice exists at a time.
_REENQUEUE_STALLED_STEERING_KEY: str = "reenqueue_thrash_stalled"

# Branch dispositions past which a branch cannot resume; the setup
# self-heal forks a fresh primary rather than driving the loop on one.
_DEAD_BRANCH_STATUSES: frozenset[str] = frozenset({
    BranchStatus.COMPLETED.value,
    BranchStatus.MERGED.value,
    BranchStatus.PROMOTED.value,
    BranchStatus.ABANDONED.value,
})
# Investigation statuses that block the run loop (operator pause +
# terminal). Setup honors these instead of clobbering them with RUNNING.
_STATUS_LOCKED: frozenset[str] = frozenset({
    InvestigationStatus.PAUSED.value,
    InvestigationStatus.COMPLETED.value,
    InvestigationStatus.FAILED.value,
    InvestigationStatus.ABANDONED.value,
    InvestigationStatus.CANCELLED.value,
})
_FAILURE_ESCALATION_THRESHOLD: int = 5
# Per-worker-process consecutive-failure counter for the best-effort
# pattern lookup. Shared across modules on the platform; escalation is a
# log-severity signal only, so cross-module counting is harmless.
_CONSECUTIVE_PATTERN_LOOKUP_FAILURES: int = 0

# Stable case_state observable key carrying quorum-rejection feedback into a
# re-enqueued primary branch. ``_directive.*`` keys render at PROMPT POSITION
# 2 (active-directives section) and are exempt from the agent-side observable
# eviction policy, so the feedback survives into the fresh branch's first
# turn. The re-enqueue fork path copies the prior primary's case_state
# verbatim (no directive strip), so a directive injected here persists on the
# forked row.
_PRIOR_REJECTION_DIRECTIVE_KEY: str = "_directive.prior_rejection_feedback"


def _inject_rejection_feedback(
    case_state_json: str,
    *,
    rejected_answer: str,
    reviews: list[dict[str, Any]],
) -> str:
    """Merge a prior-rejection-feedback directive into a case_state blob.

    ``reviews`` is a compact list of ``{reviewer_voice, vote, comment}``
    dicts describing why quorum refused the prior terminal outcome. The
    directive is a single string observable (the active-directives renderer
    only surfaces string values) so the re-enqueued branch sees the rejected
    answer plus each objection and does not re-emit the same refuted finding.
    Returns ``case_state_json`` unchanged when there is nothing to inject.
    """
    if not reviews:
        return case_state_json
    try:
        data = json.loads(case_state_json or "{}")
    except (ValueError, TypeError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    obs = data.get("observables")
    if not isinstance(obs, dict):
        obs = {}
    lines = [
        "*** PRIOR TERMINAL FINDING WAS REJECTED BY QUORUM ***",
        "A prior primary branch submitted a terminal outcome that sibling",
        "review rejected. Do NOT re-submit the same refuted answer. Address",
        "each objection below before proposing a terminal outcome.",
        "",
        "Rejected answer:",
        (rejected_answer or "(no answer text)")[:1600],
        "",
        "Reviewer objections:",
    ]
    for r in reviews:
        voice = str(r.get("reviewer_voice") or "reviewer")
        vote = str(r.get("vote") or "")
        comment = str(r.get("comment") or "").strip()
        if not comment:
            continue
        lines.append(f"- [{voice}] {vote}: {comment[:800]}")
    obs[_PRIOR_REJECTION_DIRECTIVE_KEY] = "\n".join(lines)
    data["observables"] = obs
    return json.dumps(data)


class ActionDispatcher(Protocol):
    """Module-bound handler for the actions a loop turn can request.

    The loop calls the dispatcher for every non-terminal decision when one
    is bound. It returns the :class:`ToolExecutionResult` for an action it
    executed, or ``None`` when the decision requested no action the
    dispatcher handles. A returned result is a tool turn for the hard-block
    streak; ``None`` is a non-tool turn.
    """

    async def __call__(
        self,
        *,
        investigation_id: str,
        branch_id: str,
        decision: ReasoningTurnDecision,
        at_turn: int,
        phase_allowed_servers: frozenset[str] | None,
    ) -> ToolExecutionResult | None: ...


@dataclass(frozen=True)
class InvestigationStateBindings:
    """Concrete per-module inputs the state factories close over.

    Setup uses the record models, personas, spawn function, and
    pattern-store factory. Multi-persona deliberation is now unconditional
    (RFC-13 wire-up, 2026-08): the ``spawn_fn`` runs on every setup pass;
    the prior ``auto_deliberation_enabled`` env toggle + single-branch
    fallback are gone. The loop/emit fields land with RFC-02 Phase 4b/4c
    and default to unset until then.
    """

    inv_model: type[Any]
    branch_model: type[Any]
    # setup-state (Phase 4a) inputs -- optional so a loop/emit-only
    # bindings can omit them (only the two models above are shared).
    target_model: type[Any] | None = None
    primary_persona_value: str | None = None
    unspecified_persona_value: str | None = None
    spawn_fn: Callable[..., Awaitable[Any]] | None = None
    # RFC-08 pre-execution sizing: an optional per-module history
    # provider consumed by :class:`RoutingLearner.recommend` to build a
    # :class:`RoutingRecommendation` for this target_kind. When set, the
    # setup handler passes the recommendation to ``spawn_fn`` as the
    # ``sizing_hint`` kwarg so ``spawn_persona_siblings`` can cap the
    # sibling panel when the evidence is strong. When None, spawn_fn is
    # called without ``sizing_hint`` (module still gets full-panel spawn).
    routing_history_provider: (
        Callable[[str], Awaitable[Sequence[RoutingSample]]] | None
    ) = None
    pattern_store_factory: Callable[[], Any] | None = None
    module_id: str | None = None
    message_model: type[Any] | None = None
    outcome_model: type[Any] | None = None
    # Module outcome-review table model. Bound so the re-enqueue fork path
    # can load the reviewer objections that rejected the prior terminal
    # outcome and inject them as a directive into the fresh primary branch
    # (E-1). ``None`` leaves the re-enqueue path behavior-identical -- no
    # feedback directive is injected.
    outcome_review_model: type[Any] | None = None
    task_fn: Callable[..., Awaitable[Any]] | None = None
    track: str | None = None
    config_source: Any = None
    persona_siblings: tuple[Any, ...] = field(default_factory=tuple)
    # loop-state (Phase 4b) inputs -- optional until the loop binds them.
    researcher_factory: Callable[..., Any] | None = None
    executor_factory: Callable[[], Any] | None = None
    # Module-bound action handler for each loop turn. Exactly one of
    # ``executor_factory`` (tool_run through a ToolExecutor) and
    # ``action_dispatcher`` must be bound; the loop rejects both or neither.
    action_dispatcher: ActionDispatcher | None = None
    max_turns_reader: Callable[[], Awaitable[int]] | None = None
    researcher_error: type[BaseException] | None = None
    # on-demand specialist spawn. Polls ratified request_specialist
    # capabilities for the investigation and spawns the matching registry
    # specialist (idempotent per persona_voice). Bound by modules that
    # support specialists; called at setup AND at every loop-cycle entry so
    # a request ratified mid-run spawns on the next cycle, not only when the
    # request predates setup. None -> the module has no specialist support.
    specialist_spawn_fn: Callable[[str], Awaitable[None]] | None = None
    # emit-state (Phase 4c) inputs -- optional until the emit binds them.
    synthesis_task_fn: Callable[..., Awaitable[Any]] | None = None
    verifier_task_fn: Callable[..., Awaitable[Any]] | None = None
    # RFC #149 auto-patch trigger. When set AND the operator has flipped
    # ``platform.autopatch_enabled`` to True AND the canonical outcome
    # carries a ``verifier_report`` with ``verdict == 'confirmed'`` (and
    # no prior ``patch_report``), the emit chokepoint enqueues this task
    # to run :class:`aila.platform.services.patching.PatchingService`.
    # Left ``None`` on modules that have not bound a patcher yet, and
    # gated by the platform flag on the modules that have -- default OFF
    # so the emit-state path is byte-identical to pre-#149 behaviour.
    patcher_task_fn: Callable[..., Awaitable[Any]] | None = None
    task_queue_factory: Callable[[], Any] | None = None
    get_int: Callable[[str], Awaitable[int]] | None = None
    get_float: Callable[[str], Awaitable[float]] | None = None
    outcome_dispatcher_cls: type[Any] | None = None
    pattern_extractor_cls: type[Any] | None = None
    approved_state: str | None = None
    evaluate_quorum: Callable[..., Awaitable[Any]] | None = None
    post_draft_review_request: Callable[..., Awaitable[Any]] | None = None
    finalize: Callable[..., Awaitable[Any]] | None = None
    branch_table: str | None = None
    # Index-readiness gate (operator-requested). A module-provided async
    # callback returning ``(ready, detail)`` for the investigation's bound
    # code index. When set and it returns not-ready, the loop runs ZERO
    # turns and exits ``waiting_for_index`` so agents never fire against a
    # half-built index (graph/trailmark + semble semantic index). The emit
    # state re-enqueues the run with a bounded delay until the index is
    # ready. ``None`` (default) disables the gate -- the loop is
    # byte-identical to pre-gate behaviour for modules that do not bind it.
    index_readiness_fn: (
        Callable[[str], Awaitable[tuple[bool, str]]] | None
    ) = None
    # RFC-08 step 1 wire-in: a module-provided async callback that turns
    # a terminal quorum verdict (approved | rejected) into a signed row
    # in the module's PatternStore via ``ExperienceWriter``. Called from
    # ``state_investigation_emit`` immediately after ``evaluate_quorum``
    # returns a transitioning verdict; wrapped in a defensive try/except
    # so a write failure never disturbs the dispatch/approve path.
    # ``None`` (default) leaves the emit path unchanged -- module
    # bindings that predate the wire-in stay behavior-identical.
    #
    # Called as::
    #
    #     await bindings.record_experience(
    #         verdict=quorum,
    #         investigation_id=investigation_id,
    #         outcome_id=str(outcome_id),
    #         summary=<one-line summary>,
    #         body=<full body>,
    #     )
    #
    # The module closure resolves ``workspace_id`` from
    # ``investigation_id`` (via its own investigation -> target chain)
    # and calls ``ExperienceWriter.record`` -- the writer itself skips
    # non-terminal states + empty summary/body, so a DRAFT verdict is
    # a safe no-op even without gating.
    record_experience: Callable[..., Awaitable[None]] | None = None
    # Aggregation-spine wiring (issue .run/issues/19_aggregation_spine.md).
    # ``branch_pool_factory(investigation_id)`` returns the per-module
    # :class:`aila.platform.agents.branch_pool.BranchPool` binding (VR's
    # ``BranchManager``) so
    # :func:`aila.platform.agents.outcome_dispatcher.finalize_investigation_aggregate`
    # can invoke merge()/promote() on duplicate-signature branch pairs and
    # promote the strongest positive. "Positive" is the polarity of the
    # ``claim_verification`` hook bound on ``outcome_dispatcher_cls``; a
    # dispatcher with no hook promotes nothing. ``falsifier_factory()``
    # returns an :class:`aila.platform.agents.falsifier.FalsifierAgent`
    # for the adversarial refute leg. Both optional -- modules that leave them
    # unset let the aggregate skeleton still run its scan + settled_claim
    # writes but skip the merge/promote/falsifier legs. Guarded at the
    # emit chokepoint so a factory raise never crashes the terminal.
    branch_pool_factory: Callable[[str], Any] | None = None
    falsifier_factory: Callable[[], Any] | None = None


@dataclass(frozen=True)
class InvestigationStateHooks:
    """Optional per-module hooks woven into the state handlers.

    Every hook is per-module residue. ``resolve_cve_intel`` takes the
    operator question and returns the cve-intel dict list (vr only); the
    others land with the loop/emit factories.
    """

    resolve_cve_intel: Callable[[str], Awaitable[list[dict[str, Any]]]] | None = None
    # Per-module target staging, run before the setup UoW. Receives the
    # investigation id; VR uses it to place the project's binaries on the
    # analysis workstation so the tool layer can resolve them. Unset -> no-op.
    stage_target_binaries: Callable[[str], Awaitable[None]] | None = None
    # RFC-12 read loop: resolve prior knowledge (audit memos, findings,
    # strategy descriptors) for the RETRIEVED prompt tier. Takes the
    # investigation question + target scope as keyword args and returns a
    # list of compact, gated hit dicts ({namespace, content, score}). vr +
    # malware bind a KnowledgeService-backed resolver; forensics leaves it
    # unset (no knowledge corpus yet) so the fetch is skipped.
    resolve_retrieved_knowledge: Callable[..., Awaitable[list[dict[str, Any]]]] | None = None
    propose_playbook: Callable[..., Awaitable[Any]] | None = None
    propose_pattern: Callable[..., Awaitable[Any]] | None = None
    finalize_investigation: Callable[..., Awaitable[Any]] | None = None


def state_investigation_setup(
    bindings: InvestigationStateBindings,
    hooks: InvestigationStateHooks,
    *,
    next_state: str = "investigation_loop",
) -> Callable[[dict[str, Any], Any], Awaitable[StateResult]]:
    """Build the setup-state handler bound to *bindings* + *hooks*.

    *next_state* is the transition taken after a successful setup (default
    ``investigation_loop`` -- the single-loop V1 shape). A phase-graph
    passes its first phase. The already-terminal short-circuits still route
    straight to ``investigation_emit``.
    """

    async def _handler(input: dict[str, Any], services: Any) -> StateResult:
        """Validate + mark RUNNING. Returns input + resolved branch_id.

        Stale-branch self-healing (added after observing an investigation
        polling a closed halvar branch after re-enqueue):

          * **Primary task path** (no explicit branch_id): when picking the
            primary branch via ``parent_branch_id IS NULL``, filter to
            ``status IN (ACTIVE, PAUSED)`` AND order by ``created_at ASC``
            for determinism. If ALL prior primary branches are terminal
            (COMPLETED / MERGED / PROMOTED / ABANDONED) -- which is the
            post-completion / post-failure re-enqueue case -- fork a fresh
            primary branch instead of resuming a closed one. Without this,
            ``re-enqueue`` after a successful or failed run silently
            operates on the prior terminal branch, drives investigation_loop
            against a dead branch, and the workflow never makes progress.

          * **Sibling task path** (explicit_branch_id set): when the named
            branch is already terminal, return a clean terminal exit
            (``next_state="investigation_emit"`` with
            ``exit_reason="branch_already_terminal"``) instead of entering
            investigation_loop. This catches the case where a sibling task
            was queued, the branch terminal-submitted via another path
            before the task ran, and the cursor would otherwise enter the
            loop on a closed branch.

        Both paths leave a structured log line so the operator can audit
        when the self-heal fired.

        UoW contract (fix §291 -- explicit doc of the all-or-nothing
        invariant that already holds structurally):

        The single ``async with UnitOfWork() as uow`` block that wraps
        investigation load → STATUS_LOCKED check → primary branch
        resolve → orphan-abandon → fresh-primary INSERT → status flip
        → ``uow.commit()`` is an **atomic transaction**. The orphan
        cleanup (mark sibling ACTIVE/PAUSED branches ABANDONED with
        ``superseded_by_reenqueue_self_heal:<new>``) and the fresh
        primary INSERT MUST commit together. If any pre-commit step
        raises (engine error, integrity violation, transient DB hiccup),
        the surrounding ``with`` block rolls everything back -- orphan
        rows stay ACTIVE, no fresh primary row leaks, the cursor
        re-fires next ARQ task wakeup.

        Anyone editing this block: do NOT split the orphan-abandon and
        fresh-primary INSERT into separate UoWs. The whole point is
        that a half-applied self-heal (new primary lives, orphans stay
        racing) is worse than no self-heal -- it produces exactly the
        "6 branches instead of 3" state we just fixed in 2026-05-28.
        """
        # fix §297 -- was \`del services\` (orphaning the bag). The handler
        # signature is fixed by HandlerFn; keep the bag accessible so
        # downstream code paths can reach `services.llm_client` etc. The
        # current setup-time operations (CVE intel resolver,
        # KnowledgeService-backed pattern_store) own their own dependencies
        # because the module workflow-services bag does not yet carry a
        # `knowledge` field; once it does, switch PatternStore construction
        # below to `PatternStore(knowledge=services.knowledge)`.
        _ = services  # held for future wiring; no-op today, NOT \`del\`.

        investigation_id = str(input.get("investigation_id") or "")
        if not investigation_id:
            raise ValueError("investigation_setup: missing investigation_id")
        if hooks.stage_target_binaries is not None:
            await hooks.stage_target_binaries(investigation_id)

        # When set, we are a sibling task spawned by the primary's setup --
        # skip the auto-spawn block and just hydrate the named branch.
        explicit_branch_id = str(input.get("branch_id") or "")

        # RFC-13 wiring audit: forward the dispatch walk + cycle counter
        # out of setup's input into setup's output so the dispatch hub picks
        # them back up after an auto_continue re-enqueue. Without this a
        # resumed branch would re-walk every phase from scratch and the
        # researcher_error auto_continue counter would reset every task
        # boundary, defeating _MAX_AUTO_CONTINUE_CYCLES.
        dispatch_visited_pass_through = list(input.get("_dispatch_visited") or [])
        auto_continue_count_pass_through = int(input.get("_auto_continue_count") or 0)
        index_wait_count_pass_through = int(input.get("_index_wait_count") or 0)
        stagnation_count_pass_through = int(input.get("_stagnation_count") or 0)
        stagnation_prev_signature_pass_through = str(
            input.get("_stagnation_prev_signature") or "",
        )
        reserve_verify_attempt_pass_through = int(
            input.get("_reserve_verify_attempt") or 0,
        )

        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                _select(bindings.inv_model).where(
                    bindings.inv_model.id == investigation_id,
                )
            )).first()
            if inv is None:
                raise ValueError(
                    f"investigation_setup: investigation {investigation_id} not found",
                )

            # Honor operator pause + terminal investigation states. See
            # _STATUS_LOCKED at module top for the comment block; surface
            # the skip loudly so the operator can see WHY their pause held.
            if inv.status in _STATUS_LOCKED:
                # fix §290 -- re-resolve cve_intel from the (possibly
                # operator-edited) initial_question before the early-exit
                # so investigation_emit + downstream renderers don't lose
                # CVE context when a paused investigation resumes via
                # /reopen. Failing intel resolve NEVER blocks the early
                # exit -- empty list is the existing degraded default.
                await uow.commit()  # flush nothing; release UoW cleanly
                locked_cve_intel: list[dict[str, Any]] = []
                if hooks.resolve_cve_intel is not None:
                    locked_cve_intel = await hooks.resolve_cve_intel(
                        inv.initial_question or "",
                    )
                _log.info(
                    "investigation_setup STATUS_LOCKED inv=%s status=%s "
                    "pause_reason=%s cve_intel=%d -- skipping setup + loop, "
                    "emitting clean exit",
                    investigation_id, inv.status, inv.pause_reason,
                    len(locked_cve_intel),
                )
                return StateResult(
                    next_state="investigation_emit",
                    output={
                        "investigation_id": investigation_id,
                        "branch_id": explicit_branch_id or "",
                        "strategy_family": inv.strategy_family,
                        "auto_pilot": inv.auto_pilot,
                        "cost_budget_usd": inv.cost_budget_usd,
                        "team_id": inv.team_id,
                        "cve_intel": locked_cve_intel,
                        "exit_reason": f"status_locked:{inv.status}",
                        "last_turn_idx": 0,
                        "last_action": "",
                        "outcome_id": None,
                        # Preserve so a paused-then-resumed run does not
                        # reset the dispatch walk / cycle counter.
                        "_dispatch_visited": dispatch_visited_pass_through,
                        "_auto_continue_count": auto_continue_count_pass_through,
                        "_index_wait_count": index_wait_count_pass_through,
                        "_stagnation_count": stagnation_count_pass_through,
                        "_stagnation_prev_signature": stagnation_prev_signature_pass_through,
                        "_reserve_verify_attempt": reserve_verify_attempt_pass_through,
                    },
                )

            if explicit_branch_id:
                branch = (await uow.session.exec(
                    _select(bindings.branch_model).where(
                        bindings.branch_model.id == explicit_branch_id,
                    )
                )).first()
                if branch is None:
                    raise ValueError(
                        f"investigation_setup: branch {explicit_branch_id} not found",
                    )
                # Self-heal: refuse to drive investigation_loop on a branch
                # that's already reached a terminal disposition. Transition
                # straight to investigation_emit with a recognisable exit
                # reason so the finalizer skips re-enqueue and the run ends
                # cleanly.
                if branch.status in _DEAD_BRANCH_STATUSES:
                    _log.warning(
                        "investigation_setup: sibling task targeted terminal "
                        "branch inv=%s branch=%s status=%s closed_reason=%r "
                        "-- skipping investigation_loop and emitting clean exit",
                        investigation_id, branch.id, branch.status,
                        branch.closed_reason,
                    )
                    return StateResult(
                        next_state="investigation_emit",
                        output={
                            "investigation_id": investigation_id,
                            "branch_id": branch.id,
                            "strategy_family": inv.strategy_family,
                            "auto_pilot": inv.auto_pilot,
                            "cost_budget_usd": inv.cost_budget_usd,
                            "team_id": inv.team_id,
                            "cve_intel": [],
                            "exit_reason": "branch_already_terminal",
                            "last_turn_idx": branch.turn_count or 0,
                            "last_action": "",
                            "outcome_id": None,
                            "_dispatch_visited": dispatch_visited_pass_through,
                            "_auto_continue_count": auto_continue_count_pass_through,
                            "_index_wait_count": index_wait_count_pass_through,
                            "_stagnation_count": stagnation_count_pass_through,
                            "_stagnation_prev_signature": stagnation_prev_signature_pass_through,
                            "_reserve_verify_attempt": reserve_verify_attempt_pass_through,
                        },
                    )
            else:
                # Pick the OLDEST resumable primary branch -- deterministic
                # across re-enqueues. The prior LIMIT 1 with no filter and
                # no ORDER BY would silently pick a terminal branch when
                # one happened to sort first under PG's storage order, then
                # investigation_loop would spin forever on a closed branch.
                branch = (await uow.session.exec(
                    _select(bindings.branch_model).where(
                        bindings.branch_model.investigation_id == investigation_id,
                        bindings.branch_model.parent_branch_id.is_(None),
                        bindings.branch_model.status.not_in(_DEAD_BRANCH_STATUSES),
                    ).order_by(bindings.branch_model.created_at.asc()).limit(1)
                )).first()
                if branch is None:
                    # E-2 -- bound the re-enqueue self-heal. Count prior
                    # primary branches this self-heal already forked for
                    # this investigation that ended ABANDONED; each is one
                    # unproductive re-enqueue cycle (0-1 turns, then
                    # abandoned). At MAX_REENQUEUE_CYCLES with no accepted
                    # outcome, forking another fresh primary only repeats
                    # the churn -- stop, mark the investigation STALLED
                    # (resumable), and post ONE operator message instead of
                    # spinning branches forever.
                    abandoned_reenqueues = len((await uow.session.exec(
                        _select(bindings.branch_model.id).where(
                            bindings.branch_model.investigation_id
                            == investigation_id,
                            bindings.branch_model.fork_reason
                            == "primary_reenqueue_after_terminal",
                            bindings.branch_model.status
                            == BranchStatus.ABANDONED.value,
                        )
                    )).all())
                    has_accepted_outcome = False
                    if bindings.outcome_model is not None:
                        accepted_outcome = (await uow.session.exec(
                            _select(bindings.outcome_model.id).where(
                                bindings.outcome_model.investigation_id
                                == investigation_id,
                                bindings.outcome_model.state.in_(
                                    (
                                        OUTCOME_STATE_APPROVED,
                                        OUTCOME_STATE_DISPATCHED,
                                    ),
                                ),
                            ).limit(1)
                        )).first()
                        has_accepted_outcome = accepted_outcome is not None
                    if (
                        abandoned_reenqueues >= MAX_REENQUEUE_CYCLES
                        and not has_accepted_outcome
                    ):
                        stall_reason = (
                            f"reenqueue_thrash:"
                            f"{abandoned_reenqueues}/{MAX_REENQUEUE_CYCLES}"
                        )
                        stall_now = utc_now()
                        inv.status = InvestigationStatus.STALLED.value
                        inv.stopped_at = stall_now
                        inv.updated_at = stall_now
                        uow.session.add(inv)
                        await uow.commit()
                        _log.warning(
                            "investigation_setup REENQUEUE_THRASH_STALLED "
                            "inv=%s abandoned_reenqueues=%d cap=%d -- refusing "
                            "to fork another primary; marked STALLED",
                            investigation_id, abandoned_reenqueues,
                            MAX_REENQUEUE_CYCLES,
                        )
                        if bindings.message_model is not None:
                            await post_manual_steering(
                                investigation_id,
                                None,
                                (
                                    "*** INVESTIGATION STALLED -- RE-ENQUEUE "
                                    "THRASH ***\n"
                                    f"The engine forked {abandoned_reenqueues} "
                                    "fresh primary branches after prior "
                                    "terminal outcomes, and every one was "
                                    "abandoned with no accepted outcome. "
                                    "Re-enqueueing again would only repeat the "
                                    "churn, so the investigation is stalled "
                                    "pending operator input. Resume it after "
                                    "adjusting scope, evidence, or the review "
                                    "bar."
                                ),
                                _REENQUEUE_STALLED_STEERING_KEY,
                                message_model=bindings.message_model,
                                branch_model=bindings.branch_model,
                            )
                        # Clean terminal exit that does NOT clobber the
                        # STALLED status just committed: the ``status_locked:``
                        # exit_reason maps to None in resolve_final_status,
                        # so emit leaves the row STALLED and closes any
                        # orphan branches under ``investigation_stalled``.
                        return StateResult(
                            next_state="investigation_emit",
                            output={
                                "investigation_id": investigation_id,
                                "branch_id": "",
                                "strategy_family": inv.strategy_family,
                                "auto_pilot": inv.auto_pilot,
                                "cost_budget_usd": inv.cost_budget_usd,
                                "team_id": inv.team_id,
                                "cve_intel": [],
                                "exit_reason": f"status_locked:{stall_reason}",
                                "last_turn_idx": 0,
                                "last_action": "",
                                "outcome_id": None,
                                "_dispatch_visited": dispatch_visited_pass_through,
                                "_auto_continue_count": auto_continue_count_pass_through,
                            },
                        )
                    # Either the investigation row was created without its
                    # initial primary branch (defensive -- API contract says
                    # this can't happen) OR all prior primaries reached
                    # terminal disposition and re-enqueue wants a fresh
                    # round. Fork a new ACTIVE primary so the run has
                    # somewhere live to land. Carry forward the latest
                    # prior primary's case state and turn count so the
                    # agent retains hypotheses, discoveries, and observables
                    # across re-enqueues instead of starting from a blank slate.
                    _log.warning(
                        "investigation_setup: no live primary branch for "
                        "inv=%s -- forking fresh primary (persona=%s); prior "
                        "primaries were terminal or absent",
                        investigation_id, bindings.primary_persona_value,
                    )
                    prior_primary = (await uow.session.exec(
                        _select(bindings.branch_model).where(
                            bindings.branch_model.investigation_id == investigation_id,
                            bindings.branch_model.parent_branch_id.is_(None),
                        ).order_by(bindings.branch_model.created_at.desc()).limit(1)
                    )).first()
                    inherited_case_state = "{}"
                    inherited_turn_count = 0
                    if prior_primary is not None:
                        inherited_case_state = prior_primary.case_state_json or "{}"
                        inherited_turn_count = prior_primary.turn_count or 0

                    # E-1 -- feed reviewer rejection comments forward. The
                    # prior primary's rejected terminal outcome and its
                    # reviews carry WHY quorum refused it; without this the
                    # fresh branch re-derives and re-submits the identical
                    # refuted finding every re-enqueue cycle. Inject the
                    # objections as a directive observable that survives the
                    # verbatim case_state copy above and the fork-time
                    # rejected/resolved strip (which only clears hypothesis
                    # lists, never observables).
                    if (
                        bindings.outcome_model is not None
                        and bindings.outcome_review_model is not None
                    ):
                        rejected_outcome = (await uow.session.exec(
                            _select(bindings.outcome_model).where(
                                bindings.outcome_model.investigation_id
                                == investigation_id,
                                bindings.outcome_model.state
                                == OUTCOME_STATE_REJECTED,
                                bindings.outcome_model.superseded_at.is_(None),
                            ).order_by(
                                bindings.outcome_model.created_at.desc(),
                            ).limit(1)
                        )).first()
                        if rejected_outcome is not None:
                            review_rows = (await uow.session.exec(
                                _select(bindings.outcome_review_model).where(
                                    bindings.outcome_review_model.outcome_id
                                    == rejected_outcome.id,
                                ).order_by(
                                    bindings.outcome_review_model.created_at.asc(),
                                )
                            )).all()
                            rejection_reviews = [
                                {
                                    "reviewer_voice": rr.reviewer_persona,
                                    "vote": rr.vote,
                                    "comment": rr.comment or "",
                                }
                                for rr in review_rows
                                if str(rr.vote) == VOTE_REJECT
                                and (rr.comment or "").strip()
                            ]
                            if rejection_reviews:
                                try:
                                    rejected_answer = str(
                                        json.loads(
                                            rejected_outcome.payload_json or "{}",
                                        ).get("answer") or "",
                                    )
                                except (ValueError, TypeError):
                                    rejected_answer = ""
                                inherited_case_state = _inject_rejection_feedback(
                                    inherited_case_state,
                                    rejected_answer=rejected_answer,
                                    reviews=rejection_reviews,
                                )

                    branch = bindings.branch_model(
                        investigation_id=investigation_id,
                        parent_branch_id=None,
                        status=BranchStatus.ACTIVE.value,
                        fork_reason="primary_reenqueue_after_terminal",
                        persona_voice=bindings.primary_persona_value,
                        # RFC-13/03 -- fresh-primary self-heal inherits the
                        # investigation's strategy_family so the resurrected
                        # branch lands in the right strategy bucket instead
                        # of the NULL/empty bucket the dormancy audit found.
                        strategy_family=inv.strategy_family,
                        case_state_json=inherited_case_state,
                        turn_count=inherited_turn_count,
                    )
                    if prior_primary is not None:
                        merge_branch_recovery_state(
                            branch, branch_recovery_kwargs(prior_primary),
                        )
                    uow.session.add(branch)
                    await uow.session.flush()

                    # When the self-heal forks a fresh primary, ANY other
                    # branches in this investigation that are still ACTIVE
                    # (or PAUSED) are orphans from the prior round -- their
                    # parent primary is COMPLETED / MERGED / etc., they
                    # were never explicitly closed when the primary
                    # terminal-submitted, and now they will race the fresh
                    # branches we just spawned, write duplicate findings,
                    # and waste budget. ABANDON them with a closed_reason
                    # that points back at this fresh primary so the audit
                    # trail is debuggable.
                    #
                    # Observed live on one investigation after the
                    # 2026-05-28 self-heal: 3 fresh branches got spawned
                    # on top of 2 still-running siblings from days
                    # earlier, leaving 5 active branches plus 1 completed
                    # = 6 total instead of the expected 3. Noticed
                    # in the UI before this cleanup landed.
                    orphans = (await uow.session.exec(
                        _select(bindings.branch_model).where(
                            bindings.branch_model.investigation_id == investigation_id,
                            bindings.branch_model.id != branch.id,
                            bindings.branch_model.status.in_(
                                (BranchStatus.ACTIVE.value, BranchStatus.PAUSED.value),
                            ),
                        )
                    )).all()
                    if orphans:
                        superseded_by = branch.id
                        closed_at = utc_now()
                        for o in orphans:
                            o.status = BranchStatus.ABANDONED.value
                            o.closed_reason = (
                                f"superseded_by_reenqueue_self_heal:{superseded_by}"
                            )
                            o.closed_at = closed_at
                            uow.session.add(o)
                        _log.warning(
                            "investigation_setup: abandoned %d orphan active/paused "
                            "branches on inv=%s after fresh-primary self-heal (new "
                            "primary=%s); orphans=%s",
                            len(orphans), investigation_id, branch.id,
                            [o.id for o in orphans],
                        )
                # Primary persona: researcher. Idempotent -- only set when
                # the operator didn't pick a persona explicitly.
                # fix §177/§178 -- promote primary branches with no persona OR
                # alembic-064's 'unspecified' default to the lead-researcher
                # persona so the frontend renders 'Halvar' instead of
                # 'Unnamed branch'.
                if (
                    not branch.persona_voice
                    or branch.persona_voice == bindings.unspecified_persona_value
                ):
                    branch.persona_voice = bindings.primary_persona_value
                    uow.session.add(branch)
                # RFC-13/03 -- backfill strategy_family on the resolved
                # primary. Every pre-2026-08 API-side INSERT of the initial
                # primary branch left this column NULL, which collapsed the
                # strategy grouping. Idempotent: only fills when the row
                # still carries no family.
                if (
                    not branch.strategy_family
                    or not str(branch.strategy_family).strip()
                ) and inv.strategy_family:
                    branch.strategy_family = inv.strategy_family
                    uow.session.add(branch)

            recovery_state = merge_branch_recovery_state(branch, input)
            dispatch_visited_pass_through = recovery_state["_dispatch_visited"]
            auto_continue_count_pass_through = recovery_state["_auto_continue_count"]
            index_wait_count_pass_through = recovery_state["_index_wait_count"]
            stagnation_count_pass_through = recovery_state["_stagnation_count"]
            stagnation_prev_signature_pass_through = recovery_state[
                "_stagnation_prev_signature"
            ]
            reserve_verify_attempt_pass_through = recovery_state[
                "_reserve_verify_attempt"
            ]
            uow.session.add(branch)

            # fix §296 -- whitelist allowable prior status before flipping
            # to RUNNING. The prior unconditional flip silently overrode
            # operator-paused investigations that re-entered setup via a
            # racing dispatcher. Phase B's cursor SSOT writes '__paused__'
            # to the cursor; investigation_setup must NOT clobber that.
            # CREATED + RUNNING are the only legitimate transition sources
            # (CREATED → RUNNING on first dispatch; RUNNING → RUNNING is
            # idempotent on resume / re-enqueue).
            now = utc_now()
            allowed_prior_statuses = {
                InvestigationStatus.CREATED.value,
                InvestigationStatus.RUNNING.value,
            }
            if inv.status not in allowed_prior_statuses:
                _log.warning(
                    "investigation_setup REFUSE_FLIP inv=%s prior_status=%s "
                    "(allowed=%s) -- operator likely paused mid-setup; preserving",
                    investigation_id, inv.status, sorted(allowed_prior_statuses),
                )
            else:
                inv.status = InvestigationStatus.RUNNING.value
                if inv.first_started_at is None:
                    inv.first_started_at = inv.started_at or now
                if inv.started_at is None:
                    inv.started_at = now
            inv.updated_at = now
            uow.session.add(inv)
            await uow.commit()

        # Auto-deliberation: ensure the full 6-persona panel exists for
        # this investigation. Called on EVERY setup invocation (regardless
        # of whether the caller passed an explicit branch_id) because the
        # spawn function is idempotent: it reads all current branches,
        # keeps the best-turn-count per persona, abandons duplicates, and
        # inserts missing personas. Phase 2's task enqueue uses the queue
        # dedup so existing in-flight sibling tasks aren't duplicated.
        #
        # Prior to 2026-06-13, this was gated on `not explicit_branch_id`.
        # That gate caused a structural bug where any caller that passed
        # branch_id (`_wake_stale_branches`, the stall-recovery sweep when
        # an inv had 1+ active branches, MASVS re-enqueue paths after the
        # first task got killed mid-setup) skipped panel spawn entirely.
        # The investigation got stuck single-persona forever even though
        # the operator-configured auto_deliberation panel was supposed to
        # land. Diagnosed on three MASVS investigations --
        # all three stuck at 1 branch (halvar) after stall-recovery
        # re-enqueued them with branch_id.
        #
        # RFC-13 SETUP IDEMPOTENCY (2026-07-26): re-enqueued tasks on a
        # RUNNING investigation with an already-active branch MUST NOT
        # wipe branch state. persona_spawn.spawn_persona_siblings enforces
        # this at the reactivation guard: it only fires the fresh-slot
        # reset (``turn_count = 0``, stripped case_state, DELETE FROM
        # messages) when the WINNER branch's status is ``abandoned`` or
        # ``completed``. Active / paused branches skip that entire block.
        # Setup can therefore call spawn_fn safely on every invocation --
        # the only mutations that survive for an active branch are
        # idempotent (missing-persona INSERT, duplicate-persona abandon).
        # See persona_spawn.py "Reactivate the winner per persona" block.
        # RFC-08 pre-execution sizing seam: consult the routing learner
        # for a per-target_kind recommendation BEFORE spawning siblings
        # so a well-known target_kind + task_type can cap the panel via
        # ``spawn_persona_siblings``'s ``sizing_hint`` argument. Failure
        # of the learner NEVER blocks setup -- an unrecommended spawn
        # falls back to the full panel with a warn log.
        target_kind: str | None = None
        if (
            bindings.routing_history_provider is not None
            and bindings.target_model is not None
            and getattr(inv, "target_id", None)
        ):
            async with UnitOfWork() as _tk_uow:
                _target_row = (await _tk_uow.session.exec(
                    _select(bindings.target_model).where(
                        bindings.target_model.id == inv.target_id,
                    )
                )).first()
                if _target_row is not None:
                    target_kind = getattr(_target_row, "kind", None)
        routing_recommendation: RoutingRecommendation | None = None
        if (
            bindings.routing_history_provider is not None
            and target_kind is not None
            and target_kind.strip()
        ):
            try:
                from aila.platform.eval.routing_learner import RoutingLearner

                # Issue #161 fold-into-learner switch: when the
                # ``platform.routing_negative_feedback_enabled`` flag is
                # True, wrap the module's history provider so every
                # recommend call unions synthetic REJECT samples from
                # ``router_hard_negative`` on top of the real
                # outcome-review history. Default False; when False the
                # base provider is used byte-identically so wiring the
                # flag OFF (or leaving the retune schedule disabled)
                # keeps the pre-#161 behaviour unchanged. The registry
                # / config read isolates its own failure so a bad DB
                # row cannot silently flip the fold on.
                effective_provider = bindings.routing_history_provider
                try:
                    from aila.platform.config import PlatformConfigSchema
                    from aila.storage.registry import ConfigRegistry

                    _reg = ConfigRegistry()
                    _raw_flag = await _reg.get(
                        "platform", "routing_negative_feedback_enabled",
                    )
                    if _raw_flag is None:
                        _neg_enabled = bool(
                            PlatformConfigSchema().routing_negative_feedback_enabled,
                        )
                    elif isinstance(_raw_flag, bool):
                        _neg_enabled = _raw_flag
                    elif isinstance(_raw_flag, str):
                        _neg_enabled = _raw_flag.strip().lower() in (
                            "1", "true", "yes", "on",
                        )
                    else:
                        _neg_enabled = bool(_raw_flag)
                except (SQLAlchemyError, OSError, RuntimeError, ValueError, TypeError) as _flag_exc:
                    _log.warning(
                        "investigation_setup routing_negative_feedback "
                        "flag read failed (%s); leaving fold OFF",
                        type(_flag_exc).__name__, exc_info=_flag_exc,
                    )
                    _neg_enabled = False
                if _neg_enabled:
                    from aila.platform.routing.negative_feedback import (
                        augment_history_provider_with_hard_negatives,
                    )

                    effective_provider = (
                        augment_history_provider_with_hard_negatives(
                            bindings.routing_history_provider,
                        )
                    )

                learner = RoutingLearner()
                routing_recommendation = await learner.recommend(
                    target_kind, effective_provider,
                )
                _log.info(
                    "investigation_setup routing_recommendation inv=%s "
                    "target_kind=%s ranked=%d samples=%d seam=%s "
                    "negatives_folded=%s",
                    investigation_id, target_kind,
                    len(routing_recommendation.ranked_task_types),
                    routing_recommendation.total_samples,
                    routing_recommendation.seam_status,
                    _neg_enabled,
                )
            except (SQLAlchemyError, OSError, RuntimeError, ValueError, TypeError) as exc:
                _log.warning(
                    "investigation_setup routing_recommendation failed "
                    "inv=%s target_kind=%s: %s (falling back to full panel)",
                    investigation_id, target_kind, exc, exc_info=True,
                )
                routing_recommendation = None

        # RFC-13 wire-up (2026-08): multi-persona deliberation is
        # unconditional. The prior ``auto_deliberation_enabled`` env toggle
        # + single-branch fallback are gone; every setup pass spawns the
        # panel via the module's ``spawn_fn``. ``spawn_persona_siblings``
        # is idempotent (dedup + reactivate + insert-missing), so calling
        # it on every re-enqueue is safe.
        spawn_kwargs: dict[str, Any] = {
            "investigation_id": investigation_id,
            "primary_branch_id": branch.id,
            "team_id": inv.team_id,
        }
        if routing_recommendation is not None:
            spawn_kwargs["sizing_hint"] = routing_recommendation
        await bindings.spawn_fn(**spawn_kwargs)

        # Resolve any CVE ids in the operator's question via the module's
        # optional hook (vr resolves via NVD; malware has no CVE surface).
        cve_intel: list[dict[str, Any]] = []
        if hooks.resolve_cve_intel is not None:
            cve_intel = await hooks.resolve_cve_intel(inv.initial_question)

        # Knowledge Transfer: query the pattern catalog for techniques
        # extracted from prior investigations on similar targets. Store
        # JSON-serialisable dicts in the run context so investigation_loop
        # can thread them into the per-turn user prompt. Failure to load
        # patterns NEVER blocks setup -- every new investigation must still
        # boot even if the pattern store is empty / broken.
        applicable_patterns: list[dict[str, Any]] = []
        global _CONSECUTIVE_PATTERN_LOOKUP_FAILURES
        try:
            # fix §294 -- read every needed target column into local vars
            # BEFORE the UoW closes. The prior code dereferenced
            # target.workspace_id / target.kind / target.primary_language
            # AFTER the `async with UnitOfWork()` block exited, which
            # works today (sqlmodel attaches loaded columns to the
            # detached instance) but is silently fragile -- any future
            # lazy-load relationship on bindings.target_model, expire_on_commit
            # flip, or SQLAlchemy version bump turns those accesses into
            # DetachedInstanceError. Pull primitives out while the
            # session is still live; reference locals after.
            target_kind: str | None = None
            target_lang: str | None = None
            target_ws: str | None = None
            async with UnitOfWork() as uow:
                target = (await uow.session.exec(
                    _select(bindings.target_model).where(bindings.target_model.id == inv.target_id),
                )).first()
                if target is not None:
                    target_kind = target.kind
                    target_lang = target.primary_language
                    target_ws = target.workspace_id
            if target_ws is not None:
                query = (inv.initial_question or inv.title or "").strip()
                if query:
                    store = bindings.pattern_store_factory()
                    results = await store.applicable(
                        workspace_id=target_ws,
                        team_id=inv.team_id,
                        query=query,
                        target_kind=target_kind,
                        primary_language=target_lang,
                        k=10,
                    )
                    for r in results:
                        applicable_patterns.append(r.pattern.model_dump(mode="json"))
            _CONSECUTIVE_PATTERN_LOOKUP_FAILURES = 0  # fix §293 -- reset on success
        except (SQLAlchemyError, ImportError, OSError, RuntimeError, ValueError, TypeError) as exc:
            _CONSECUTIVE_PATTERN_LOOKUP_FAILURES += 1
            if _CONSECUTIVE_PATTERN_LOOKUP_FAILURES >= _FAILURE_ESCALATION_THRESHOLD:
                # fix §350 -- escalation now carries the traceback so on-call
                # sees the failure shape (KnowledgeService, store, DB) in
                # one line.
                _log.error(
                    "investigation_setup: pattern lookup failed %d times in a "
                    "row (last err: %s) -- escalating; check pattern_store + "
                    "KnowledgeService dependency",
                    _CONSECUTIVE_PATTERN_LOOKUP_FAILURES, exc,
                    exc_info=True,
                )
            else:
                # fix §350 -- per-occurrence warning includes traceback.
                _log.warning(
                    "investigation_setup: pattern lookup failed "
                    "(consecutive=%d): %s",
                    _CONSECUTIVE_PATTERN_LOOKUP_FAILURES, exc,
                    exc_info=True,
                )

        # RFC-12 read loop: fetch prior knowledge (audit memos, findings,
        # strategy descriptors from earlier investigations on similar
        # targets) for the RETRIEVED prompt tier. Reuses the target scope
        # resolved above. A lookup failure NEVER blocks setup -- the tier is
        # augmentation, not a boot dependency. target_ws/target_kind/
        # target_lang are function-scoped locals bound at the top of the
        # pattern try above.
        retrieved_knowledge: list[dict[str, Any]] = []
        if hooks.resolve_retrieved_knowledge is not None and target_ws is not None:
            kb_query = (inv.initial_question or inv.title or "").strip()
            if kb_query:
                try:
                    retrieved_knowledge = await hooks.resolve_retrieved_knowledge(
                        query=kb_query,
                        workspace_id=target_ws,
                        team_id=inv.team_id,
                        target_kind=target_kind,
                        primary_language=target_lang,
                        investigation_id=investigation_id,
                    )
                except (SQLAlchemyError, ImportError, OSError, RuntimeError, ValueError, TypeError) as exc:
                    _log.warning(
                        "investigation_setup: retrieved-knowledge lookup "
                        "failed inv=%s: %s", investigation_id, exc,
                        exc_info=True,
                    )
                    retrieved_knowledge = []

        _log.info(
            "investigation_setup READY investigation_id=%s branch_id=%s "
            "strategy=%s cve_intel=%d patterns=%d retrieved=%d",
            investigation_id, branch.id, inv.strategy_family, len(cve_intel),
            len(applicable_patterns), len(retrieved_knowledge),
        )

        branch_capability: str | None = None
        if bindings.module_id and branch.persona_voice:
            branch_capability = await SpecialistAgentRegistry().resolve_capability(
                bindings.module_id, branch.persona_voice,
            )

        # RFC-08: forward the routing recommendation (if any) into the
        # loop / emit states as an operator-inspectable payload. Kept
        # JSON-serializable via a plain dict so a resumed task's
        # kwargs_json round-trips through ARQ without a Pydantic
        # BaseModel dependency. None when the module supplied no
        # history provider OR the learner errored.
        routing_recommendation_payload: dict[str, Any] | None = None
        if routing_recommendation is not None:
            routing_recommendation_payload = {
                "target_kind": routing_recommendation.target_kind,
                "total_samples": routing_recommendation.total_samples,
                "seam_status": routing_recommendation.seam_status,
                "reasoning": routing_recommendation.reasoning,
                "ranked_task_types": [
                    {
                        "task_type": s.task_type,
                        "score": s.score,
                        "approval_rate": s.approval_rate,
                        "mean_cost_usd": s.mean_cost_usd,
                        "accepted": s.accepted,
                        "rejected": s.rejected,
                    }
                    for s in routing_recommendation.ranked_task_types
                ],
            }

        return StateResult(
            next_state=next_state,
            output={
                "investigation_id": investigation_id,
                "branch_id": branch.id,
                "strategy_family": inv.strategy_family,
                "auto_pilot": inv.auto_pilot,
                "cost_budget_usd": inv.cost_budget_usd,
                "team_id": inv.team_id,
                "cve_intel": cve_intel,
                "applicable_patterns": applicable_patterns,
                "retrieved_knowledge": retrieved_knowledge,
                "routing_recommendation": routing_recommendation_payload,
                # Specialist capability routing: a spawned specialist branch
                # carries the specialist name as its persona_voice; resolve it
                # back to a capability so the dispatch hub's _pick filter
                # routes it to the capability-scoped phases. Core roles
                # (researcher/critic/implementer) are not registered
                # specialists, so this resolves to None and they walk every
                # phase -- the correct all-branches dialectic.
                "_branch_capability": branch_capability,
                # RFC-13 wiring audit: forward across setup so the dispatch
                # hub picks up its walk + the cycle counter for the
                # resumed branch. Empty defaults are harmless on a fresh
                # run.
                "_dispatch_visited": dispatch_visited_pass_through,
                "_auto_continue_count": auto_continue_count_pass_through,
                "_index_wait_count": index_wait_count_pass_through,
                "_stagnation_count": stagnation_count_pass_through,
                "_stagnation_prev_signature": stagnation_prev_signature_pass_through,
                "_reserve_verify_attempt": reserve_verify_attempt_pass_through,
            },
        )

    return _handler
