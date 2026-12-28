"""Investigation setup state (M3.R-7).

Validates that the investigation + primary branch exist, marks status
as RUNNING, stamps started_at. Forwards investigation_id + branch_id to
the loop state.
"""
from __future__ import annotations

import logging
from typing import Any

from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import select as _select

from aila.modules.vr._task_queue import default_task_queue
from aila.modules.vr.contracts.branch import PersonaVoice
from aila.modules.vr.db_models import (
    VRInvestigationBranchRecord,
    VRInvestigationOutcomeRecord,
    VRInvestigationOutcomeReviewRecord,
    VRInvestigationRecord,
    VRTargetRecord,
)
from aila.modules.vr.services.cve_intel_resolver import (
    extract_cve_ids,
    resolve_cve_intel,
)
from aila.modules.vr.services.knowledge_scope import vr_knowledge_namespaces
from aila.modules.vr.services.pattern_store import PatternStore
from aila.modules.vr.services.target_staging import stage_investigation_binaries
from aila.platform.agents.branch_pool import (
    _strip_directives_from_state,
    _strip_rejected_from_state,
)
from aila.platform.config_base import ModuleConfigReader
from aila.platform.prompts.bundle_ctx import current_pinned_bundle
from aila.platform.services.knowledge import KnowledgeService
from aila.platform.services.oracle import Oracle
from aila.platform.services.specialist_registry import SpecialistAgentRegistry
from aila.platform.uow import UnitOfWork
from aila.platform.workflows.investigation_setup_base import (
    InvestigationStateBindings,
    InvestigationStateHooks,
)
from aila.platform.workflows.investigation_setup_base import (
    state_investigation_setup as _build_setup_state,
)
from aila.platform.workflows.persona_spawn import (
    spawn_persona_siblings,
    spawn_specialist_branch,
)

_BASELINE_CORE_SIBLINGS = "maddie,renzo"  # critic + implementer; halvar primary = researcher


async def _core_sibling_personas() -> tuple[PersonaVoice, ...]:
    """Config-driven core panel siblings (baseline: critic + implementer).

    Reads ``vr.core_persona_siblings`` (comma-separated persona voices) and
    resolves each to a PersonaVoice, skipping unknown names. Falls back to
    the 3-role baseline when the config is unset/None so a fresh worker that
    has not seeded the key never collapses the panel to the lone primary.
    Optional specialists are spawned on demand via the oracle, not listed
    here.
    """
    try:
        raw = await _cfg.get_str("core_persona_siblings")
    except (TypeError, ValueError):
        raw = ""
    if not raw or raw.strip().lower() == "none":
        raw = _BASELINE_CORE_SIBLINGS
    out: list[PersonaVoice] = []
    for token in raw.split(","):
        name = token.strip().lower()
        if not name:
            continue
        try:
            out.append(PersonaVoice(name))
        except ValueError:
            continue
    return tuple(out)


def _panel_from_roster(roster: dict[str, Any]) -> tuple[PersonaVoice, ...] | None:
    """Derive the panel siblings from a pinned-bundle roster (RFC-09).

    Bundles carry the roster as ``{persona_voice: {...persona-config...}}``
    (see :mod:`aila.platform.prompts.bundle_ctx`). When the roster is
    populated for the current turn the panel spawns exactly the voices
    the pin author declared, skipping the primary researcher (spawned as
    the primary branch) and any name that is not a registered
    :class:`PersonaVoice` member. Returns ``None`` when the roster is
    empty or resolves to zero valid sibling voices so the caller keeps
    the baseline panel byte-identical to today.
    """
    if not roster:
        return None
    out: list[PersonaVoice] = []
    seen: set[str] = set()
    for name in roster:
        token = str(name).strip().lower()
        if not token or token in seen:
            continue
        try:
            voice = PersonaVoice(token)
        except ValueError:
            continue
        # The primary branch already carries the researcher persona; the
        # sibling spawn iterates NON-primary voices only. Silently drop
        # a roster entry that names the primary so a pin author does not
        # have to omit it defensively.
        if voice == _PRIMARY_PERSONA:
            continue
        seen.add(token)
        out.append(voice)
    if not out:
        return None
    return tuple(out)


async def _resolve_panel_siblings() -> tuple[PersonaVoice, ...]:
    """Resolve the sibling tuple honoured by ``spawn_persona_siblings``.

    Consumes the pinned-bundle roster published on the RFC-09 ContextVar
    when a bundle version has resolved with a non-empty roster. Falls
    back to :func:`_core_sibling_personas` (the config-driven baseline)
    when the roster is empty or the bundle publishes no valid voices --
    every current bundle registers ``roster={}``, so the fallback is the
    live path today. Behaviour stays byte-identical to the pre-RFC-13
    wire-up while no roster is pinned.
    """
    from_roster = _panel_from_roster(current_pinned_bundle().roster)
    if from_roster is not None:
        return from_roster
    return await _core_sibling_personas()


# The personas assigned to the auto-spawned siblings. Primary branch
# becomes the first researcher; each entry below spawns a sibling.
#
# Core panel = the 3-role spine (configurable via vr.core_persona_siblings):
#   halvar (primary) = researcher -- propose hypotheses
#   maddie           = critic -- falsify, demand evidence
#   renzo            = implementer -- build PoCs, settle disputes
# The former 2nd-of-each-role personas (noor/yuki/wei) are no longer spawned
# by default; expert diversity comes from optional specialist agents spawned
# on demand via the oracle (request_specialist). See _core_sibling_personas.
_PRIMARY_PERSONA: PersonaVoice = PersonaVoice.HALVAR  # researcher

__all__ = ["state_investigation_setup"]

_log = logging.getLogger(__name__)
_cfg = ModuleConfigReader("vr")


# fix \u00a7293 -- module-level consecutive failure counters for the two
# best-effort lookups (CVE intel, knowledge-transfer pattern store)
# that surround the main UoW. The prior bare `except Exception` +
# `_log.warning(...)` swallowed silent infrastructure rot: a broken
# NVD mirror, a missing IntelService dependency, or a corrupted
# pattern_store could fail every investigation for hours while only
# producing WARN noise. After 5 consecutive failures on either path,
# escalate to _log.error so log destinations (Grafana / Loki) can
# page on it. Reset to 0 on each success. Module-level state is
# correct here -- counters are per-worker-process and reset on
# restart, which is the right granularity (an operator that
# restarts a worker has actively re-checked the integration).
_CONSECUTIVE_CVE_INTEL_FAILURES: int = 0
_FAILURE_ESCALATION_THRESHOLD: int = 5


_CONSECUTIVE_KB_RETRIEVAL_FAILURES: int = 0


async def _resolve_retrieved_knowledge(
    *,
    query: str,
    workspace_id: str,
    team_id: str | None,
    target_kind: str | None,
    primary_language: str | None,
    investigation_id: str | None = None,
) -> list[dict[str, Any]]:
    """Retrieve prior VR knowledge for the RFC-12 RETRIEVED prompt tier.

    Scopes to this workspace's audit memos, strategy descriptors, crash
    triage reports, config deltas, and profile specs (plus team- and
    global-scoped audit memos), through the adaptive ``retrieve_routed``
    simple path so each hit is gate-sanitised + provenance stamped.
    Never raises: a failure returns the empty degraded default and
    escalates after ``_FAILURE_ESCALATION_THRESHOLD`` consecutive faults.
    """
    del target_kind, primary_language  # scope is namespace-based, not kind-based
    global _CONSECUTIVE_KB_RETRIEVAL_FAILURES
    namespaces = vr_knowledge_namespaces(workspace_id, team_id)
    try:
        routed = await KnowledgeService().retrieve_routed(
            query=query, route="simple", limit=8, min_score=0.3,
            namespaces=namespaces,
            journal_context={
                "investigation_id": investigation_id,
                "team_id": team_id,
            } if investigation_id else None,
        )
        _CONSECUTIVE_KB_RETRIEVAL_FAILURES = 0
        return [
            {
                "namespace": h.get("namespace", ""),
                "content": h.get("sanitized_content") or h.get("content") or "",
                "score": round(float(h.get("score", 0.0) or 0.0), 3),
            }
            for h in routed.get("results", [])
        ]
    except (SQLAlchemyError, ImportError, OSError, RuntimeError, ValueError, TypeError) as exc:
        _CONSECUTIVE_KB_RETRIEVAL_FAILURES += 1
        if _CONSECUTIVE_KB_RETRIEVAL_FAILURES >= _FAILURE_ESCALATION_THRESHOLD:
            _log.error(
                "investigation_setup: KB retrieval failed %d times in a row "
                "(last err: %s) -- escalating; check KnowledgeService",
                _CONSECUTIVE_KB_RETRIEVAL_FAILURES, exc, exc_info=True,
            )
        else:
            _log.warning(
                "investigation_setup: KB retrieval failed (consecutive=%d): %s",
                _CONSECUTIVE_KB_RETRIEVAL_FAILURES, exc, exc_info=True,
            )
        return []


async def _resolve_cve_intel(question: str) -> list[dict[str, Any]]:
    """Resolve CVE ids in *question* to intel dicts (VR setup-factory hook).

    Extracts CVE ids, resolves each via the NVD-backed resolver, and
    returns the dict list. Never raises: a failure returns the empty
    degraded default and escalates to error-level logging after
    ``_FAILURE_ESCALATION_THRESHOLD`` consecutive failures.
    """
    global _CONSECUTIVE_CVE_INTEL_FAILURES
    cve_ids = extract_cve_ids(question)
    if not cve_ids:
        return []
    try:
        resolutions = await resolve_cve_intel(cve_ids)
        _CONSECUTIVE_CVE_INTEL_FAILURES = 0  # fix §293 -- reset on success
        return [r.to_dict() for r in resolutions]
    except (ImportError, OSError, RuntimeError, ValueError, TypeError) as exc:
        _CONSECUTIVE_CVE_INTEL_FAILURES += 1
        if _CONSECUTIVE_CVE_INTEL_FAILURES >= _FAILURE_ESCALATION_THRESHOLD:
            _log.error(
                "investigation_setup: CVE intel resolve failed %d times in a "
                "row (last err: %s) -- escalating; check NVD mirror + "
                "cve_intel_resolver IntelService dependency",
                _CONSECUTIVE_CVE_INTEL_FAILURES, exc, exc_info=True,
            )
        else:
            _log.warning(
                "investigation_setup: CVE intel resolve failed "
                "(consecutive=%d): %s",
                _CONSECUTIVE_CVE_INTEL_FAILURES, exc, exc_info=True,
            )
        return []


async def _completed_branches_with_pending_review(branches: list[Any]) -> set[str]:
    """Return completed branch ids that still have an unvoted draft outcome.

    The two reads cover the whole completed sibling set. Each branch keeps the
    original predicate: drafts it proposed itself do not count, and one draft
    without its review is enough to make reactivation worthwhile.
    """
    if not branches:
        return set()
    investigation_ids = list({branch.investigation_id for branch in branches})
    branch_ids = [str(branch.id) for branch in branches]
    async with UnitOfWork() as uow:
        draft_rows = (await uow.session.exec(
            _select(
                VRInvestigationOutcomeRecord.id,
                VRInvestigationOutcomeRecord.investigation_id,
                VRInvestigationOutcomeRecord.branch_id,
            ).where(
                VRInvestigationOutcomeRecord.investigation_id.in_(investigation_ids),
                VRInvestigationOutcomeRecord.state == "draft",
            ),
        )).all()
        # SQL ``branch_id != :id`` excludes NULL proposers; retain that
        # predicate when applying the per-branch exclusions in memory.
        drafts = [row for row in draft_rows if row[2] is not None]
        draft_ids = [str(row[0]) for row in drafts]
        voted: set[tuple[str, str]] = set()
        if draft_ids:
            voted = {
                (str(reviewer_id), str(outcome_id))
                for reviewer_id, outcome_id in (await uow.session.exec(
                    _select(
                        VRInvestigationOutcomeReviewRecord.reviewer_branch_id,
                        VRInvestigationOutcomeReviewRecord.outcome_id,
                    ).where(
                        VRInvestigationOutcomeReviewRecord.reviewer_branch_id.in_(branch_ids),
                        VRInvestigationOutcomeReviewRecord.outcome_id.in_(draft_ids),
                    ),
                )).all()
            }

    reactivatable: set[str] = set()
    for branch in branches:
        branch_id = str(branch.id)
        for outcome_id, draft_inv_id, proposer_branch_id in drafts:
            if str(draft_inv_id) != str(branch.investigation_id):
                continue
            if str(proposer_branch_id) == branch_id:
                continue
            if (branch_id, str(outcome_id)) not in voted:
                reactivatable.add(branch_id)
                break
    return reactivatable


# Adjudication uses the critic routing (a critical judgment call). An
# unregistered task_type would fall back to the default route, so this is safe
# even if the key is retuned or removed.
_ADJUDICATOR_TASK_TYPE = "vulnerability_research.critic"


async def _adjudicate_specialist_requests(investigation_id: str) -> None:
    """Have the oracle LLM-judge open request_specialist entries (RFC-13 gap).

    A specialist request is otherwise ratified only by a distinct sibling
    branch; on a small panel or an early pause that vote never lands and the
    request rots open, so no specialist spawns. When the
    ``oracle_specialist_adjudication`` toggle is on, the oracle judges each
    open request against the investigation's evidence and ratifies the
    warranted ones itself, so the spawn poll below sees them. Best-effort: a
    config, DB, or model failure leaves requests open for a real sibling vote.
    """
    try:
        if await _cfg.get_int("oracle_specialist_adjudication") <= 0:
            return
    except (OSError, RuntimeError, ValueError, TypeError) as exc:
        # TypeError covers int(None) when the registry cannot resolve the
        # key (schema not bootstrapped in some test/edge envs); adjudication
        # is best-effort, so skip rather than break the spawn poll.
        _log.warning(
            "oracle adjudication toggle read failed inv=%s err=%s",
            investigation_id, exc,
        )
        return
    question = ""
    try:
        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                _select(VRInvestigationRecord).where(
                    VRInvestigationRecord.id == investigation_id,
                )
            )).first()
            if inv is not None:
                question = inv.initial_question or ""
    except (OSError, RuntimeError) as exc:
        _log.warning(
            "oracle adjudication context read failed inv=%s err=%s",
            investigation_id, exc,
        )
    try:
        await Oracle().adjudicate_specialist_requests(
            investigation_id,
            task_type=_ADJUDICATOR_TASK_TYPE,
            extra_context=question,
        )
    except (OSError, RuntimeError, TimeoutError) as exc:
        _log.warning(
            "oracle specialist adjudication failed inv=%s err=%s",
            investigation_id, exc,
        )


async def _spawn_ratified_specialists(investigation_id: str) -> None:
    """Spawn ratified request_specialist capabilities not yet on the panel.

    Polls the oracle for ratified specialist capabilities, resolves each to a
    registry specialist, and spawns its branch (idempotent per persona_voice
    via spawn_specialist_branch). Self-derives the primary branch (parent)
    and team_id from the investigation so the SAME poll runs both at setup
    and at every loop-cycle entry -- a request ratified mid-run spawns on the
    next cycle, not only when the request predates setup. No-op when nothing
    is ratified or the primary branch does not exist yet.
    """
    await _adjudicate_specialist_requests(investigation_id)
    capabilities = await Oracle().ratified_specialist_capabilities(
        investigation_id,
    )
    if not capabilities:
        return
    from aila.modules.vr.workflow.task import run_vr_investigate

    async with UnitOfWork() as uow:
        inv = (await uow.session.exec(
            _select(VRInvestigationRecord).where(
                VRInvestigationRecord.id == investigation_id,
            )
        )).first()
        if inv is None:
            return
        team_id = inv.team_id
        primary = (await uow.session.exec(
            _select(VRInvestigationBranchRecord).where(
                VRInvestigationBranchRecord.investigation_id
                == investigation_id,
                VRInvestigationBranchRecord.fork_reason == "primary",
            )
        )).first()
    if primary is None:
        return
    registry = SpecialistAgentRegistry()
    for capability in capabilities:
        spec = await registry.find_by_capability("vr", capability)
        if spec is None:
            continue
        await spawn_specialist_branch(
            investigation_id,
            primary.id,
            team_id,
            specialist_name=spec.name,
            branch_model=VRInvestigationBranchRecord,
            inv_table="vr_investigations",
            task_fn=run_vr_investigate,
            track="vr",
            group_id="vr_specialist",
            task_queue=default_task_queue(),
            strip_case_state=lambda raw: _strip_rejected_from_state(
                _strip_directives_from_state(raw),
            ),
        )


async def _spawn_persona_siblings_and_enqueue(
    *,
    investigation_id: str,
    primary_branch_id: str,
    team_id: str | None,
    sizing_hint: Any = None,
) -> None:
    """Bind the shared platform persona spawn to VR models and helpers.

    The two-phase atomic spawn body lives in
    :func:`aila.platform.workflows.persona_spawn.spawn_persona_siblings`;
    VR supplies its branch model, table names, persona tuple, task
    function, ARQ track and group, and the case_state strip composition.

    ``sizing_hint`` is the pre-execution :class:`RoutingRecommendation`
    the setup handler computed via ``routing_history_provider``. It is
    forwarded verbatim to the platform spawn; None (or a hint with
    insufficient evidence) preserves the pre-RFC-08 full-panel spawn.
    """
    from aila.modules.vr.workflow.task import run_vr_investigate

    await spawn_persona_siblings(
        investigation_id,
        primary_branch_id,
        team_id,
        siblings=await _resolve_panel_siblings(),
        branch_model=VRInvestigationBranchRecord,
        inv_table="vr_investigations",
        message_table="vr_investigation_messages",
        task_fn=run_vr_investigate,
        track="vr",
        group_id="vr_auto_deliberation",
        task_queue=default_task_queue(),
        strip_case_state=lambda raw: _strip_rejected_from_state(
            _strip_directives_from_state(raw),
        ),
        reactivation_filter=_completed_branches_with_pending_review,
        sizing_hint=sizing_hint,
    )

    # On-demand specialists: spawn any ratified request_specialist
    # capabilities. Shared with the loop-cycle hook (specialist_spawn_fn) so a
    # request ratified after setup also spawns -- see
    # _spawn_ratified_specialists.
    await _spawn_ratified_specialists(investigation_id)


def _routing_history_provider_factory() -> Any:
    """Lazily build the VR routing history provider on first use.

    Deferred import: the eval helper touches LLMCostRecord + module
    outcome-review models; importing at module load pulls those into
    a top-level import chain the researcher module already crosses.
    Lazy factory keeps the setup module light and avoids adding a new
    import edge into the eval subsystem.
    """
    from aila.modules.vr.db_models import VRInvestigationOutcomeReviewRecord
    from aila.platform.eval import build_routing_history_provider

    return build_routing_history_provider(
        outcome_review_model=VRInvestigationOutcomeReviewRecord,
        branch_model=VRInvestigationBranchRecord,
        investigation_model=VRInvestigationRecord,
        target_model=VRTargetRecord,
    )


_SETUP_BINDINGS = InvestigationStateBindings(
    inv_model=VRInvestigationRecord,
    branch_model=VRInvestigationBranchRecord,
    target_model=VRTargetRecord,
    # E-1 -- the re-enqueue fork path loads the prior rejected outcome and
    # its reviewer objections from these two tables to inject a rejection-
    # feedback directive into the fresh primary branch.
    outcome_model=VRInvestigationOutcomeRecord,
    outcome_review_model=VRInvestigationOutcomeReviewRecord,
    primary_persona_value=_PRIMARY_PERSONA.value,
    unspecified_persona_value=PersonaVoice.UNSPECIFIED.value,
    spawn_fn=_spawn_persona_siblings_and_enqueue,
    pattern_store_factory=lambda: PatternStore(knowledge=KnowledgeService()),
    specialist_spawn_fn=_spawn_ratified_specialists,
    routing_history_provider=_routing_history_provider_factory(),
    module_id="vr",
)
_SETUP_HOOKS = InvestigationStateHooks(
    resolve_cve_intel=_resolve_cve_intel,
    resolve_retrieved_knowledge=_resolve_retrieved_knowledge,
    stage_target_binaries=stage_investigation_binaries,
)

# The setup handler is the platform factory bound to VR's models + hook.
state_investigation_setup = _build_setup_state(_SETUP_BINDINGS, _SETUP_HOOKS)
