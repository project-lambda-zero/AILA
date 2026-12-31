"""HonestVulnResearcher -- single-turn reasoning agent (M3.R-2).

Per the M3.R-1 schema lesson and the no-overengineering rule: this
agent runs ONE turn against the platform's existing
``CyberReasoningEngine``. The workflow state machine (M3.R-7) drives
the loop; the agent itself owns no loop, no tool execution, no
branching. Each of those is a separate later milestone.

What this commit ships:
  1. ``HonestVulnResearcher.run_turn()`` -- load branch state, build
     prompt context, call engine.decide_next_turn, absorb decision,
     persist message + updated branch state.
  2. ``run_turn`` returns a ``VulnResearcherTurnResult`` describing
     what happened (action chosen, terminal yes/no, message id).
  3. Tool calls are RECORDED as messages but NOT executed (M3.R-3 wires
     MCP adapters). Submit actions DO get persisted as VROutcome rows.

What this commit does NOT do:
  - Branching: only the primary branch is touched (M3.R-5).
  - Persona voicing: ignores branch.persona_voice (M3.R-5).
  - Cost tracking: turn count goes up but $ costs stay at 0 until the
    cost_tracker service ships (separate small commit).
  - Tool execution: tool_run decisions become tool_call messages but no
    real MCP call. M3.R-3 adapters convert the message into a real call.
  - Operator messaging interleave: operator messages stored in DB but
    agent does NOT incorporate them into context. M3.R-6 adds that.
"""
from __future__ import annotations

import json
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, ClassVar, NamedTuple

from sqlmodel import select as _select
from sqlmodel.ext.asyncio.session import AsyncSession

from aila.modules.vr._task_queue import default_task_queue
from aila.modules.vr.agents.claim_verifier import is_negative_finding_claim
from aila.modules.vr.agents.explorer_planner import maybe_run_explorer_planner
from aila.modules.vr.agents.persona_router import resolve_task_type
from aila.modules.vr.contracts import (
    OutcomeKind,
    PayloadKind,
    SenderKind,
)
from aila.modules.vr.contracts.evidence_ref import EvidenceRefList
from aila.modules.vr.contracts.outcome import outcome_polarity
from aila.modules.vr.db_models import (
    VRInvestigationBranchRecord,
    VRInvestigationMessageRecord,
    VRInvestigationOutcomeRecord,
    VRInvestigationOutcomeReviewRecord,
    VRInvestigationRecord,
    VRTargetRecord,
)
from aila.modules.vr.services.discovery_outcomes import project_discovery_outcomes
from aila.modules.vr.services.distinctness import (
    compute_distinctness_score,
    extract_candidate_text,
    extract_corpus_texts,
)
from aila.modules.vr.services.mcp_call_logger import record_call
from aila.modules.vr.services.outcome_polarity import (
    derive_outcome_polarity,
    derive_verifier_verdict,
)
from aila.modules.vr.services.outcome_review import (
    OUTCOME_STATE_APPROVED,
    OUTCOME_STATE_DRAFT,
    evaluate_quorum,
    summarize_outcome_for_review,
    upsert_review,
)
from aila.modules.vr.tools.dynamic_analysis import (
    DynamicRunTool,
    SymbolicExploreTool,
)
from aila.modules.vr.workflow.states.investigation_setup import (
    _resolve_retrieved_knowledge,
)
from aila.platform.agents.auto_steering import _normalize_acked_observable
from aila.platform.agents.prompt_sections import (
    PROMPT_CONFIDENCE_RANK,
    load_prompt_seed_from_file,
    outcome_payload,
    render_active_directives_section,
    render_available_tools_section,
    render_operator_messages_section,
    render_pattern_section,
    render_retrieved_knowledge_section,
)
from aila.platform.agents.turn_helpers import (
    decode_case_state,
)
from aila.platform.agents.turn_runner import (
    AgentTurnRunnerBase,
    UnresolvedHypGateProse,
    guard_personal_tool_decision,
)
from aila.platform.config_base import ModuleConfigReader
from aila.platform.contracts import utc_now
from aila.platform.contracts.enums import InvestigationStatus, PersonaVoice
from aila.platform.contracts.outcome_base import outcome_content_signature
from aila.platform.contracts.reasoning import (
    Hypothesis,
    ReasoningCaseState,
    ReasoningContract,
    ReasoningPromptContext,
    ReasoningTurnDecision,
    RejectedHypothesis,
)
from aila.platform.llm.prompt_layout import (
    is_prompt_layout_enabled as _is_prompt_layout_enabled,
)
from aila.platform.mcp.adapters.known_tools import KNOWN_TOOLS, tools_for_language
from aila.platform.mcp.adapters.registry import register_bridge_tools
from aila.platform.mcp.bridges.knowledge import KnowledgeBridgeTool
from aila.platform.mcp.call_log_record import McpCallLogRecord
from aila.platform.mcp.factory import make_bridge
from aila.platform.prompts import LoadedPrompt, PromptNotFoundError, PromptRegistry
from aila.platform.prompts.pinning import (
    resolve_canary_key_for_investigation,
    resolve_pinned_prompt,
)
from aila.platform.prompts.seeds import (
    VR_APK_STATIC_TEXT,
    VR_MASVS_TEXT,
    VR_NARRATIVE_TEXT,
    VR_SYNTHESIS_TEXT,
)
from aila.platform.prompts.version_store import PromptVersionStore
from aila.platform.services.context_assembler import (
    ContextSection,
    ContextTier,
)
from aila.platform.services.git_source import redact_git_source_text
from aila.platform.services.ledger import LedgerService
from aila.platform.services.reasoning import CyberReasoningEngine
from aila.platform.uow import UnitOfWork

__all__ = [
    "HonestVulnResearcher",
    "VulnResearcherError",
    "VulnResearcherTurnResult",
]

_log = logging.getLogger(__name__)
_cfg = ModuleConfigReader("vr")


_PROMPT_DIR = Path(__file__).parent / "prompts"
_REPORTING_PROMPT_DIR = Path(__file__).parent.parent / "reporting" / "prompts"


@dataclass
class VulnResearcherTurnResult:
    """What one ``run_turn`` produced.

    ``terminal`` is True when the engine chose ``submit`` -- caller
    (workflow state) should stop calling run_turn for this branch.
    """

    investigation_id: str
    branch_id: str
    turn: int
    decision: ReasoningTurnDecision
    message_id: str
    outcome_id: str | None = None
    terminal: bool = False


class VulnResearcherError(Exception):
    """Raised on fatal agent failures (branch not found, prompt missing, etc.).

    ``retryable`` is True when the underlying cause was a transient LLM
    failure (rate limit, provider overload, network) -- the workflow
    finalizer reads this to choose between auto-re-enqueue and
    marking the investigation FAILED.
    """

    def __init__(self, message: str, *, retryable: bool = False) -> None:
        super().__init__(message)
        self.retryable = retryable


class HonestVulnResearcher(AgentTurnRunnerBase):
    """Single-branch reasoning agent.

    Construction takes the reasoning engine + identifiers. The engine
    can be swapped for a fake in tests (tests inject a stub with the
    same ``decide_next_turn`` + ``absorb`` shape).
    """

    def __init__(
        self,
        reasoning_engine: CyberReasoningEngine,
        investigation_id: str,
        branch_id: str,
        cve_intel: list[dict[str, Any]] | None = None,
        applicable_patterns: list[dict[str, Any]] | None = None,
        retrieved_knowledge: list[dict[str, Any]] | None = None,
    ) -> None:
        self._engine = reasoning_engine
        self.investigation_id = investigation_id
        self.branch_id = branch_id
        self._cve_intel = list(cve_intel or [])
        self._applicable_patterns = list(applicable_patterns or [])
        # RFC-12 read loop: prior knowledge (audit memos, findings, strategy
        # descriptors) resolved at setup for the RETRIEVED prompt tier.
        self._retrieved_knowledge = list(retrieved_knowledge or [])
        # RFC-12 Phase 1 per-pivot refresh: the focus hash last retrieved on,
        # so a turn only re-queries the knowledge base when the branch's live
        # focus actually changed (bounds cost to real pivots).
        self._last_retrieval_focus: int | None = None
        # Issue #148: fuzz coverage/crash observables consumed this turn by
        # _consume_pending_operator_messages, merged into case_state by
        # _inject_promotion_directives before the kill-criteria scan.
        self._pending_fuzz_observables: dict[str, str] = {}
        # Wave-2 submit decisions already settled by each gate, keyed by
        # turn. In-memory only: the researcher lives for one branch run.
        self._settled_wave2_gates: dict[str, int] = {}
        # Rejection each gate returned on the turn it settled (turn, decision).
        # Same-turn re-entry replays it instead of re-deciding.
        self._wave2_rejections: dict[str, tuple[int, ReasoningTurnDecision]] = {}

    async def _post_ledger_writes(
        self,
        decision: ReasoningTurnDecision,
        turn_number: int,
        session: AsyncSession,
        case_state: ReasoningCaseState,
    ) -> None:
        await super()._post_ledger_writes(
            decision, turn_number, session, case_state,
        )
        await project_discovery_outcomes(self.investigation_id, session=session)

    def _resolve_live_hypotheses_on_terminal(
        self,
        *,
        case_state: ReasoningCaseState,
        turn_number: int,
        outcome_kind: str,
    ) -> None:
        if outcome_polarity(outcome_kind) != "negative":
            super()._resolve_live_hypotheses_on_terminal(
                case_state=case_state,
                turn_number=turn_number,
                outcome_kind=outcome_kind,
            )
            return
        seen = {hypothesis.id for hypothesis in case_state.rejected}
        for hypothesis in case_state.hypotheses:
            if hypothesis.id in seen:
                continue
            case_state.rejected.append(RejectedHypothesis(
                id=hypothesis.id,
                claim=hypothesis.claim,
                reason=(
                    f"disproven at turn {turn_number} by terminal "
                    f"{outcome_kind} negative settlement"
                ),
            ))
            seen.add(hypothesis.id)
        case_state.hypotheses = []

    # ---- AgentTurnRunnerBase config + hooks (RFC-03 Phase 7) -----------
    _LOG_LABEL = "vuln_researcher"
    _unresolved_hyp_gate_prose = UnresolvedHypGateProse(
        headline=(
            "*** GRACEFUL STOP BLOCKED - UNRESOLVED LIVE HYPOTHESES ***\n"
        ),
        action=(
            "You are trying to STOP (submit) while {count} live "
            "hypotheses are still unresolved. You CANNOT stop this "
            "investigation until every live hypothesis is resolved -- "
            "confirmed into the finding or rejected with evidence. A "
            "dangling hypothesis means the panel has not actually settled "
            "the question, and the operator cannot tell which claims your "
            "finding addresses.\n"
        ),
    )
    _error_cls = VulnResearcherError
    _result_cls = VulnResearcherTurnResult
    _message_model = VRInvestigationMessageRecord
    # RFC-24 step 3 -- scopes the RETRIEVED-tier populator to this
    # module's observation namespace (``vr.observation.workspace.<id>*``).
    _MODULE_ID = "vr"
    _branch_model = VRInvestigationBranchRecord
    _OUTCOME_STATE_APPROVED = OUTCOME_STATE_APPROVED

    # ---- Defense-check submit gate vocabulary (RFC #94, issue #136) ----
    # Function names the gate expects to see in the branch's
    # ``read_function`` history before an overflow / allocation claim
    # submits. Migrated out of ``platform/agents/submit_gates.py`` so
    # the platform reasoning layer never carries FFmpeg / nginx /
    # kernel / libc / OpenSSL / GLib domain vocabulary.
    known_allocators: ClassVar[frozenset[str]] = frozenset({
        # FFmpeg
        "av_malloc", "av_mallocz", "av_calloc", "av_realloc",
        "av_fast_realloc", "av_buffer_alloc", "av_frame_get_buffer",
        "av_realloc_f", "av_malloc_array", "av_calloc_array",
        # libc / POSIX
        "malloc", "calloc", "realloc", "reallocarray",
        # nginx
        "ngx_palloc", "ngx_pnalloc", "ngx_pcalloc", "ngx_alloc",
        # Apache httpd
        "apr_palloc", "apr_pcalloc",
        # OpenSSL
        "OPENSSL_malloc", "OPENSSL_zalloc", "CRYPTO_malloc",
        # GLib
        "g_malloc", "g_malloc0", "g_new", "g_new0",
        # Linux kernel
        "kmalloc", "kzalloc", "kcalloc", "vmalloc",
        # Go (via cgo or audit-mcp representation)
        "make", "append",
    })
    known_input_readers: ClassVar[frozenset[str]] = frozenset({
        # FFmpeg I/O
        "avio_r8", "avio_rb16", "avio_rb32", "avio_rb64",
        "avio_rl16", "avio_rl32", "avio_rl64",
        # FFmpeg bitstream
        "get_bits", "get_bits_long", "get_bits1", "show_bits",
        "get_bits_le", "get_sbits",
        # FFmpeg bytestream
        "bytestream2_get_le16", "bytestream2_get_le32",
        "bytestream2_get_be16", "bytestream2_get_be32",
        "bytestream2_get_byte",
        # Generic read macros
        "AV_RL16", "AV_RL32", "AV_RB16", "AV_RB32",
        "AV_RL64", "AV_RB64",
        # Network / protocol
        "recv", "read", "fread",
    })

    async def _load_turn_config(self) -> None:
        self._unresolved_hyp_reject_cap = await _cfg.get_int("unresolved_hyp_reject_cap")
        self._draft_pending_reject_cap = await _cfg.get_int("draft_pending_reject_cap")
        self._already_voted_reject_cap = self._draft_pending_reject_cap
        self._sibling_open_hyp_reject_cap = await _cfg.get_int(
            "sibling_open_hyp_reject_cap",
        )
        self._promote_confirmed_findings = await _cfg.get_bool(
            "promote_confirmed_findings",
        )
        # Wave-2 deferred/partial VR-truth gates (issues #247, #249,
        # #251, #254, #256). Each knob is defined in
        # ``aila.modules.vr.config_schema.VRConfigSchema``.
        self._require_confirmed_evidence_on_positive_submit = (
            await _cfg.get_bool(
                "require_confirmed_evidence_on_positive_submit",
            )
        )
        self._contradiction_gate_enabled = await _cfg.get_bool(
            "contradiction_gate_enabled",
        )
        self._tool_telemetry_crosscheck_enabled = await _cfg.get_bool(
            "tool_telemetry_crosscheck_enabled",
        )
        self._tool_work_floor_probes = await _cfg.get_int(
            "tool_work_floor_probes",
        )
        self._kill_criterion_scan_cap = await _cfg.get_int(
            "kill_criterion_scan_cap",
        )
        self._kill_criterion_overlap_threshold = await _cfg.get_float(
            "kill_criterion_overlap_threshold",
        )
        self._distinctness_score_enabled = await _cfg.get_bool(
            "distinctness_score_enabled",
        )

    async def _build_recall_fetcher(
        self, recall_keys: list[str],
    ) -> Callable[[str], str | None] | None:
        """Rehydrate recalled observable bodies from the VR message store.

        Reads the branch's message rows and pulls the reserved
        ``_observable_bodies`` payload key that
        :meth:`ToolExecutorHelpersBase._persist_result_and_observables`
        writes on every successful tool result. The pre-load scan is
        scoped to the requested ``recall_keys`` -- once every key has a
        hit, the walk stops early -- so a recall of 3 keys on a
        1000-message branch typically touches only the last few rows.

        Returns ``dict.get`` (a sync callable) so the platform absorb
        branch can rehydrate observables without an await; recall keys
        the message history cannot satisfy simply return ``None`` and
        absorb injects a short not-available marker under them.
        """
        wanted = {k for k in recall_keys if isinstance(k, str) and k}
        if not wanted:
            return None
        hydrated: dict[str, str] = {}
        # Newest first so recent bodies win when the same key was
        # written across multiple turns; the loop breaks as soon as every
        # requested key has been resolved.
        async with UnitOfWork() as uow:
            rows = (await uow.session.exec(
                _select(VRInvestigationMessageRecord)
                .where(VRInvestigationMessageRecord.investigation_id == self.investigation_id)
                .where(VRInvestigationMessageRecord.superseded_at.is_(None))
                .order_by(VRInvestigationMessageRecord.created_at.desc())
            )).all()
        for row in rows:
            if not wanted:
                break
            try:
                payload = json.loads(row.payload_json or "{}")
            except (ValueError, TypeError):
                continue
            bodies = payload.get("_observable_bodies")
            if not isinstance(bodies, dict):
                continue
            # Copy only the keys we still need; skip empties / non-strings.
            for key in list(wanted):
                body = bodies.get(key)
                if isinstance(body, str) and body:
                    hydrated[key] = body
                    wanted.discard(key)
        if not hydrated:
            # A branch that never wrote _observable_bodies (backfilled
            # investigation from before this landed, or a fresh branch
            # whose messages predate any tool result) -- return None so
            # absorb emits the not-available marker instead of pretending
            # we tried.
            return None
        return hydrated.get

    def _extra_user_prompt_kwargs(self) -> dict[str, Any]:
        return {
            "cve_intel": self._cve_intel,
            "retrieved_knowledge": self._retrieved_knowledge,
        }

    async def _refresh_retrieved_knowledge(
        self,
        *,
        inv: Any,
        target_snapshot: dict[str, Any] | None,
        case_state: Any,
        turn_number: int,
    ) -> None:
        """RFC-12 Phase 1: re-retrieve prior knowledge on the branch's live focus.

        Derives the query from the branch's live hypotheses (the current
        pivot). When that focus differs from the last retrieval, it re-runs
        the setup-time resolver so the RETRIEVED prompt tier tracks what the
        branch is investigating now rather than the boot question. Skips when
        there is no live focus yet (setup retrieval stands), when the focus is
        unchanged, or when no workspace id is resolvable. The resolver is
        best-effort and never raises into the turn.

        Wave-3 explorer/planner hook (issue #95): before the RFC-12
        retrieval refresh, run the VR-scoped explorer/planner pass
        gated on ``platform.vr_explorer_enabled`` (env
        ``AILA_PLATFORM_VR_EXPLORER_ENABLED``). When the flag is OFF
        (default), :func:`maybe_run_explorer_planner` returns before
        any DB read / LLM construction / observable write, so this
        method's behaviour is byte-identical to today. When the flag
        is ON, the helper injects a ``_directive.explorer_top_lead``
        observable that the prompt's active-directives section
        surfaces on the next turn, except on a submit-locked branch
        (any submit-gate reject counter positive), where it makes no
        explorer call and clears the stale lead.
        """
        await maybe_run_explorer_planner(
            investigation_id=self.investigation_id,
            branch_id=self.branch_id,
            case_state=case_state,
            turn_number=turn_number,
        )

        claims = [
            h.claim for h in (case_state.hypotheses or [])
            if getattr(h, "claim", None)
        ]
        if not claims:
            return
        focus = "; ".join(claims[:3])
        focus_hash = hash(focus)
        if focus_hash == self._last_retrieval_focus:
            return
        workspace_id = (target_snapshot or {}).get("workspace_id")
        if not workspace_id:
            return
        self._retrieved_knowledge = await _resolve_retrieved_knowledge(
            query=focus,
            workspace_id=workspace_id,
            team_id=inv.team_id,
            target_kind=(target_snapshot or {}).get("kind"),
            primary_language=(target_snapshot or {}).get("primary_language"),
            investigation_id=self.investigation_id,
        )
        self._last_retrieval_focus = focus_hash

    def _review_vote_and_comment(self, decision: Any) -> tuple[str, str]:
        """Resolve the effective (vote, comment) for an outcome review.

        Overrides the platform default so ``not_ready`` is recognized as
        a first-class VR review vote: the comment (or ``reasoning``
        fallback) is treated as the STATED BLOCKER and rides on the
        review row so operators + the proposing branch can read why
        this branch declined to approve or reject yet. Empty blocker
        is preserved verbatim (not downgraded) because the
        not_ready-recorded directive stamped by the runner already
        surfaces the missing blocker on the next prompt.

        Every other vote (approve / reject / request_edit / abstain)
        delegates to the platform base, which handles the empty-
        rationale reject -> abstain downgrade uniformly across modules.
        """
        raw_vote = decision.review_vote or "abstain"
        if raw_vote == "not_ready":
            return (
                "not_ready",
                (decision.review_comment or decision.reasoning or "").strip(),
            )
        return super()._review_vote_and_comment(decision)

    async def _dispatch_approved_outcome(self, outcome_id: str) -> None:
        # Deferred import: workflow.task imports the researcher module.
        from aila.modules.vr.workflow.task import run_vr_outcome_dispatch
        await default_task_queue().submit(
            track="vr",
            fn=run_vr_outcome_dispatch,
            kwargs={"outcome_id": outcome_id},
            group_id="vr_dispatcher",
        )


    async def _load(
        self,
    ) -> tuple[
        VRInvestigationRecord,
        VRInvestigationBranchRecord,
        dict[str, Any],
    ]:
        """Load investigation + branch + a snapshot of the primary target.

        Target snapshot has the fields the agent needs to pick the
        right MCP family + ground its reasoning:
          kind, display_name, primary_language, secondary_languages,
          analysis_state, descriptor (repo_url / upload_filename /
          binary_id / etc.), capability_profile.applicable_mcp_servers,
          capability_profile.applicable_fuzzing_engines,
          capability_profile.functions_of_interest (top 10),
          mcp_handles (audit_mcp_index_id / binary_id) so the agent
          knows what to pass to the bridge.
        """
        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                _select(VRInvestigationRecord).where(
                    VRInvestigationRecord.id == self.investigation_id,
                )
            )).first()
            if inv is None:
                raise VulnResearcherError(
                    f"investigation {self.investigation_id} not found",
                )
            branch = (await uow.session.exec(
                _select(VRInvestigationBranchRecord).where(
                    VRInvestigationBranchRecord.id == self.branch_id,
                )
            )).first()
            if branch is None:
                raise VulnResearcherError(
                    f"branch {self.branch_id} not found",
                )
            if branch.investigation_id != self.investigation_id:
                raise VulnResearcherError(
                    f"branch {self.branch_id} does not belong to investigation "
                    f"{self.investigation_id}",
                )
            target_snapshot: dict[str, Any] = {}
            if inv.target_id:
                target = (await uow.session.exec(
                    _select(VRTargetRecord).where(
                        VRTargetRecord.id == inv.target_id,
                    )
                )).first()
                if target is not None:
                    target_snapshot = self._snapshot_target(target)
            return inv, branch, target_snapshot

    async def _load_prior_outcomes(self) -> list[dict[str, Any]]:
        """Load every prior VRInvestigationOutcomeRecord for this investigation,
        oldest first. Used by ``_build_user_prompt`` to render a
        ``# Prior submissions`` section so the agent doesn't re-derive
        the same root cause on every re-enqueue.
        """
        async with UnitOfWork() as uow:
            rows = (await uow.session.exec(
                _select(VRInvestigationOutcomeRecord)
                .where(
                    VRInvestigationOutcomeRecord.investigation_id == self.investigation_id,
                    VRInvestigationOutcomeRecord.superseded_at.is_(None),
                )
                .order_by(VRInvestigationOutcomeRecord.created_at.asc()),
            )).all()
            # E-1 -- load the sibling reviews for these outcomes so the
            # prompt can show WHY a prior submission was refuted. Without
            # feeding the rejection comments forward, a re-enqueued branch
            # re-derives and re-submits the same rejected finding.
            reviews_by_outcome: dict[str, list[dict[str, Any]]] = {}
            outcome_ids = [row.id for row in rows]
            if outcome_ids:
                review_rows = (await uow.session.exec(
                    _select(VRInvestigationOutcomeReviewRecord)
                    .where(
                        VRInvestigationOutcomeReviewRecord.outcome_id.in_(outcome_ids),
                    )
                    .order_by(VRInvestigationOutcomeReviewRecord.created_at.asc()),
                )).all()
                for rr in review_rows:
                    reviews_by_outcome.setdefault(rr.outcome_id, []).append({
                        "reviewer_persona": rr.reviewer_persona,
                        "vote": rr.vote,
                        "comment": rr.comment or "",
                    })
        out: list[dict[str, Any]] = []
        for row in rows:
            try:
                payload = json.loads(row.payload_json or "{}")
            except (ValueError, TypeError):
                payload = {}
            out.append({
                "outcome_id": row.id,
                "branch_id": row.branch_id,
                "outcome_kind": row.outcome_kind,
                "confidence": row.confidence,
                "state": row.state,
                "dispatch_status": row.dispatch_status,
                "content_signature": row.content_signature,
                "is_projection": row.id.startswith("ledger-discovery-"),
                "ledger_discovery_id": payload.get("ledger_discovery_id"),
                "ledger_discovery_ids": payload.get("ledger_discovery_ids") or [],
                "review_state": payload.get("review_state") or "canonical",
                "created_at": row.created_at.isoformat() if row.created_at else None,
                "answer": payload.get("answer") or "",
                "variant_hunt_orders": payload.get("variant_hunt_orders") or [],
                "affected_components": payload.get("affected_components") or [],
                "reviews": reviews_by_outcome.get(row.id, []),
            })
        return out

    async def _load_sibling_context(self) -> list[dict[str, Any]]:
        """Load active sibling branches' latest case_state + last outcome.

        Each entry: {branch_id, persona_voice, turn_count, hypotheses,
        rejected, key_observables, terminal_outcome}. Used by
        _build_user_prompt to inject a '# Sibling deliberations'
        section so this branch can REACT to what other personas have
        hypothesised/concluded. This is what makes adversarial
        deliberation real: HALVAR proposes -> MADDIE sees it next
        turn and counter-proposes -> HALVAR sees counter the turn
        after.
        """
        async with UnitOfWork() as uow:
            siblings = (await uow.session.exec(
                _select(VRInvestigationBranchRecord)
                .where(VRInvestigationBranchRecord.investigation_id == self.investigation_id)
                .where(VRInvestigationBranchRecord.id != self.branch_id)
                .order_by(VRInvestigationBranchRecord.created_at.asc()),
            )).all()
            out: list[dict[str, Any]] = []
            for s in siblings:
                terminal = (await uow.session.exec(
                    _select(VRInvestigationOutcomeRecord)
                    .where(VRInvestigationOutcomeRecord.investigation_id == self.investigation_id)
                    .where(VRInvestigationOutcomeRecord.branch_id == s.id)
                    .where(VRInvestigationOutcomeRecord.superseded_at.is_(None))
                    .order_by(VRInvestigationOutcomeRecord.created_at.desc())
                    .limit(1),
                )).first()
                # Recent activity -- last N engine-authored messages for
                # the sibling branch, most-recent-first. Case_state alone
                # cannot signal "sibling has been posting" when the
                # sibling's turn_count is stuck (e.g. a mid-turn retry
                # storm) or when successive turns rewrite the same
                # hypothesis in place: hypotheses/observables look
                # identical between turns and the reader infers silence.
                # Wall-clock timestamps + tool identifiers survive both
                # failure modes, so a peer that posted repeatedly at
                # frozen turn=N is still visibly active.
                recent_msg_rows = (await uow.session.exec(
                    _select(VRInvestigationMessageRecord)
                    .where(VRInvestigationMessageRecord.branch_id == s.id)
                    .where(VRInvestigationMessageRecord.sender_kind == SenderKind.ENGINE.value)
                    .where(VRInvestigationMessageRecord.superseded_at.is_(None))
                    .order_by(VRInvestigationMessageRecord.created_at.desc())
                    .limit(6),
                )).all()
                recent_activity: list[dict[str, Any]] = []
                for m in recent_msg_rows:
                    try:
                        mp = json.loads(m.payload_json or "{}")
                    except (ValueError, TypeError):
                        mp = {}
                    tool_name = ""
                    summary = ""
                    is_error = False
                    if m.payload_kind == PayloadKind.TOOL_CALL.value:
                        raw_cmd = mp.get("command")
                        if isinstance(raw_cmd, str) and raw_cmd:
                            try:
                                cmd = json.loads(raw_cmd)
                            except (ValueError, TypeError):
                                cmd = {}
                            if isinstance(cmd, dict):
                                tool_name = str(cmd.get("tool") or "")
                    else:
                        is_error = bool(mp.get("is_error"))
                        text = mp.get("text")
                        if isinstance(text, str):
                            summary = text.strip().splitlines()[0][:200] if text.strip() else ""
                    recent_activity.append({
                        "at_turn": m.at_turn,
                        "created_at": m.created_at.isoformat() if m.created_at else "",
                        "payload_kind": m.payload_kind,
                        "tool_name": tool_name,
                        "summary": summary,
                        "is_error": is_error,
                    })
                cs = decode_case_state(s.case_state_json)
                t_payload: dict[str, Any] | None = None
                if terminal is not None:
                    try:
                        tp = json.loads(terminal.payload_json or "{}")
                    except (ValueError, TypeError):
                        tp = {}
                    t_payload = {
                        "outcome_id": terminal.id,
                        "branch_id": terminal.branch_id,
                        "outcome_kind": terminal.outcome_kind,
                        "confidence": terminal.confidence,
                        "state": terminal.state,
                        "dispatch_status": terminal.dispatch_status,
                        "content_signature": terminal.content_signature,
                        "is_projection": terminal.id.startswith("ledger-discovery-"),
                        "ledger_discovery_id": tp.get("ledger_discovery_id"),
                        "review_state": tp.get("review_state") or "canonical",
                        "answer": (tp.get("answer") or "")[:1500],
                        "variant_hunt_orders_count": len(tp.get("variant_hunt_orders") or []),
                    }
                hyps = [
                    {"id": h.id, "claim": h.claim[:240]}
                    for h in (cs.hypotheses or [])[:5]
                ]
                rej = [
                    {"id": h.id, "claim": h.claim[:160]}
                    for h in (cs.rejected or [])[:5]
                ]
                key_obs: dict[str, Any] = {}
                # Tool-prefix cache observables: surface them all so this
                # branch sees what siblings already fetched (function bodies
                # covering audit_mcp:read_function.source.*, semantic_search
                # results, etc.). Each value preview-capped to 600 chars
                # so the sibling section doesn't dominate the prompt;
                # full body remains in the SIBLING's own case_state.
                tool_obs: dict[str, str] = {}
                for k, v in (cs.observables or {}).items():
                    if not isinstance(v, (str, int, float, bool)):
                        continue
                    if k.startswith("audit_mcp:") or k.startswith("audit_mcp.") \
                            or k.startswith("rea:") or k.startswith("rea.") \
                            or k.startswith("reverser_belt:") \
                            or k.startswith("reverser_belt."):
                        tool_obs[k] = str(v)[:5000]
                    elif not k.startswith("_"):
                        key_obs[k] = str(v)[:240]
                        if len(key_obs) >= 8:
                            break
                out.append({
                    "branch_id": s.id,
                    "persona_voice": s.persona_voice or "(none)",
                    "turn_count": s.turn_count,
                    "hypotheses": hyps,
                    "rejected": rej,
                    "key_observables": key_obs,
                    "tool_observables": tool_obs,
                    "recent_activity": recent_activity,
                    "terminal_outcome": t_payload,
                })
            return out


    @staticmethod
    def _snapshot_target(target: Any) -> dict[str, Any]:
        """Compact dict the prompt builder renders."""
        try:
            descriptor = json.loads(target.descriptor_json or "{}")
        except (ValueError, TypeError):
            descriptor = {}
        for url_key in ("repo_url", "download_url"):
            value = descriptor.get(url_key)
            if isinstance(value, str) and value:
                descriptor[url_key] = redact_git_source_text(value)
        try:
            capability = json.loads(target.capability_profile_json or "{}")
        except (ValueError, TypeError):
            capability = {}
        try:
            handles = json.loads(target.mcp_handles_json or "{}")
        except (ValueError, TypeError):
            handles = {}
        try:
            secondary = json.loads(target.secondary_languages_json or "[]")
        except (ValueError, TypeError):
            secondary = []
        # F-4: android_apk targets carry their APK path in the
        # descriptor (set by POST /vr/targets/upload-apk). The F-2
        # RULE line and the renderer's mcp_handles loop both read
        # `handles["android_mcp_apk_path"]`, so surface it under that
        # key here. Synthesizing at snapshot-build time covers rows
        # ingested before this commit without requiring a stage
        # re-run, and keeps the on-disk handles dict as a pure record
        # of stage outputs (apk_path is a descriptor echo, not a
        # stage output).
        kind_str = str(target.kind or "").lower()
        if kind_str == "android_apk" and not handles.get("android_mcp_apk_path"):
            apk_path = descriptor.get("apk_path")
            if isinstance(apk_path, str) and apk_path:
                handles["android_mcp_apk_path"] = apk_path
        if kind_str == "android_apk":
            static_full = handles.get("android_mcp_static_summary")
            if isinstance(static_full, dict) and static_full:
                # fix §268 -- ``android_mcp_static_summary`` now stores a
                # pointer + pre-computed digest under ``mcp_handles_json``
                # rather than the full 1-2MB static-summary payload. The
                # pre-computed digest already carries every field this
                # block produces (scalar keys + ``*_count`` integers),
                # so when the pointer fields are present we just strip
                # the ``_artifact_*`` metadata and keep the rest. The
                # legacy inline-full form falls through to the original
                # ``len()``-style projection.
                if "_artifact_path" in static_full:
                    digest = {
                        k: v
                        for k, v in static_full.items()
                        if not k.startswith("_artifact")
                    }
                else:
                    digest = {}
                    for k in ("package", "version_name", "version_code", "min_sdk", "target_sdk", "signing_scheme"):
                        if static_full.get(k) is not None:
                            digest[k] = static_full[k]
                    for k in ("permissions", "dangerous_permissions", "exported_activities", "exported_services", "exported_receivers", "exported_providers", "native_libs", "certificates"):
                        v = static_full.get(k)
                        if isinstance(v, list):
                            digest[f"{k}_count"] = len(v)
                handles["android_mcp_static_summary"] = digest
        return {
            "id": target.id,
            "workspace_id": target.workspace_id,
            "kind": target.kind,
            "display_name": target.display_name,
            "primary_language": target.primary_language or "",
            "secondary_languages": secondary,
            "analysis_state": target.analysis_state,
            "analysis_state_message": getattr(target, "analysis_state_message", None) or "",
            "descriptor": descriptor,
            "applicable_mcp_servers": list(capability.get("applicable_mcp_servers") or []),
            "applicable_fuzzing_engines": list(capability.get("applicable_fuzzing_engines") or []),
            "applicable_strategies": list(capability.get("applicable_strategies") or []),
            "functions_of_interest": list(capability.get("functions_of_interest") or [])[:10],
            "attack_surface": list(capability.get("attack_surface") or [])[:10],
            "mitigations": capability.get("mitigations") or {},
            "mcp_handles": handles,
        }

    def _build_user_prompt(
        self,
        *,
        inv: VRInvestigationRecord,
        branch: VRInvestigationBranchRecord,
        case_state: ReasoningCaseState,
        turn: int,
        pending_operator_messages: list[dict[str, Any]] | None = None,
        cve_intel: list[dict[str, Any]] | None = None,
        target_snapshot: dict[str, Any] | None = None,
        tool_specs: dict[str, list[dict[str, Any]]] | None = None,
        prior_outcomes: list[dict[str, Any]] | None = None,
        sibling_context: list[dict[str, Any]] | None = None,
        applicable_patterns: list[dict[str, Any]] | None = None,
        retrieved_knowledge: list[dict[str, Any]] | None = None,
    ) -> str:
        """Render the per-turn user prompt through the RFC-24 tiered
        assembler.

        Assembles the same content the previous hand-rolled f-string
        emitted -- operator messages, active directives, investigation
        header, target snapshot, CVE intel, applicable patterns, case
        model, prior submissions, sibling context, available tools,
        instruction -- but tags each block with a
        :class:`ContextTier` so the platform assembler can fit the
        prompt to the platform-configured token budget when the case
        state grows past a comfortable size.

        Tier assignment:

        * ``PINNED`` -- operator messages, active directives, the
          investigation header (title + kind + question + target),
          the target snapshot, the available-tools catalog, and the
          trailing instruction line. These are operator-authoritative
          or hard preconditions for the agent to produce a valid
          decision; the assembler NEVER drops them, and a genuinely
          oversized PINNED tier surfaces as
          :class:`PinnedOverflowError` at the engine boundary.
        * ``LIVE`` -- the rendered case model (contract + live
          hypotheses + tool-reading INDEX + full-body tool readings +
          agent scratchpad + ledger board). ``render_case_model`` no
          longer applies display caps; the whole block either fits
          or drops as one, and trimmed tool bodies remain reachable
          through the recall action's durable-history backing.
        * ``RECENT`` -- CVE intel, applicable patterns, prior
          submissions, sibling context. All carry a short summary
          fallback so a tight budget keeps a breadcrumb for the
          agent rather than dropping the block outright.

        Section INSERTION ORDER matches the historical concatenation
        (operator -> directives -> header -> target -> CVE -> patterns
        -> case_model -> priors -> siblings -> tools -> instruction)
        so operators reading raw prompts see the same top-to-bottom
        layout they always have.
        """
        case_model = self._engine.render_case_model(case_state)
        secondary_refs = json.loads(inv.secondary_target_refs_json or "[]")
        secondary_str = (
            ", ".join(str(r) for r in secondary_refs) if secondary_refs else "(none)"
        )

        pending_ops = pending_operator_messages or []
        cve_entries = cve_intel or []
        priors = prior_outcomes or []
        siblings = sibling_context or []
        patterns = applicable_patterns or []
        retrieved = retrieved_knowledge or []
        target_kind = (target_snapshot or {}).get("kind")
        primary_language = (target_snapshot or {}).get("primary_language")

        # #155: the header body is split into a stable prefix
        # (investigation-wide facts that do NOT change turn-to-turn)
        # and a dynamic suffix (turn + branch marker). When
        # ``prompt_layout_enabled`` is on, the reorder pass below places
        # the stable prefix in the immutable segment so provider prompt
        # caches stay warm across turns. When the flag is off, the two
        # halves are concatenated with the original two-newline
        # separator so the assembled body is byte-identical to
        # pre-#155.
        header_body_stable = (
            "# Investigation\n"
            "\n"
            f"Title: {inv.title}\n"
            f"Kind: {inv.kind}\n"
            f"Question: {inv.initial_question}\n"
            f"Primary target: {inv.target_id}\n"
            f"Secondary targets: {secondary_str}\n"
            f"Strategy: {inv.strategy_family}"
        )
        header_body_dynamic = (
            f"Turn: {turn}\n"
            f"Branch: {branch.id} (persona: {branch.persona_voice or 'none'})"
        )
        header_body = (
            header_body_stable + "\n" + header_body_dynamic
        )

        sections: list[ContextSection] = []

        operator_section = render_operator_messages_section(pending_ops)
        if operator_section:
            sections.append(ContextSection(
                tier=ContextTier.PINNED,
                label="operator_messages",
                body=operator_section.rstrip("\n"),
                droppable=False,
            ))

        directive_section = render_active_directives_section(case_state)
        if directive_section:
            sections.append(ContextSection(
                tier=ContextTier.PINNED,
                label="active_directives",
                body=directive_section.rstrip("\n"),
                droppable=False,
            ))

        sections.append(ContextSection(
            tier=ContextTier.PINNED,
            label="investigation_header",
            body=header_body,
            droppable=False,
        ))

        target_section = _render_target_snapshot_section(target_snapshot or {})
        if target_section:
            sections.append(ContextSection(
                tier=ContextTier.PINNED,
                label="target_snapshot",
                body=target_section.rstrip("\n"),
                droppable=False,
            ))

        cve_intel_section = _render_cve_intel_section(cve_entries)
        if cve_intel_section:
            sections.append(ContextSection(
                tier=ContextTier.RECENT,
                label="cve_intel",
                body=cve_intel_section.rstrip("\n"),
                summary=(
                    f"# External CVE intel: {len(cve_entries)} entries "
                    "elided for budget (recall via prior context if needed)"
                ),
            ))

        pattern_section = render_pattern_section(patterns)
        if pattern_section:
            sections.append(ContextSection(
                tier=ContextTier.RECENT,
                label="applicable_patterns",
                body=pattern_section.rstrip("\n"),
                summary=(
                    f"# Applicable patterns: {len(patterns)} entries "
                    "elided for budget"
                ),
            ))

        sections.append(ContextSection(
            tier=ContextTier.LIVE,
            label="case_model",
            body="# Current case state\n\n" + case_model,
            # No summary: paraphrasing observables would violate the
            # RFC-24 file:line-anchor guardrail. Trimmed tool bodies
            # remain reachable through the recall action's durable
            # message-history backing (see reasoning.py absorb path),
            # so a dropped case_model is not lossy across turns.
        ))

        prior_submissions_section = _render_prior_submissions_section(
            priors, inv.kind,
        )
        if prior_submissions_section:
            sections.append(ContextSection(
                tier=ContextTier.RECENT,
                label="prior_submissions",
                body=prior_submissions_section.rstrip("\n"),
                summary=(
                    f"# Prior submissions: {len(priors)} on file "
                    "(elided for budget)"
                ),
            ))

        sibling_section = _render_sibling_context_section(
            siblings, this_persona=branch.persona_voice,
        )
        if sibling_section:
            sections.append(ContextSection(
                tier=ContextTier.RECENT,
                label="sibling_context",
                body=sibling_section.rstrip("\n"),
                summary=(
                    f"# Sibling deliberations: {len(siblings)} sibling "
                    "branches (elided for budget)"
                ),
            ))

        # RFC-12 read loop: prior knowledge retrieved from the platform
        # knowledge base (audit memos, findings, strategy notes from earlier
        # investigations on similar targets). RETRIEVED tier -- the assembler
        # drops it first under budget pressure since it is augmentation, not
        # a hard precondition.
        retrieved_section = _render_retrieved_knowledge_section(retrieved)
        if retrieved_section:
            sections.append(ContextSection(
                tier=ContextTier.RETRIEVED,
                label="retrieved_knowledge",
                body=retrieved_section.rstrip("\n"),
                summary=(
                    f"# Retrieved prior knowledge: {len(retrieved)} entries "
                    "elided for budget"
                ),
            ))

        # RFC-11 criterion 4: derive the applicable-server set from the
        # live tool_specs the async runner already resolved via
        # `_fetch_tool_specs` (which prefers the capability catalog over
        # the static name map). Empty tool_specs -> pass None so the
        # render function falls back to the deterministic static kind
        # map, preserving byte-identical output for the empty-catalog
        # case.
        applicable_servers = (
            set(tool_specs.keys()) if tool_specs else None
        )
        tools_body = _render_available_tools_section(
            target_kind,
            tool_specs,
            primary_language,
            applicable_servers=applicable_servers,
        )
        if tools_body:
            sections.append(ContextSection(
                tier=ContextTier.PINNED,
                label="available_tools",
                body=tools_body.rstrip("\n"),
                droppable=False,
            ))

        sections.append(ContextSection(
            tier=ContextTier.PINNED,
            label="instruction",
            body=(
                "# Instruction\n"
                "\n"
                "Produce the next reasoning turn as a JSON object per the "
                "system prompt schema."
            ),
            droppable=False,
        ))

        # #155: apply the immutable-prefix / mutable-tail reorder when
        # the platform flag is on. This is a POST-processing pass on
        # the assembled ``sections`` list -- it splits
        # ``investigation_header`` into the stable prefix (title / kind
        # / question / target / strategy) and the mutable suffix (turn +
        # branch), then stable-sorts every section by its declared
        # layout kind so IMMUTABLE segments render first and the
        # provider prompt-cache stays warm turn-over-turn. Flag off =
        # sections list is left in original insertion order (behaviour
        # preserved).
        layout_enabled = _is_prompt_layout_enabled(
            getattr(self._engine, "_config_registry", None),
        )
        if layout_enabled:
            sections = _reorder_sections_for_prompt_layout(
                sections,
                stable_header_body=header_body_stable,
                dynamic_header_body=header_body_dynamic,
            )

        context = ReasoningPromptContext(
            turn=turn,
            max_turns=turn,
            question=inv.initial_question,
            prebuilt_sections=sections,
            context_budget_tokens=self._engine.resolve_context_budget_tokens(),
        )
        return self._engine.build_user_prompt(context)

    # Wall-clock TTL for operator messages. Previously computed as
    # _OPERATOR_MESSAGE_TTL_TURNS * 240s assuming each turn ≈ 4min --
    # wrong for variant_hunt runs that span hours of slow Claude
    # calls. A steering message posted at hour 1 would silently drop
    # by hour 1.5 even though the agent was only on turn 4. 24h
    # covers any realistic single-session run; operator can delete
    # stale messages via UI / DB if needed.
    _OPERATOR_MESSAGE_TTL_SECONDS: int = 24 * 3600

    async def _consume_pending_operator_messages(
        self,
        turn_number: int,
    ) -> list[dict[str, Any]]:
        """Load recent operator messages for this investigation.

        Returns newest-first so the agent reads the most recent
        steering directive first.

        Filters out:
          - empty text bodies
          - case-insensitive whitespace-normalised duplicate texts
          - messages whose wall-clock age exceeds the TTL window
          - messages addressed to a non-primary sibling branch (so
            "talk to Maddie specifically" doesn't leak to Halvar /
            Renzo). Primary-branch addressing is treated as broadcast.

        `at_turn` is still stamped on first read (the UI's "delivered
        at turn N" badge), but ages are computed from wall-clock so
        the value is consistent across siblings that read the same
        row at different turn numbers.
        """
        async with UnitOfWork() as uow:
            rows = (await uow.session.exec(
                _select(VRInvestigationMessageRecord)
                .where(
                    VRInvestigationMessageRecord.investigation_id == self.investigation_id,
                    # fix §250 -- broaden to SYSTEM so outcome_review
                    # draft-request broadcasts (formerly tagged OPERATOR)
                    # still reach every sibling's prompt. The SYSTEM
                    # enum landed with the outcome_review tag change in
                    # the same commit; older OPERATOR messages stay
                    # eligible so prior history is unaffected.
                    VRInvestigationMessageRecord.sender_kind.in_([
                        SenderKind.OPERATOR.value,
                        SenderKind.SYSTEM.value,
                    ]),
                )
                .where(VRInvestigationMessageRecord.superseded_at.is_(None))
                .order_by(VRInvestigationMessageRecord.created_at.desc())
                .limit(20)
            )).all()

            if not rows:
                return []

            # Resolve primary branch id once for the visibility filter.
            primary_id = (await uow.session.exec(
                _select(VRInvestigationBranchRecord.id)
                .where(
                    VRInvestigationBranchRecord.investigation_id == self.investigation_id,
                    VRInvestigationBranchRecord.parent_branch_id.is_(None),
                )
                .limit(1)
            )).first()

            # ACK filter: drop operator messages whose row id is listed
            # in this branch's case_state._acked_operator_messages
            # observable. Agent sets that observable in its decision to
            # mark steering as understood; without it, every operator
            # message re-fires on every turn within the wall-clock TTL
            # even after the agent has already acted on it.
            # fix §333 -- funnel both legacy comma-separated string and
            # canonical list shapes through the shared normalizer.
            acked_ids: set[str] = set()
            try:
                branch_row = (await uow.session.exec(
                    _select(VRInvestigationBranchRecord).where(
                        VRInvestigationBranchRecord.id == self.branch_id,
                    )
                )).first()
                if branch_row is not None:
                    cs = json.loads(branch_row.case_state_json or "{}")
                    acked_raw = (cs.get("observables") or {}).get("_acked_operator_messages")
                    acked_ids = set(_normalize_acked_observable(acked_raw))
            except (json.JSONDecodeError, AttributeError):
                pass

            messages: list[dict[str, Any]] = []
            seen_texts: set[str] = set()
            # Issue #148: fuzz coverage/crash feedback messages that
            # survive the same consumption gate (not acked, not expired,
            # visible to this branch) are projected into case_state under
            # ``fuzz:<campaign>:<kind>`` keys so the per-turn kill-criteria
            # evaluator sees them the same turn. The chat-message behavior
            # is untouched -- the row still lands in ``messages`` and the
            # prompt as passive text; this is an ADDITIONAL structured
            # projection keyed for the prefix allowlist.
            pending_fuzz: dict[str, str] = {}
            stamped = False
            now = utc_now()
            ttl_seconds = self._OPERATOR_MESSAGE_TTL_SECONDS
            for row in rows:
                try:
                    payload = json.loads(row.payload_json or "{}")
                except json.JSONDecodeError:
                    payload = {}
                text = str(payload.get("text", "")).strip()
                if not text:
                    continue
                # ACK filter -- drop message entirely if agent has marked it
                # via _acked_operator_messages.
                if row.id in acked_ids:
                    continue
                # Branch-addressed visibility: messages addressed to
                # a specific sibling (not this branch, not the primary)
                # are suppressed for everyone else. Primary-branch
                # addressing acts as broadcast.
                if (
                    row.branch_id
                    and row.branch_id != self.branch_id
                    and row.branch_id != primary_id
                ):
                    continue
                # Stamp first-seen turn for UI badge.
                if row.at_turn is None:
                    row.at_turn = turn_number
                    uow.session.add(row)
                    stamped = True
                # Wall-clock age -- branch-independent.
                age_seconds = (now - row.created_at).total_seconds()
                if age_seconds > ttl_seconds:
                    continue
                # De-dup case-insensitive + whitespace-normalised.
                norm = " ".join(text.split()).lower()
                if norm in seen_texts:
                    continue
                seen_texts.add(norm)
                messages.append({
                    "id": row.id,
                    "text": text,
                    "intent": row.operator_intent or "unclassified",
                    "sender_id": row.sender_id,
                    "delivered_at_turn": row.at_turn,
                    "branch_addressed": row.branch_id,
                    "age_seconds": int(age_seconds),
                })
                # Issue #148: structured fuzz-loop projection alongside the
                # chat message. Only rows that passed every filter above
                # reach here, so an ACKed crash steering does not re-project.
                fuzz_obs = _fuzz_observable_for_row(row, payload, text)
                if fuzz_obs is not None:
                    pending_fuzz[fuzz_obs[0]] = fuzz_obs[1]
            if stamped:
                await uow.commit()
            # Stash for _inject_promotion_directives to merge into the
            # live case_state before it schedules the kill-criteria scan,
            # so a crash/coverage signal fires kill-criteria THIS turn.
            self._pending_fuzz_observables = pending_fuzz
            return messages[:10]

    def _confirmed_open_hypotheses(
        self,
        *,
        case_state: ReasoningCaseState,
        decision: ReasoningTurnDecision | None,
    ) -> list[Hypothesis]:
        """Return live hypotheses carrying a ``confirmed_by`` provenance
        that the current view has not retracted.

        Merges the accumulated ``case_state.hypotheses`` (prior-turn
        confirmations) with ``decision.hypotheses`` (this turn's view --
        an upsert by id, mirroring absorb, so a re-emit without
        ``confirmed_by`` retracts a prior confirmation) and drops any id
        the decision rejects this turn. ``decision`` is None on the
        proactive-injection path (no decision yet), where only the
        accumulated state is scanned.

        Submit gates run before ``absorb`` (turn_runner), so this view
        must refuse exactly what absorb refuses (#301): a previously
        rejected or resolved id re-enters only through its single
        evidence-backed revival. An id already revived once, or re-emitted
        without ``confirmed_by``, never counts as confirmed here. Live seeds
        whose id also sits in ``rejected``/``resolved`` are dropped too:
        absorb gives terminal membership precedence over stale merged rows,
        so only an admissible current-decision first revival may re-add them.
        """
        terminal_ids = (
            {r.id for r in case_state.rejected if r.id}
            | {r.id for r in case_state.resolved if r.id}
        )
        revived_done = set(case_state.revived_hypothesis_ids)
        confirmed: dict[str, Hypothesis] = {}
        for h in case_state.hypotheses:
            if not h.id or h.id in terminal_ids:
                # A merged case_state can carry the same id live and
                # terminal; absorb drops the live entry, so it cannot
                # seed a confirmation here either (#301).
                continue
            if getattr(h, "confirmed_by", ""):
                confirmed[h.id] = h
        if decision is not None:
            for h in decision.hypotheses:
                if not h.id:
                    continue
                supported = bool(h.confirmed_by.strip())
                if h.id in terminal_ids:
                    # Revival candidate: absorb admits only the first
                    # supported re-emit of a terminal id, and only once.
                    if h.id in revived_done or not supported:
                        continue
                    confirmed[h.id] = h
                elif supported:
                    confirmed[h.id] = h
                else:
                    # Current view no longer confirms this id -- retract.
                    confirmed.pop(h.id, None)
            for r in decision.rejected:
                if r.id:
                    confirmed.pop(r.id, None)
        return list(confirmed.values())

    def _inject_promotion_directives(
        self, case_state: ReasoningCaseState, *, turn_number: int,
    ) -> ReasoningCaseState:
        """F1: surface a promote-the-confirmed-finding directive.

        When the toggle is on and any live hypothesis carries a
        ``confirmed_by`` provenance, write a directive that lands at
        PROMPT POSITION 2 nudging the branch to submit a direct_finding
        for that hypothesis before it tries to close on a weaker
        polarity. Cleared on the same call when no confirmed hypothesis
        remains, so a resolved directive never lingers.

        Wave-2 addition (issue #249 W10 / #262): schedules the per-turn
        kill_criterion evaluator against the running loop before
        returning. Fire-and-forget: the evaluator writes truth signals
        to the shared ledger; a scheduling failure logs and returns
        without blocking the turn.
        """
        # Issue #148: merge the fuzz coverage/crash observables that
        # _consume_pending_operator_messages projected earlier THIS turn
        # into the live case_state, so the kill-criteria scan scheduled
        # just below (and the prefix allowlist that now includes
        # ``fuzz:``) sees them the same turn the feedback arrived. Applied
        # BEFORE scheduling so the fire-and-forget evaluator reads the
        # merged state; cleared after apply so a later turn without new
        # fuzz feedback does not re-project stale signals.
        pending_fuzz = getattr(self, "_pending_fuzz_observables", None)
        if pending_fuzz:
            case_state.observables.update(pending_fuzz)
            self._pending_fuzz_observables = {}
        # F2 kill_criterion evaluator (issue #249 W10 / #262). Kept
        # outside the F1 toggle so the truth signal fires even when the
        # promote-confirmed toggle is off.
        try:
            import asyncio
            loop = asyncio.get_running_loop()
            loop.create_task(
                self._evaluate_kill_criteria_this_turn(
                    case_state=case_state, turn_number=turn_number,
                ),
            )
        except RuntimeError:
            _log.debug(
                "kill_criterion evaluator not scheduled (no running loop) "
                "inv=%s branch=%s turn=%d",
                self.investigation_id, self.branch_id, turn_number,
            )
        if not getattr(self, "_promote_confirmed_findings", False):
            return case_state
        confirmed = self._confirmed_open_hypotheses(
            case_state=case_state, decision=None,
        )
        if not confirmed:
            case_state.observables.pop("_directive.promote_confirmed", None)
            return case_state
        lines: list[str] = []
        for h in confirmed[:10]:
            claim = (h.claim or "")[:140]
            cite = (getattr(h, "confirmed_by", "") or "")[:140]
            lines.append(f"  - {h.id}: {claim}\n      confirmed_by: {cite}")
        if len(confirmed) > 10:
            lines.append(f"  ... and {len(confirmed) - 10} more")
        case_state.observables["_directive.promote_confirmed"] = (
            "*** CONFIRMED HYPOTHESIS -- SUBMIT THE FINDING ***\n"
            f"You have marked {len(confirmed)} hypothesis(es) confirmed "
            "with cited evidence. A confirmed hypothesis is a proven "
            "positive; it MUST be submitted as a `direct_finding`, not "
            "left open and not closed as a no-finding.\n"
            "\n"
            "CONFIRMED HYPOTHESES:\n"
            + "\n".join(lines)
            + "\n\n"
            "Next decision: emit `action: submit` with a direct_finding "
            "whose `answer` + `provenance` cite the hypothesis id and its "
            "confirming evidence, and set `confidence` to strong/exact. Do "
            "not close this investigation on a weaker polarity while the "
            "finding is confirmed. If you were wrong, either reject the "
            "hypothesis with counter-evidence or re-emit it without "
            "`confirmed_by` to retract the confirmation."
        )
        return case_state

    def _maybe_reject_weak_submit_with_confirmed_hypothesis(
        self,
        *,
        decision: ReasoningTurnDecision,
        case_state: ReasoningCaseState,
        turn_number: int,
    ) -> ReasoningTurnDecision:
        """F1: intercept a weak-polarity submit that buries a confirmed
        hypothesis.

        A branch that marked a hypothesis ``confirmed_by`` (a proven
        positive) and then submits a negative close (audit_memo) or an
        inconclusive assessment (assessment_report) is contradicting
        its own evidence. The positive would never reach review -- the
        ~99% gap this fix closes. This gate forces the branch to submit
        that finding as a ``direct_finding`` first.

        Same shape as ``_maybe_reject_submit_with_unresolved_hypotheses``:
          - Pass: clear directive + counter, return original decision.
          - Reject (under cap): convert to non-terminal placeholder,
            inject directive into case_state.observables.
          - Force-through (over cap): stamp payload advisory, allow.
        """
        if not getattr(self, "_promote_confirmed_findings", False):
            return decision

        kind = self._terminal_outcome_kind(decision)
        weak = kind in {OutcomeKind.AUDIT_MEMO, OutcomeKind.ASSESSMENT_REPORT}
        confirmed = self._confirmed_open_hypotheses(
            case_state=case_state, decision=decision,
        )
        if not weak or not confirmed:
            case_state.observables.pop(
                "_promote_confirmed_submit_rejected_count", None,
            )
            case_state.observables.pop(
                "_directive.promote_confirmed_submit_rejected", None,
            )
            return decision

        prior_rejects = int(
            case_state.observables.get(
                "_promote_confirmed_submit_rejected_count", 0,
            ) or 0,
        )
        new_reject_count = prior_rejects + 1
        confirmed_lines: list[str] = []
        for h in confirmed[:10]:
            claim = (h.claim or "")[:140]
            cite = (getattr(h, "confirmed_by", "") or "")[:140]
            confirmed_lines.append(
                f"  - {h.id}: {claim}\n      confirmed_by: {cite}",
            )
        if len(confirmed) > 10:
            confirmed_lines.append(f"  ... and {len(confirmed) - 10} more")
        confirmed_ids = [h.id for h in confirmed]

        if new_reject_count > self._unresolved_hyp_reject_cap:
            _log.warning(
                "promote_confirmed submit FORCED THROUGH after %d "
                "rejections inv=%s branch=%s turn=%d -- %d confirmed "
                "hypotheses closed on kind=%s: %s",
                prior_rejects, self.investigation_id, self.branch_id,
                turn_number, len(confirmed), kind.value,
                ",".join(confirmed_ids[:20]),
            )
            payload = decision.payload or {}
            new_payload = dict(payload)
            new_payload["confirmed_hypotheses_not_promoted_advisory"] = {
                "count": len(confirmed),
                "ids": confirmed_ids[:50],
                "closed_as_kind": kind.value,
                "forced_through_after_rejects": prior_rejects,
            }
            case_state.observables.pop(
                "_directive.promote_confirmed_submit_rejected", None,
            )
            case_state.observables.pop(
                "_promote_confirmed_submit_rejected_count", None,
            )
            return decision.model_copy(update={"payload": new_payload})

        _log.info(
            "promote_confirmed submit REJECTED inv=%s branch=%s turn=%d "
            "rejects=%d/%d -- %d confirmed hypotheses on kind=%s",
            self.investigation_id, self.branch_id, turn_number,
            new_reject_count, self._unresolved_hyp_reject_cap,
            len(confirmed), kind.value,
        )
        case_state.observables[
            "_promote_confirmed_submit_rejected_count"
        ] = new_reject_count
        case_state.observables[
            "_directive.promote_confirmed_submit_rejected"
        ] = (
            "*** GRACEFUL STOP BLOCKED -- CONFIRMED FINDING NOT SUBMITTED ***\n"
            f"Rejection {new_reject_count}/{self._unresolved_hyp_reject_cap} "
            "on this branch.\n"
            "\n"
            f"You are closing this investigation as {kind.value} while "
            f"{len(confirmed)} hypothesis(es) are marked CONFIRMED. A "
            "confirmed hypothesis is a proven positive. Closing it as a "
            "no-finding / assessment throws away the finding before any "
            "reviewer sees it.\n"
            "\n"
            "CONFIRMED HYPOTHESES:\n"
            + "\n".join(confirmed_lines)
            + "\n\n"
            "REQUIRED for your next decision, choose ONE:\n"
            "  (a) Re-emit `action: submit` as a direct_finding: put the\n"
            "      vulnerability in `answer`, cite each confirmed id and its\n"
            "      `confirmed_by` evidence in `answer` + `provenance`, set\n"
            "      `confidence` to strong or exact. This is the path when\n"
            "      the finding is real.\n"
            "  (b) If you were wrong, add each id to `decision.rejected[]`\n"
            "      with a `reason` citing the counter-evidence, OR re-emit\n"
            "      the hypothesis in `decision.hypotheses[]` WITHOUT\n"
            "      `confirmed_by` to retract the confirmation. Then your\n"
            "      no-finding close is consistent and passes this gate.\n"
            "\n"
            f"After {self._unresolved_hyp_reject_cap} rejections the submit "
            "is forced through with a "
            "confirmed_hypotheses_not_promoted_advisory stamped on the "
            "payload for the operator to audit."
        )
        payload = decision.payload or {}
        rejected_command_text = (
            "[PROMOTE GATE: weak submit rejected -- see "
            "_directive.promote_confirmed_submit_rejected]\n"
            "Original submit attempt:\n"
            + (payload.get("answer") or "(no answer)")[:1000]
        )
        return decision.model_copy(update={
            "action": "tool_run",
            "command": "",
            "answer": rejected_command_text,
            "payload": {
                **payload,
                "_promote_confirmed_gate_rejected": True,
                "_promote_confirmed_gate_reject_count": new_reject_count,
            },
        })

    def _maybe_reject_no_finding_while_sibling_open_hyp(
        self,
        *,
        decision: ReasoningTurnDecision,
        case_state: ReasoningCaseState,
        sibling_context: list[dict[str, Any]] | None,
        turn_number: int,
    ) -> ReasoningTurnDecision:
        """Intercept a terminal ``no_finding`` / ``inconclusive`` submit
        while a sibling still holds a live hypothesis no branch has
        rejected.

        Shipping a no-finding while a sibling is actively hunting a
        vector this branch hasn't disproved is exactly the divergence
        the panel exists to catch: one persona says "nothing here" and
        closes out, another persona is one turn from confirming a
        finding. The premature no-finding then wins by first-mover and
        the whole investigation collapses to that verdict.

        Fires only when:
          - ``decision.action == "submit"`` (terminal), AND
          - ``derive_outcome_polarity(outcome_kind, payload)`` is
            ``'no_finding'`` or ``'inconclusive'``. Findings pass
            through unconditionally -- the sibling can still veto via
            the review flow, but the panel does not block a positive
            finding on a sibling's un-refuted hunt.

        Rejected-id set = this branch's rejected[] ids + every
        sibling's rejected[] ids + ids the CURRENT decision rejects
        (so the agent can close out its own leftovers in the same
        turn it submits). A sibling live id that appears in that set
        is considered "disproved by SOMEONE" and doesn't block the
        submit; sibling ids that no branch has rejected DO block it.

        Force-through after ``self._sibling_open_hyp_reject_cap``
        consecutive rejections (schema default 3): stamp
        ``payload.sibling_open_hyp_advisory`` with the sibling ids +
        hypothesis ids so the operator can audit the closure gap,
        then let the submit through so a slow sibling that never
        resolves its own hypothesis doesn't hold this branch forever.

        Same shape as the unresolved-hyp / variant-hunt / draft-pending
        gates: pass clears counter + directive, reject swaps to
        non-terminal placeholder, force-through stamps the payload.
        """
        outcome_kind = self._terminal_outcome_kind(decision)
        if outcome_kind == OutcomeKind.CAMPAIGN_LAUNCH:
            # CAMPAIGN_LAUNCH is inconclusive by design (see
            # outcome_polarity) but represents a dispatch to the fuzz
            # engine, not a verdict on a sibling's hypothesis. Blocking
            # it on an open sibling hyp would starve the panel of
            # fuzz-campaign dispatches; clear the gate counter/directive
            # and let the submit through unchanged.
            self._clear_sibling_open_hyp_gate_state(case_state)
            return decision
        payload = self._outcome_payload(decision)
        polarity = derive_outcome_polarity(outcome_kind.value, payload)
        if polarity not in ("no_finding", "inconclusive"):
            # Finding-polarity submit -- the panel review flow, not this
            # gate, handles sibling disagreement on a positive finding.
            self._clear_sibling_open_hyp_gate_state(case_state)
            return decision

        siblings = sibling_context or []
        # Union of every rejected id anyone knows about: this branch's
        # rejected[], each sibling's rejected[], and the ids the
        # current decision is rejecting.
        rejected_ids: set[str] = {
            r.id for r in case_state.rejected if r.id
        }
        for r in decision.rejected:
            if r.id:
                rejected_ids.add(r.id)
        for sib in siblings:
            for rej in sib.get("rejected") or []:
                rid = rej.get("id") if isinstance(rej, dict) else None
                if isinstance(rid, str) and rid:
                    rejected_ids.add(rid)

        # Every sibling live id not in that union blocks the submit.
        open_by_sibling: list[tuple[str, str, str, str]] = []
        for sib in siblings:
            branch_id = str(sib.get("branch_id") or "?")
            persona = str(sib.get("persona_voice") or "?")
            for hyp in sib.get("hypotheses") or []:
                hid = hyp.get("id") if isinstance(hyp, dict) else None
                claim = hyp.get("claim") if isinstance(hyp, dict) else None
                if not (isinstance(hid, str) and hid):
                    continue
                if hid in rejected_ids:
                    continue
                open_by_sibling.append((
                    branch_id, persona, hid,
                    (claim or "")[:180] if isinstance(claim, str) else "",
                ))

        if not open_by_sibling:
            self._clear_sibling_open_hyp_gate_state(case_state)
            return decision

        prior_rejects = int(
            case_state.observables.get("_sibling_open_hyp_reject_count", 0) or 0,
        )
        new_reject_count = prior_rejects + 1

        if new_reject_count > self._sibling_open_hyp_reject_cap:
            _log.warning(
                "sibling_open_hyp submit FORCED THROUGH after %d rejections "
                "inv=%s branch=%s turn=%d -- %d open sibling hypotheses: %s",
                prior_rejects, self.investigation_id, self.branch_id,
                turn_number, len(open_by_sibling),
                [(bid[:8], hid) for bid, _, hid, _ in open_by_sibling[:10]],
            )
            new_payload = dict(payload)
            new_payload["sibling_open_hyp_advisory"] = {
                "open_count": len(open_by_sibling),
                "open": [
                    {
                        "sibling_branch_id": bid,
                        "sibling_persona": persona,
                        "hypothesis_id": hid,
                        "claim": claim,
                    }
                    for bid, persona, hid, claim in open_by_sibling[:50]
                ],
                "forced_through_after_rejects": prior_rejects,
            }
            self._clear_sibling_open_hyp_gate_state(case_state)
            return decision.model_copy(update={"payload": new_payload})

        _log.info(
            "sibling_open_hyp submit REJECTED inv=%s branch=%s turn=%d "
            "rejects=%d/%d -- %d open sibling hypotheses across %d branch(es)",
            self.investigation_id, self.branch_id, turn_number,
            new_reject_count, self._sibling_open_hyp_reject_cap,
            len(open_by_sibling),
            len({bid for bid, _, _, _ in open_by_sibling}),
        )

        # Compact per-sibling directive listing (cap at 10 entries to
        # keep the prompt section bounded; the sibling deliberations
        # section renders the rest).
        directive_lines = [
            "*** SUBMIT REJECTED - SIBLING STILL HUNTING ***",
            (
                f"Rejection {new_reject_count}/{self._sibling_open_hyp_reject_cap} "
                "on this branch."
            ),
            "",
            (
                f"You attempted a {polarity} submit while "
                f"{len(open_by_sibling)} live hypothesis(es) held by "
                "other branch(es) have NOT been rejected by any branch. "
                "Shipping a no-finding now overrides those sibling threads "
                "by first-mover; the panel exists so that never happens."
            ),
            "",
            "OPEN SIBLING HYPOTHESES:",
        ]
        for bid, persona, hid, claim in open_by_sibling[:10]:
            directive_lines.append(
                f"  - sibling={persona} branch={bid[:8]} id={hid}: {claim}",
            )
        if len(open_by_sibling) > 10:
            directive_lines.append(
                f"  ... and {len(open_by_sibling) - 10} more",
            )
        directive_lines.extend([
            "",
            "REQUIRED for your next decision: for EACH open id above,",
            "EITHER",
            "  (a) confirm the vector on your own audit and revise your",
            "      submit to a finding (or an assessment_report that",
            "      cites the sibling's evidence),",
            "  (b) refute it with source-citing evidence and add the id",
            "      to your `decision.rejected[]` this turn (a rejection",
            "      any branch can post is enough -- rejected_ids is a",
            "      union across branches),",
            "  (c) coordinate: post a shared-ledger note (or IRC-style",
            "      observable) asking the sibling to resolve on its own",
            "      turn, then keep working. Do NOT submit no-finding",
            "      until (a) or (b) lands.",
            "",
            (
                f"After {self._sibling_open_hyp_reject_cap} rejections on this branch "
                "the submit is FORCED THROUGH with sibling_open_hyp_advisory"
            ),
            "stamped on the payload listing the still-open sibling ids so",
            "the operator can audit the closure gap. Don't burn through",
            "your safety budget when a one-line rejection settles it.",
        ])

        case_state.observables["_sibling_open_hyp_reject_count"] = new_reject_count
        case_state.observables["_directive.sibling_open_hyp_block"] = "\n".join(
            directive_lines,
        )

        rejected_command_text = (
            "[SIBLING OPEN HYP GATE: submit rejected -- see "
            "_directive.sibling_open_hyp_block]\n"
            "Original submit attempt:\n"
            + (payload.get("answer") or "(no answer)")[:1000]
        )
        return decision.model_copy(update={
            "action": "tool_run",
            "command": "",
            "answer": rejected_command_text,
            "payload": {
                **payload,
                "_sibling_open_hyp_gate_rejected": True,
                "_sibling_open_hyp_gate_reject_count": new_reject_count,
                "_sibling_open_hyp_open_count": len(open_by_sibling),
            },
        })

    @staticmethod
    def _clear_sibling_open_hyp_gate_state(
        case_state: ReasoningCaseState,
    ) -> None:
        """Drop the sibling-open-hyp gate's counter + directive from
        ``case_state.observables``.

        Called on every gate-pass branch (finding-polarity submit / no
        open sibling hypothesis) and after a force-through, matching
        the pass-branch cleanup pattern used by the other submit gates.
        """
        case_state.observables.pop("_sibling_open_hyp_reject_count", None)
        case_state.observables.pop(
            "_directive.sibling_open_hyp_block", None,
        )

    async def _maybe_reject_submit_when_draft_pending(
        self,
        *,
        decision: ReasoningTurnDecision,
        case_state: ReasoningCaseState,
        turn_number: int,
    ) -> ReasoningTurnDecision:
        """Draft-pending gate + wave-2 async submit-time gate hop.

        Runs the historic draft-pending check first (may reject and
        return early). When that clears, chains the wave-2 async gates
        (issue #247 tool telemetry, issue #251 tool-work floor) so
        their DB reads happen inside a hook the platform base already
        invokes on every submit -- no touching of the platform runner
        required.
        """
        decision = await self._draft_pending_check(
            decision=decision, case_state=case_state, turn_number=turn_number,
        )
        if decision.action != "submit":
            return decision
        # Prior outcomes are cheaply reloaded here so the sync-path
        # distinctness stamp lands with the same corpus a full run
        # would see. Ledger + call-log lookups are already hot on
        # the async path.
        prior_outcomes = await self._load_prior_outcomes()
        return await self._apply_wave2_submit_gates(
            decision=decision,
            case_state=case_state,
            turn_number=turn_number,
            prior_outcomes=prior_outcomes,
        )

    async def _draft_pending_check(
        self,
        *,
        decision: ReasoningTurnDecision,
        case_state: ReasoningCaseState,
        turn_number: int,
    ) -> ReasoningTurnDecision:
        """Intercept a terminal_submit when another sibling already has
        a draft outcome up for review on this investigation, and this
        branch has not yet voted on that draft.

        Same shape as ``_maybe_reject_variant_hunt_submit`` and
        ``_maybe_reject_submit_with_unresolved_hypotheses``:
          - Pass: clear directive + counter + preserved submit,
            return original decision.
          - Reject (under cap): convert to non-terminal placeholder,
            inject directive into case_state.observables, increment
            ``_draft_pending_reject_count``.
          - Force-through (over cap): stamp payload with
            ``draft_pending_advisory`` and return the submit so the
            branch does not loop forever on a quorum that never
            assembles.

        Original submit payload is preserved on the observables under
        ``_pending_draft_blocked_submit`` on reject so the agent can
        re-submit once it has voted on every open draft.

        Without this gate, multiple siblings race each other to
        terminal_submit, each one closes itself out, and the first
        draft's quorum never assembles -- every potential voter has
        already submitted its own and gone to status=completed (which
        cannot vote, see ``vr_investigation_branches.status``).
        """
        async with UnitOfWork() as uow:
            drafts = (await uow.session.exec(
                _select(VRInvestigationOutcomeRecord)
                .where(
                    VRInvestigationOutcomeRecord.investigation_id
                    == self.investigation_id,
                )
                .where(
                    VRInvestigationOutcomeRecord.state
                    == OUTCOME_STATE_DRAFT,
                ),
            )).all()
            if not drafts:
                self._clear_draft_pending_gate_state(case_state)
                return decision

            # Exclude drafts proposed by this branch -- the proposer
            # doesn't vote on its own outcome.
            other_drafts = [
                d for d in drafts if d.branch_id != self.branch_id
            ]
            if not other_drafts:
                self._clear_draft_pending_gate_state(case_state)
                return decision

            voted_on: set[str] = set()
            for d in other_drafts:
                review = (await uow.session.exec(
                    _select(VRInvestigationOutcomeReviewRecord)
                    .where(
                        VRInvestigationOutcomeReviewRecord.outcome_id
                        == d.id,
                    )
                    .where(
                        VRInvestigationOutcomeReviewRecord.reviewer_branch_id
                        == self.branch_id,
                    )
                    .limit(1),
                )).first()
                if review is not None:
                    voted_on.add(d.id)

            pending = [d for d in other_drafts if d.id not in voted_on]
            if not pending:
                self._clear_draft_pending_gate_state(case_state)
                return decision

        prior_rejects = int(
            case_state.observables.get("_draft_pending_reject_count", 0) or 0,
        )
        new_reject_count = prior_rejects + 1

        if new_reject_count > self._draft_pending_reject_cap:
            # Force through after N rejections so the agent doesn't loop
            # forever waiting on a sibling quorum that never assembles.
            # Stamp the payload with an audit flag so the operator can
            # find these in the outcomes table.
            _log.warning(
                "draft_pending submit FORCED THROUGH after %d rejections "
                "inv=%s branch=%s turn=%d -- %d unvoted draft outcomes: %s",
                prior_rejects, self.investigation_id, self.branch_id,
                turn_number, len(pending),
                [d.id[:8] for d in pending],
            )
            payload = decision.payload or {}
            new_payload = dict(payload)
            new_payload["draft_pending_advisory"] = {
                "unvoted_count": len(pending),
                "unvoted_draft_ids": [d.id for d in pending[:50]],
                "forced_through_after_rejects": prior_rejects,
            }
            self._clear_draft_pending_gate_state(case_state)
            return decision.model_copy(update={"payload": new_payload})

        _log.info(
            "draft_pending submit REJECTED inv=%s branch=%s turn=%d "
            "rejects=%d/%d -- %d unvoted draft outcomes: %s",
            self.investigation_id, self.branch_id, turn_number,
            new_reject_count, self._draft_pending_reject_cap,
            len(pending), [d.id[:8] for d in pending],
        )

        case_state.observables["_draft_pending_reject_count"] = new_reject_count

        directive_lines = [
            "*** SUBMIT BLOCKED - UNVOTED DRAFT OUTCOMES IN THIS INVESTIGATION ***",
            f"Rejection {new_reject_count}/{self._draft_pending_reject_cap} on this branch.",
            "",
            "Another sibling branch submitted a terminal outcome that is now in",
            "DRAFT state and waiting for quorum. You MUST vote on it before",
            "submitting your own outcome. The dispatcher will not ship any",
            "outcome until existing drafts reach quorum.",
            "",
            "Unvoted drafts on this investigation:",
        ]
        for d in pending[:10]:
            directive_lines.append(
                f"  - outcome_id={d.id} kind={d.outcome_kind} "
                f"confidence={d.confidence}",
            )
            for line in summarize_outcome_for_review(d.payload_json).splitlines():
                directive_lines.append(f"      {line}")
            directive_lines.append("")
        directive_lines.extend([
            "",
            "Your next turn MUST be a submit_outcome_review action with one",
            "of: approve | reject | request_edit | abstain. Re-read the",
            "submit_outcome_review block in your prompt for the exact shape.",
            "",
            "Once all drafts on this investigation have your vote, you may",
            "submit your own outcome.",
            "",
            f"After {self._draft_pending_reject_cap} rejections on this branch",
            "the submit is FORCED THROUGH with draft_pending_advisory stamped",
            "on the payload listing the unvoted draft ids. The operator will",
            "audit those entries. Vote on the drafts to avoid burning your",
            "safety budget.",
        ])
        directive = "\n".join(directive_lines)

        case_state.observables["_directive.draft_pending_submit_blocked"] = (
            directive
        )
        case_state.observables["_pending_draft_blocked_submit"] = {
            "answer": decision.answer or "",
            "payload": decision.payload or {},
            "blocked_at_turn": turn_number,
            "unvoted_draft_ids": [d.id for d in pending[:10]],
        }

        rejected_command_text = (
            "[DRAFT PENDING GATE: submit blocked - see "
            "_directive.draft_pending_submit_blocked]\n"
            "Vote on the listed drafts via submit_outcome_review first."
        )
        return decision.model_copy(update={
            "action": "tool_run",
            "command": "",
            "answer": rejected_command_text,
            "payload": {
                **(decision.payload or {}),
                "_draft_pending_gate_rejected": True,
                "_draft_pending_gate_reject_count": new_reject_count,
                "_draft_pending_unvoted_count": len(pending),
            },
        })

    @staticmethod
    def _clear_draft_pending_gate_state(
        case_state: ReasoningCaseState,
    ) -> None:
        """Drop the draft_pending gate's counter + directive + preserved
        submit from ``case_state.observables``.

        Called on every gate-pass branch (no drafts / no other-branch
        drafts / all voted) and after a force-through, so a later
        regression on the same branch starts with a fresh counter --
        matching the pass-branch cleanup pattern used by the two sibling
        submit gates.
        """
        case_state.observables.pop("_draft_pending_reject_count", None)
        case_state.observables.pop(
            "_directive.draft_pending_submit_blocked", None,
        )
        case_state.observables.pop("_pending_draft_blocked_submit", None)

    async def _maybe_reject_revote_when_already_voted(
        self,
        *,
        decision: Any,
        case_state: Any,
        turn_number: int,
    ) -> Any:
        """Reject submit_outcome_review when the branch already voted on this outcome.

        Quorum is computed by counting DISTINCT branches that voted approve
        on an outcome (vr_outcome_reviews has UNIQUE(outcome_id, branch_id)).
        A branch's 2nd, 3rd, 4th vote on the same outcome is upserted into
        the same row -- they do NOT add to the approve count. Yet the agent
        keeps emitting submit_outcome_review every turn it sees the draft
        directive, burning the whole 70-turn budget on idempotent
        re-votes. Observed on one inv + branch (yuki): turns
        29-40 all re-voted approve on the same outcome while the draft
        still needed one more approver to reach quorum_k=3.

        Behavior: when a re-vote is detected, swap the action to tool_run
        with an answer that explicitly tells the agent to stop reviewing
        and resume audit work (or submit its own outcome if it has enough
        independent evidence). Includes a directive observable so the next
        prompt makes the same instruction visible to the agent.
        """
        outcome_id = decision.review_outcome_id
        async with UnitOfWork() as uow:
            existing = (await uow.session.exec(
                _select(VRInvestigationOutcomeReviewRecord)
                .where(
                    VRInvestigationOutcomeReviewRecord.outcome_id == outcome_id,
                )
                .where(
                    VRInvestigationOutcomeReviewRecord.reviewer_branch_id
                    == self.branch_id,
                )
                .limit(1),
            )).first()

        if existing is None:
            # First vote -- let it through and reset any prior gate budget.
            self._clear_already_voted_gate_state(case_state)
            return decision

        prior_rejects = int(
            case_state.observables.get("_already_voted_reject_count", 0) or 0,
        )
        new_reject_count = prior_rejects + 1
        cap = int(getattr(
            self,
            "_already_voted_reject_cap",
            getattr(self, "_draft_pending_reject_cap", 3),
        ))
        if new_reject_count > cap:
            # A duplicate vote is database-idempotent. Let it through after
            # the bounded rejection budget so quorum can be re-evaluated and
            # this gate cannot become a permanent terminal sink.
            self._clear_already_voted_gate_state(case_state)
            _log.warning(
                "draft_revote FORCED THROUGH after %d rejections "
                "inv=%s branch=%s turn=%d outcome=%s",
                prior_rejects, self.investigation_id, self.branch_id,
                turn_number, outcome_id,
            )
            return decision

        case_state.observables["_already_voted_reject_count"] = new_reject_count
        case_state.observables["_already_voted_outcome_id"] = outcome_id
        _log.info(
            "draft_revote REJECTED inv=%s branch=%s turn=%d outcome=%s "
            "rejects=%d/%d (prior vote=%s)",
            self.investigation_id, self.branch_id, turn_number,
            outcome_id, new_reject_count, cap, existing.vote,
        )

        directive = (
            "*** ALREADY VOTED -- STOP RE-EMITTING THE SAME REVIEW ***\n\n"
            f"Rejection {new_reject_count}/{cap} on this branch.\n"
            f"You already voted '{existing.vote}' on outcome {outcome_id} "
            "on a prior turn. Re-emitting submit_outcome_review is a no-op "
            "(unique constraint on outcome_id, branch_id -- your vote is "
            "already counted toward quorum).\n\n"
            "Your next turn MUST be one of:\n"
            "  - tool_run: continue investigating the MASVS control with "
            "audit_mcp / android_mcp tools to gather additional evidence.\n"
            "  - submit: if you have independent terminal evidence (a "
            "finding the proposing branch missed, or a refutation), submit "
            "your own outcome.\n\n"
            "Do NOT re-emit submit_outcome_review for outcomes you have "
            "already voted on. The quorum waits on UNVOTED siblings, "
            "not on louder voices.\n\n"
            f"After {cap} rejections the review is forced through once so "
            "quorum is re-evaluated instead of this gate looping forever."
        )
        case_state.observables["_directive.already_voted_stop_reviewing"] = (
            directive
        )
        rejected_text = (
            "[ALREADY VOTED GATE: re-vote on outcome "
            f"{outcome_id} blocked - see "
            "_directive.already_voted_stop_reviewing]\n"
            "Continue investigating with tools or submit your own outcome."
        )
        return decision.model_copy(update={
            "action": "tool_run",
            "command": "",
            "answer": rejected_text,
            "payload": {
                **(decision.payload or {}),
                "_already_voted_gate_rejected": True,
                "_already_voted_gate_reject_count": new_reject_count,
                "_already_voted_outcome_id": outcome_id,
            },
        })

    @staticmethod
    def _clear_already_voted_gate_state(case_state: Any) -> None:
        for key in (
            "_already_voted_reject_count",
            "_already_voted_outcome_id",
            "_directive.already_voted_stop_reviewing",
        ):
            case_state.observables.pop(key, None)

    # ------------------------------------------------------------------
    # Wave-2 deferred / partial VR-truth gates (issues #247, #249,
    # #251, #254, #256).
    #
    # Each gate mirrors the reject-under-cap / force-through-over-cap
    # shape of the existing hypothesis gates (see
    # ``_maybe_reject_submit_with_unresolved_hypotheses``). Each gate's
    # reject counter lives at ``_gate.<gate>.reject_count``. ``_gate.`` is
    # a reserved observable prefix: agent observable writes to it are
    # dropped, and neither the agent-key cap nor the observable storage
    # cap evicts it. The mandatory directive lives under the reserved ``_directive.``
    # prefix (``_directive.gate.<gate>.rejected``), so it renders through
    # the active directives section and agent writes cannot overwrite it.
    #
    # Orchestration: they run as a single override of
    # ``_maybe_reject_fanout_submit`` (the last-in-chain gate the
    # platform base already invokes on every submit). Ordering inside
    # that dispatcher matters -- see ``_apply_wave2_submit_gates``.
    # ------------------------------------------------------------------

    def _maybe_reject_positive_submit_without_confirmed_evidence(
        self,
        *,
        decision: ReasoningTurnDecision,
        case_state: ReasoningCaseState,
        turn_number: int,
    ) -> ReasoningTurnDecision:
        """Issue #254 / W3: a positive-polarity submit MUST cite
        checkable evidence.

        A ``direct_finding`` / ``crash_triage_report`` closes on a
        proven positive; the branch must have at least one live
        hypothesis carrying a ``confirmed_by`` citation AND the
        payload must expose non-empty ``evidence_refs``. Without both,
        the reviewer sees a finding that names no verifiable source
        and the whole audit trail collapses to the answer prose.

        Gate shape: reject under cap with a directive that names the
        missing side (refs / confirmation); force-through over cap
        stamps a ``positive_submit_evidence_advisory`` on the payload.
        Empty ``evidence_refs`` first hydrate from explicit file:line
        citations that match same-branch tool observations (issue #303);
        hydration alone never satisfies the confirmed-hypothesis side.
        """
        if not getattr(
            self,
            "_require_confirmed_evidence_on_positive_submit",
            False,
        ):
            self._reset_gate("positive_submit_refs", case_state)
            return decision
        settled = self._settled_gate_result(
            "positive_submit_refs", decision, turn_number,
        )
        if settled is not None:
            return settled
        kind = self._terminal_outcome_kind(decision)
        if outcome_polarity(kind) != "positive":
            self._clear_gate("positive_submit_refs", case_state, turn_number)
            return decision
        payload = decision.payload or {}
        if not _has_checkable_refs(payload.get("evidence_refs")):
            decision = _hydrate_positive_submit_evidence_refs(
                decision=decision, case_state=case_state,
            )
            payload = decision.payload or {}
        has_refs = _has_checkable_refs(payload.get("evidence_refs"))
        confirmed = self._confirmed_open_hypotheses(
            case_state=case_state, decision=decision,
        )
        has_confirmed_cite = any(
            (getattr(h, "confirmed_by", "") or "").strip()
            for h in confirmed
        )
        if has_refs and has_confirmed_cite:
            self._clear_gate("positive_submit_refs", case_state, turn_number)
            return decision
        missing_bits: list[str] = []
        if not has_refs:
            missing_bits.append("payload.evidence_refs is empty")
        if not has_confirmed_cite:
            missing_bits.append(
                "no live hypothesis carries a `confirmed_by` citation",
            )
        directive_body = (
            "*** POSITIVE SUBMIT BLOCKED -- MISSING CHECKABLE EVIDENCE ***\n"
            f"outcome_kind={kind.value} polarity=positive. Missing: "
            + "; ".join(missing_bits)
            + ".\n\n"
            "REQUIRED for your next decision:\n"
            "  (a) add each supporting source citation to "
            "``payload.evidence_refs`` (message id, outcome id, or "
            "source_citation ref). Do not restate reasoning; cite the "
            "artifact. Explicit file:line citations in answer/source_ref/"
            "sink_ref that match a branch tool observation are attached "
            "automatically; cite any others here.\n"
            "  (b) re-emit the hypothesis in ``decision.hypotheses[]`` "
            "with a non-empty ``confirmed_by`` string that names the "
            "concrete file:line, tool observation id, or probe id that "
            "confirms it.\n\n"
            "This is issue #254: a positive finding without both a "
            "confirmed hypothesis AND checkable refs cannot be audited."
        )
        return self._reject_or_force(
            gate="positive_submit_refs",
            decision=decision,
            case_state=case_state,
            turn_number=turn_number,
            directive=directive_body,
            payload_advisory_key="positive_submit_evidence_advisory",
            advisory_payload={
                "outcome_kind": kind.value,
                "missing": missing_bits,
            },
            log_label="positive_submit_refs",
        )

    def _maybe_reject_negative_submit_contradicting_observable(
        self,
        *,
        decision: ReasoningTurnDecision,
        case_state: ReasoningCaseState,
        turn_number: int,
    ) -> ReasoningTurnDecision:
        """Issue #249 W7 pre-draft contradiction gate (cited-observable
        variant).

        A branch that concludes ``no_finding`` / ``inconclusive`` while
        the observables it cites contain strong-positive markers
        (crash, exploit, overflow, reproduced, confirmed) contradicts
        its own case. The F1 gate above catches the confirmed-
        hypothesis case; this gate closes the cited-observable case
        F1 does not cover.
        """
        if not getattr(self, "_contradiction_gate_enabled", False):
            self._reset_gate("contradiction_observable", case_state)
            return decision
        settled = self._settled_gate_result(
            "contradiction_observable", decision, turn_number,
        )
        if settled is not None:
            return settled
        kind = self._terminal_outcome_kind(decision)
        pol = outcome_polarity(kind)
        if pol == "positive":
            self._clear_gate("contradiction_observable", case_state, turn_number)
            return decision
        payload = decision.payload or {}
        raw_refs = payload.get("evidence_refs") or []
        cited_keys: list[str] = []
        for ref in raw_refs:
            if isinstance(ref, str):
                cited_keys.append(ref)
            elif isinstance(ref, dict):
                val = ref.get("ref") or ref.get("id")
                if isinstance(val, str) and val:
                    cited_keys.append(val)
        provenance = payload.get("provenance") or {}
        if isinstance(provenance, dict):
            prim = provenance.get("primary_artifact")
            if isinstance(prim, str) and prim:
                cited_keys.append(prim)
            for corr in provenance.get("corroboration") or []:
                if isinstance(corr, str) and corr:
                    cited_keys.append(corr)
        if not cited_keys:
            self._clear_gate("contradiction_observable", case_state, turn_number)
            return decision
        contradicting: list[tuple[str, str]] = []
        for key in cited_keys:
            body = case_state.observables.get(key)
            if not isinstance(body, str) or not body:
                continue
            lowered = body.lower()
            for marker in _STRONG_POSITIVE_MARKERS:
                if marker in lowered:
                    contradicting.append((key, marker))
                    break
        if not contradicting:
            self._clear_gate("contradiction_observable", case_state, turn_number)
            return decision
        listing = "\n".join(
            f"  - {key} -> observable body contains '{marker}'"
            for key, marker in contradicting[:10]
        )
        directive_body = (
            "*** CONTRADICTION GATE -- NEGATIVE SUBMIT CITES POSITIVE EVIDENCE ***\n"
            f"You are closing this investigation as {kind.value} "
            f"(polarity={pol}) while payload.evidence_refs cites "
            f"{len(contradicting)} observable(s) whose bodies contain "
            "strong-positive markers.\n\n"
            "CITED OBSERVABLES WITH POSITIVE MARKERS:\n"
            f"{listing}\n\n"
            "REQUIRED for your next decision, choose ONE:\n"
            "  (a) Re-submit as a positive finding (direct_finding / "
            "crash_triage_report) that stands behind the cited "
            "evidence.\n"
            "  (b) Drop the contradicting refs from ``payload."
            "evidence_refs`` and cite only observables that support "
            "your negative conclusion.\n"
            "  (c) Explain in reasoning why the cited observable is "
            "not what it looks like (e.g. mitigating guard downstream), "
            "and stamp a rejection on the corresponding hypothesis id."
        )
        return self._reject_or_force(
            gate="contradiction_observable",
            decision=decision,
            case_state=case_state,
            turn_number=turn_number,
            directive=directive_body,
            payload_advisory_key="contradiction_observable_advisory",
            advisory_payload={
                "outcome_kind": kind.value,
                "polarity": pol,
                "contradicting": [
                    {"ref": k, "marker": m}
                    for k, m in contradicting[:20]
                ],
            },
            log_label="contradiction_observable",
        )

    async def _maybe_reject_submit_with_uncalled_tool_cite(
        self,
        *,
        decision: ReasoningTurnDecision,
        case_state: ReasoningCaseState,
        turn_number: int,
    ) -> ReasoningTurnDecision:
        """Issue #247 B3 tool-telemetry cross-check.

        Read the branch's ``mcp_call_log`` rows and build the set of
        MCP actions the branch actually invoked. Then extract every
        ``<server>:<action>`` / ``<server>.<action>`` token cited in
        the submit's ``evidence_refs`` / ``provenance`` and reject
        under cap when a cited pair is absent from the ran set.
        """
        if not getattr(self, "_tool_telemetry_crosscheck_enabled", False):
            self._reset_gate("tool_telemetry", case_state)
            return decision
        settled = self._settled_gate_result("tool_telemetry", decision, turn_number)
        if settled is not None:
            return settled
        payload = decision.payload or {}
        cited_pairs = _extract_cited_tool_pairs(payload)
        if not cited_pairs:
            self._clear_gate("tool_telemetry", case_state, turn_number)
            return decision
        ran_pairs: set[tuple[str, str]] = set()
        async with UnitOfWork() as uow:
            rows = (await uow.session.exec(
                _select(McpCallLogRecord)
                .where(McpCallLogRecord.investigation_id == self.investigation_id)
                .where(McpCallLogRecord.branch_id == self.branch_id),
            )).all()
        for row in rows:
            server = (row.server_id or "").strip().lower()
            action = (row.action or "").strip().lower()
            if server and action:
                ran_pairs.add((server, action))
        missing = sorted(
            {pair for pair in cited_pairs if pair not in ran_pairs},
        )
        if not missing:
            self._clear_gate("tool_telemetry", case_state, turn_number)
            return decision
        listing = "\n".join(
            f"  - {server}:{action}" for server, action in missing[:20]
        )
        directive_body = (
            "*** TOOL TELEMETRY GATE -- CITED TOOL NEVER RAN ***\n"
            f"Your submit cites {len(missing)} MCP tool(s) that this "
            "branch's mcp_call_log has no record of invoking. Either "
            "the cite is fabricated or the tool ran on a sibling "
            "branch and the observation was copied without re-running "
            "here.\n\n"
            "MISSING TOOL INVOCATIONS:\n"
            f"{listing}\n\n"
            "REQUIRED for your next decision, choose ONE:\n"
            "  (a) run the missing tool this turn (``action: tool_run`` "
            "with the correct server + action) so the log carries "
            "physical proof, then re-submit.\n"
            "  (b) drop the tool citation from ``payload."
            "evidence_refs`` / ``provenance`` and cite only sources "
            "this branch physically observed.\n\n"
            "This is issue #247 B3: an evidence chain that names a "
            "tool the branch never ran is not audit-safe."
        )
        return self._reject_or_force(
            gate="tool_telemetry",
            decision=decision,
            case_state=case_state,
            turn_number=turn_number,
            directive=directive_body,
            payload_advisory_key="tool_telemetry_advisory",
            advisory_payload={
                "missing": [
                    {"server": s, "action": a} for s, a in missing[:20]
                ],
            },
            log_label="tool_telemetry",
        )

    async def _maybe_reject_positive_submit_below_tool_work_floor(
        self,
        *,
        decision: ReasoningTurnDecision,
        case_state: ReasoningCaseState,
        turn_number: int,
    ) -> ReasoningTurnDecision:
        """Issue #251 evidentiary / tool-work floor for positive submits.

        A positive submit MUST rest on at least
        ``self._tool_work_floor_probes`` successful reachability /
        taint probe calls (read_function, callers_of, semantic_search,
        etc.). Below the floor the gate rejects and asks the branch to
        run one more probe.
        """
        floor = int(getattr(self, "_tool_work_floor_probes", 0) or 0)
        if floor <= 0:
            self._reset_gate("tool_work_floor", case_state)
            return decision
        settled = self._settled_gate_result("tool_work_floor", decision, turn_number)
        if settled is not None:
            return settled
        kind = self._terminal_outcome_kind(decision)
        if outcome_polarity(kind) != "positive":
            self._clear_gate("tool_work_floor", case_state, turn_number)
            return decision
        async with UnitOfWork() as uow:
            rows = (await uow.session.exec(
                _select(McpCallLogRecord)
                .where(McpCallLogRecord.investigation_id == self.investigation_id)
                .where(McpCallLogRecord.branch_id == self.branch_id)
                .where(McpCallLogRecord.status == "ready"),
            )).all()
        probe_count = 0
        for row in rows:
            action = (row.action or "").strip().lower()
            if action in _REACHABILITY_PROBE_ACTIONS:
                probe_count += 1
        if probe_count >= floor:
            self._clear_gate("tool_work_floor", case_state, turn_number)
            return decision
        directive_body = (
            "*** TOOL-WORK FLOOR -- POSITIVE SUBMIT UNDER-EVIDENCED ***\n"
            f"outcome_kind={kind.value} polarity=positive but only "
            f"{probe_count}/{floor} recognised reachability probes "
            "have been logged for this branch. A positive finding is "
            "not credible without at least one successful "
            "reachability / taint probe backing the cited sink.\n\n"
            "RECOGNISED PROBE ACTIONS: "
            + ", ".join(sorted(_REACHABILITY_PROBE_ACTIONS))
            + "\n\n"
            "REQUIRED for your next decision: run one of the actions "
            "above against the code path the finding names, then re-"
            "submit citing the resulting message id in ``payload."
            "evidence_refs``."
        )
        return self._reject_or_force(
            gate="tool_work_floor",
            decision=decision,
            case_state=case_state,
            turn_number=turn_number,
            directive=directive_body,
            payload_advisory_key="tool_work_floor_advisory",
            advisory_payload={
                "observed_probes": probe_count,
                "required": floor,
                "outcome_kind": kind.value,
            },
            log_label="tool_work_floor",
        )

    def _stamp_distinctness_score(
        self,
        *,
        decision: ReasoningTurnDecision,
        prior_outcomes: list[dict[str, Any]] | None = None,
    ) -> ReasoningTurnDecision:
        """Issue #256 / #010 / #10: stamp ``distinctness_score`` on any
        positive-polarity submit payload.

        Off by default disables the stamp entirely so the operator
        aggregator observes the pre-#256 shape. When on, the metric is
        deterministic (see
        :mod:`aila.modules.vr.services.distinctness`), so the value on
        the payload is auditable and reproducible offline.
        """
        if not getattr(self, "_distinctness_score_enabled", False):
            return decision
        if decision.action != "submit":
            return decision
        kind = self._terminal_outcome_kind(decision)
        if outcome_polarity(kind) != "positive":
            return decision
        payload = self._outcome_payload(decision)
        candidate_text = extract_candidate_text(payload)
        seed_hypotheses = [
            {"claim": h.claim}
            for h in (getattr(self, "_seed_hypotheses_cache", None) or [])
            if getattr(h, "claim", None)
        ]
        corpus = extract_corpus_texts(
            seed_hypotheses=seed_hypotheses,
            prior_outcomes=list(prior_outcomes or []),
        )
        score = compute_distinctness_score(candidate_text, corpus)
        new_payload = dict(decision.payload or {})
        new_payload["distinctness_score"] = round(score, 4)
        new_payload["distinctness_corpus_size"] = len(corpus)
        return decision.model_copy(update={"payload": new_payload})

    async def _apply_wave2_submit_gates(
        self,
        *,
        decision: ReasoningTurnDecision,
        case_state: ReasoningCaseState,
        turn_number: int,
        prior_outcomes: list[dict[str, Any]] | None,
    ) -> ReasoningTurnDecision:
        """Run the wave-2 submit-time gates in a deterministic order.

        Runs from cheapest to most expensive so a cheap-reject exits
        before we touch the DB:

        1. positive-submit-needs-confirmed-evidence (in-memory only).
        2. negative-submit-contradicts-observable  (in-memory only).
        3. tool-telemetry cross-check              (one indexed SELECT).
        4. tool-work floor                         (one indexed SELECT).
        5. distinctness-score stamp (pass-through, always last).

        Any reject swap short-circuits the chain: the returned
        decision is no longer ``action="submit"`` so downstream gates
        pass through unchanged.
        """
        decision = self._maybe_reject_positive_submit_without_confirmed_evidence(
            decision=decision, case_state=case_state, turn_number=turn_number,
        )
        if decision.action != "submit":
            return decision
        decision = self._maybe_reject_negative_submit_contradicting_observable(
            decision=decision, case_state=case_state, turn_number=turn_number,
        )
        if decision.action != "submit":
            return decision
        decision = await self._maybe_reject_submit_with_uncalled_tool_cite(
            decision=decision, case_state=case_state, turn_number=turn_number,
        )
        if decision.action != "submit":
            return decision
        decision = await self._maybe_reject_positive_submit_below_tool_work_floor(
            decision=decision, case_state=case_state, turn_number=turn_number,
        )
        if decision.action != "submit":
            return decision
        return self._stamp_distinctness_score(
            decision=decision, prior_outcomes=prior_outcomes,
        )

    def _maybe_reject_unsupported_action(
        self,
        *,
        decision: Any,
        case_state: Any,
        turn_number: int,
    ) -> Any:
        """Flag ``artifact_query`` (forensics-only) as unsupported for VR.

        The shared ``ReasoningAction`` schema accepts it, so VR must reject
        it explicitly rather than let it fall through to a plain TEXT turn.
        """
        del turn_number
        if decision.action != "artifact_query":
            return decision
        case_state.observables["_directive.unsupported_action_rejected"] = (
            "[UNSUPPORTED ACTION: artifact_query]\n"
            "artifact_query is not supported for the vr module. Nothing was "
            "queried or recorded as a success.\n\n"
            "Valid vr actions: tool_run / reasoning / submit / "
            "submit_outcome_review / edit_outcome. Pick one of these for "
            "your next turn."
        )
        return decision

    def _maybe_reject_fanout_submit(
        self,
        *,
        decision: Any,
        inv: Any,
        case_state: Any,
        turn_number: int,
    ) -> Any:
        """VR override: chain the wave-2 gates onto the fanout hook.

        The platform base's :meth:`_maybe_reject_fanout_submit` fires
        LAST on every submit. Overriding it here lets VR run its new
        gates (issues #247 / #249 / #251 / #254 / #256) without
        modifying the platform base or reordering the existing chain.
        A non-submit decision or a non-VR module skips these gates
        entirely.
        """
        del inv
        if decision.action != "submit":
            return decision
        # DB-reading gates + distinctness stamp already ran on the
        # async path from ``_maybe_reject_submit_when_draft_pending``.
        # Here we re-apply the cheap in-memory gates only.
        return self._wave2_submit_gates_sync(
            decision=decision,
            case_state=case_state,
            turn_number=turn_number,
        )

    def _wave2_submit_gates_sync(
        self,
        *,
        decision: ReasoningTurnDecision,
        case_state: ReasoningCaseState,
        turn_number: int,
    ) -> ReasoningTurnDecision:
        """Synchronous re-check for the platform's fanout hook.

        The DB-reading gates (tool telemetry, tool-work floor) and the
        distinctness stamp already ran on the async path from
        :meth:`_maybe_reject_submit_when_draft_pending`. Re-running the
        in-memory gates here is defensive: it catches a subclass or
        integration that bypasses the draft-pending hook. The
        distinctness stamp is NOT repeated so the async path's value
        (computed against the real prior-outcome corpus) is preserved.
        """
        decision = self._maybe_reject_positive_submit_without_confirmed_evidence(
            decision=decision, case_state=case_state, turn_number=turn_number,
        )
        if decision.action != "submit":
            return decision
        return self._maybe_reject_negative_submit_contradicting_observable(
            decision=decision, case_state=case_state, turn_number=turn_number,
        )

    def _settled_gate_result(
        self, gate: str, decision: ReasoningTurnDecision, turn_number: int,
    ) -> ReasoningTurnDecision | None:
        """Return what a wave-2 gate already decided this turn, or ``None``
        when the gate must evaluate.

        A gate that passed or force-through settled with ``decision``
        unchanged. A gate that rejected replays the exact rejection it
        issued this turn, so a same-turn re-entry neither re-derives the
        terminal kind nor bumps the reject counter again (issue #298).
        Settlement is keyed by turn, so the next turn evaluates normally.
        """
        if self._settled_wave2_gates.get(gate) != turn_number:
            return None
        rejected = self._wave2_rejections.get(gate)
        if rejected is not None and rejected[0] == turn_number:
            return rejected[1]
        return decision

    def _reset_gate(self, gate: str, case_state: ReasoningCaseState) -> None:
        """Drop this gate's rejection state without settling the gate.

        Removes the ``_gate.<gate>.reject_count`` counter, the mandatory
        ``_directive.gate.<gate>.rejected`` directive, the rejection
        stored for same-turn replay, and the gate's settled-turn entry.
        A disabled gate calls this before returning (gate config reloads
        every turn), so a rejection issued while the gate was enabled
        stops rendering as a mandatory directive, and a re-enable on the
        same turn or a later one evaluates normally.
        """
        case_state.observables.pop(f"_gate.{gate}.reject_count", None)
        case_state.observables.pop(f"_directive.gate.{gate}.rejected", None)
        self._wave2_rejections.pop(gate, None)
        self._settled_wave2_gates.pop(gate, None)

    def _clear_gate(
        self, gate: str, case_state: ReasoningCaseState, turn_number: int,
    ) -> None:
        """Reset this gate via :meth:`_reset_gate`, then record that it
        settled this turn.

        Called on the pass branch of every wave-2 gate and on a
        force-through, so a later regression on the same branch starts
        fresh. The settled record lets the same-turn fanout re-entry
        skip a gate that already decided (issues #298 / #299); it is
        keyed by turn, so the next turn evaluates normally.
        """
        self._reset_gate(gate, case_state)
        self._settled_wave2_gates[gate] = turn_number

    def _reject_or_force(
        self,
        *,
        gate: str,
        decision: ReasoningTurnDecision,
        case_state: ReasoningCaseState,
        turn_number: int,
        directive: str,
        payload_advisory_key: str,
        advisory_payload: dict[str, Any],
        log_label: str,
    ) -> ReasoningTurnDecision:
        """Shared reject-under-cap / force-through-over-cap machinery.

        Uses ``self._unresolved_hyp_reject_cap`` as the shared ceiling
        (matches every hypothesis gate's mental model). The counter lives
        at the reserved ``_gate.<name>.reject_count`` key, which the agent
        cannot write and no observable cap evicts. The rejection
        directive lives under the reserved
        ``_directive.gate.<name>.rejected`` key so
        ``render_active_directives_section`` surfaces it as a mandatory
        directive on the next turn.

        The rejected submit is emitted as a ``reasoning`` decision whose
        ``reasoning`` field carries the rejection text, so the agent reads
        the rejection back as its own turn message rather than as a
        synthesized empty ``tool_run``.

        An under-cap reject settles the gate for this turn and stores the
        rejection it returns, so same-turn re-entry replays it (issue
        #298). A force-through clears the gate via :meth:`_clear_gate`.
        """
        cap = int(getattr(self, "_unresolved_hyp_reject_cap", 3) or 3)
        counter_key = f"_gate.{gate}.reject_count"
        directive_key = f"_directive.gate.{gate}.rejected"
        prior = int(case_state.observables.get(counter_key, 0) or 0)
        new_count = prior + 1
        if new_count > cap:
            _log.warning(
                "%s submit FORCED THROUGH after %d rejections inv=%s "
                "branch=%s turn=%d",
                log_label, prior, self.investigation_id,
                self.branch_id, turn_number,
            )
            new_payload = dict(decision.payload or {})
            new_payload[payload_advisory_key] = {
                **advisory_payload,
                "forced_through_after_rejects": prior,
            }
            self._clear_gate(gate, case_state, turn_number)
            return decision.model_copy(update={"payload": new_payload})
        _log.info(
            "%s submit REJECTED inv=%s branch=%s turn=%d rejects=%d/%d",
            log_label, self.investigation_id, self.branch_id,
            turn_number, new_count, cap,
        )
        case_state.observables[counter_key] = new_count
        case_state.observables[directive_key] = (
            directive
            + f"\n\nRejection {new_count}/{cap} on this branch. After "
            f"{cap} rejections the submit is forced through with a "
            f"``{payload_advisory_key}`` stamped on the payload."
        )
        payload = decision.payload or {}
        original_answer = (payload.get("answer") or decision.answer or "")[:1000]
        rejected_text = (
            f"[{log_label.upper()} GATE: submit rejected -- see "
            f"{directive_key}]\nOriginal submit attempt:\n{original_answer}"
        )
        rejection = decision.model_copy(update={
            "action": "reasoning",
            "reasoning": rejected_text,
            "payload": {
                **payload,
                f"_gate.{gate}.rejected": True,
                f"_gate.{gate}.reject_count": new_count,
            },
        })
        self._wave2_rejections[gate] = (turn_number, rejection)
        self._settled_wave2_gates[gate] = turn_number
        return rejection

    async def _evaluate_kill_criteria_this_turn(
        self,
        *,
        case_state: ReasoningCaseState,
        turn_number: int,
    ) -> None:
        """Issue #249 W10 / #262 per-turn kill_criterion evaluator.

        For every live hypothesis with a non-empty ``kill_criterion``,
        cross the criterion tokens against the current tool-prefix
        observable bodies. A token-overlap ratio above the configured
        threshold writes one truth signal to the ledger. When the
        criterion phrasing plus the observation body carry a
        contradicting pair (guard-language on one side + missing /
        unchecked language on the other) the signal is written as an
        ``adjudication`` verdict ``refuted``; otherwise it lands as a
        neutral ``discovery`` entry the aggregator can weigh.

        Bounded per turn: at most
        ``self._kill_criterion_scan_cap`` hypotheses are scanned and
        each hypothesis writes at most one ledger entry per turn
        (idempotency-keyed on ``kc:<branch>:<hyp>:<turn>``).
        """
        cap = int(getattr(self, "_kill_criterion_scan_cap", 0) or 0)
        if cap <= 0:
            return
        threshold = float(
            getattr(self, "_kill_criterion_overlap_threshold", 0.5) or 0.5,
        )
        live = [
            h for h in case_state.hypotheses
            if h.id and (getattr(h, "kill_criterion", "") or "").strip()
        ]
        if not live:
            return
        # Collect tool-prefix observable bodies once per turn.
        obs_bodies: list[tuple[str, str, str]] = []
        for key, val in case_state.observables.items():
            if not isinstance(key, str):
                continue
            if not (
                key.startswith("audit_mcp:")
                or key.startswith("audit_mcp.")
                or key.startswith("rea:")
                or key.startswith("rea.")
                or key.startswith("reverser_belt:")
                or key.startswith("reverser_belt.")
                or key.startswith("android_mcp:")
                or key.startswith("android_mcp.")
                # Issue #148: dynamic-analysis signals participate in
                # kill-criteria exactly like the MCP tool-prefix readings.
                # ``fuzz:`` is projected from the live fuzz campaign
                # coverage/crash feedback messages by
                # :meth:`_consume_pending_operator_messages` ->
                # :meth:`_inject_promotion_directives`; ``symbolic:`` and
                # ``dynamic:`` are projected by the symbolic.explore /
                # dynamic.run_dynamic VR tool adapters. Each carries a
                # colon-joined ``<prefix>:<subject>:<kind>`` key; the dot
                # form is accepted for parity with the MCP prefixes above.
                or key.startswith("fuzz:")
                or key.startswith("fuzz.")
                or key.startswith("symbolic:")
                or key.startswith("symbolic.")
                or key.startswith("dynamic:")
                or key.startswith("dynamic.")
            ):
                continue
            if not isinstance(val, str) or not val:
                continue
            lowered = val.lower()
            obs_bodies.append((key, val, lowered))
        if not obs_bodies:
            return
        from aila.modules.vr.services.distinctness import tokenize as _tok
        ledger = LedgerService()
        for hyp in live[:cap]:
            criterion = hyp.kill_criterion.strip()
            crit_tokens = _tok(criterion)
            if not crit_tokens:
                continue
            best_key: str | None = None
            best_ratio = 0.0
            best_body_low = ""
            for key, _body, lowered in obs_bodies:
                obs_tokens = _tok(lowered)
                if not obs_tokens:
                    continue
                overlap = len(crit_tokens & obs_tokens) / float(
                    len(crit_tokens),
                )
                if overlap > best_ratio:
                    best_ratio = overlap
                    best_key = key
                    best_body_low = lowered
            if best_key is None or best_ratio < threshold:
                continue
            crit_low = criterion.lower()
            guard_side = any(m in crit_low for m in _KILL_GUARD_MARKERS)
            missing_side = any(m in best_body_low for m in _KILL_MISSING_MARKERS)
            refuted = guard_side and missing_side
            payload = {
                "kind": "kill_criterion_signal",
                "hypothesis_id": hyp.id,
                "criterion": criterion[:400],
                "matched_observable": best_key,
                "overlap_ratio": round(best_ratio, 3),
                "author_branch_id": self.branch_id,
                "turn": turn_number,
            }
            idem = f"kc:{self.branch_id}:{hyp.id}:{turn_number}"
            try:
                if refuted:
                    await ledger.append_adjudication(
                        self.investigation_id,
                        self.branch_id,
                        verdict="refuted",
                        reason=(
                            "kill_criterion satisfied by observation "
                            f"{best_key} (overlap {best_ratio:.2f})"
                        ),
                        cited_evidence=[best_key],
                        target_hypothesis_id=hyp.id,
                    )
                else:
                    await ledger.append_general(
                        self.investigation_id,
                        self.branch_id,
                        "discovery",
                        payload,
                        idempotency_key=idem,
                    )
            except (OSError, RuntimeError, ValueError) as exc:
                _log.info(
                    "kill_criterion signal write skipped inv=%s branch=%s "
                    "hyp=%s err=%s",
                    self.investigation_id, self.branch_id, hyp.id, exc,
                )


# ---------------------------------------------------------------------------
# Wave-2 gate module-level constants.
#
# Kept out of the class body so unit tests can import the same values the
# gates read at run time without instantiating a full researcher.
# ---------------------------------------------------------------------------

# Issue #249 W7: keyword set that marks an observation body as
# STRONG-POSITIVE evidence a negative submit MUST NOT quietly override.
# Kept small and deliberately concrete -- a wider set would fire on
# neutral prose about crash reports and starve the negative path.
_STRONG_POSITIVE_MARKERS: frozenset[str] = frozenset({
    "reproduced",
    "reproducer",
    "poc succeeded",
    "poc succeeds",
    "confirmed exploit",
    "confirmed vulnerability",
    "confirmed overflow",
    "arbitrary write",
    "arbitrary read",
    "rce confirmed",
    "code execution",
    "sigsegv",
    "asan: ",
    "==error==",
    "heap-buffer-overflow",
    "stack-buffer-overflow",
    "use-after-free",
})

# Issue #251 evidentiary floor: MCP actions we accept as
# reachability / taint probes. Anything else the branch runs is fine
# but does not count toward the floor.
_REACHABILITY_PROBE_ACTIONS: frozenset[str] = frozenset({
    "read_function",
    "read_lines",
    "callers_of",
    "callees_of",
    "function_xrefs",
    "get_xrefs",
    "semantic_search",
    "search_functions",
    "search_constants",
    "search_bitfields",
    "find_related",
    "deep_audit",
})

# Issue #249 W10 kill_criterion classifier hints. A guard-side
# criterion talks about the presence of a check; a missing-side
# observation body describes the absence of one. Both being present
# in the matched pair upgrades the truth signal from a neutral
# discovery to an ``adjudication`` verdict ``refuted``.
_KILL_GUARD_MARKERS: tuple[str, ...] = (
    "check", "bounds", "guard", "validate", "sanitize",
    "length limit", "range check", "assert",
)
_KILL_MISSING_MARKERS: tuple[str, ...] = (
    "no check", "unchecked", "no bounds", "no guard",
    "missing check", "unsanitized", "not validated",
    "without check", "no length",
)


def _fuzz_observable_for_row(
    row: Any,
    payload: dict[str, Any],
    text: str,
) -> tuple[str, str] | None:
    """Project a consumed fuzz-feedback message row into a kill-criteria
    observable ``(key, body)`` pair, or ``None`` when the row is not a
    fuzz signal (issue #148).

    Two live producers in
    :mod:`aila.modules.vr.services.fuzz_service` write the rows this
    reads:

    * ``_emit_coverage_delta_feedback`` -- a SYSTEM message with
      ``sender_id == "fuzz_coverage"`` whose payload carries
      ``campaign_id`` + ``coverage_pct``. Projected as
      ``fuzz:<campaign>:coverage_delta``.
    * ``_emit_crash_confirmed_feedback`` -- an OPERATOR steering whose
      ``auto_steering_key`` is ``fuzz_crash:<campaign>:<stack_hash>``.
      Projected as ``fuzz:<campaign>:crash``.

    The body is the message text verbatim (the same coverage/crash
    summary the agent already reads as chat) so the kill-criteria
    token-overlap scan has real content to match against. Returns
    ``None`` for any other message so non-fuzz operator steering is
    never mistaken for a dynamic-analysis signal.
    """
    body = (text or "").strip()
    if not body:
        return None
    sender_id = str(getattr(row, "sender_id", "") or "")
    if sender_id == "fuzz_coverage":
        campaign = str(payload.get("campaign_id") or "").strip()
        if campaign:
            return f"fuzz:{campaign}:coverage_delta", body
        return None
    steering_key = str(getattr(row, "auto_steering_key", "") or "")
    if steering_key.startswith("fuzz_crash:"):
        parts = steering_key.split(":")
        # fuzz_crash:<campaign_id>:<stack_hash>
        campaign = parts[1].strip() if len(parts) >= 2 else ""
        if campaign:
            return f"fuzz:{campaign}:crash", body
    return None


def _extract_cited_tool_pairs(
    payload: dict[str, Any],
) -> set[tuple[str, str]]:
    """Return the set of ``(server, action)`` pairs cited in a submit
    payload's evidence chain (issue #247 B3).

    Scans ``evidence_refs`` (bare strings + structured dicts),
    ``provenance.primary_artifact`` / ``corroboration``, and any
    ``tool_calls`` sidecar list the agent may attach. Recognises both
    the ``server:action`` and ``server.action`` conventions VR uses.
    """
    pairs: set[tuple[str, str]] = set()

    def _absorb_string(raw: str) -> None:
        for match in _TOOL_CITE_RE.finditer(raw):
            server = match.group(1).lower()
            action = match.group(2).lower()
            pairs.add((server, action))

    for ref in payload.get("evidence_refs") or []:
        if isinstance(ref, str):
            _absorb_string(ref)
        elif isinstance(ref, dict):
            tool = ref.get("tool")
            action = ref.get("action")
            if isinstance(tool, str) and isinstance(action, str):
                pairs.add((tool.strip().lower(), action.strip().lower()))
            ref_val = ref.get("ref") or ref.get("id")
            if isinstance(ref_val, str):
                _absorb_string(ref_val)
    provenance = payload.get("provenance") or {}
    if isinstance(provenance, dict):
        prim = provenance.get("primary_artifact")
        if isinstance(prim, str):
            _absorb_string(prim)
        for corr in provenance.get("corroboration") or []:
            if isinstance(corr, str):
                _absorb_string(corr)
    for call in payload.get("tool_calls") or []:
        if isinstance(call, dict):
            tool = call.get("tool")
            action = call.get("action") or call.get("name")
            if isinstance(tool, str) and isinstance(action, str):
                pairs.add((tool.strip().lower(), action.strip().lower()))
    return pairs


_TOOL_CITE_RE = re.compile(
    r"\b(audit_mcp|rea|reverser_belt|android_mcp|knowledge)"
    r"[:.]([a-z_][a-z0-9_]*)\b",
    re.IGNORECASE,
)

# Issue #303: a positive submit whose ``payload.evidence_refs`` is empty
# has its explicit ``path:line`` citations (answer, source_ref,
# sink_ref) normalized into refs when a same-branch tool observation
# carries a matching coordinate header. This is normalization of
# model-provided citations only: it is not ambiguity detection, not
# routing, and it never satisfies the live ``confirmed_by`` requirement.
_HYDRATION_MAX_TEXT_CHARS = 4000
_HYDRATION_MAX_CITATIONS = 16
_HYDRATION_OBSERVABLE_PREFIXES: tuple[str, ...] = (
    "audit_mcp.", "audit_mcp:",
    "rea.", "rea:",
    "reverser_belt.", "reverser_belt:",
    "android_mcp.", "android_mcp:",
)
_HYDRATION_FILE_LINE_RE = re.compile(
    r"(?<![\w./\\-])([\w.\-/\\]*\w\.\w+):([1-9]\d*)(?:-([1-9]\d*))?(?!\w)",
)
# Coordinate headers the tool adapters write at the top of an
# observation body: ``=== <path>:<start>-<end> ...===``.
_HYDRATION_COORD_HEADER_RE = re.compile(
    r"^=== (?P<path>\S.*?):(?P<start>\d+)-(?P<end>\d+)(?=[ \]])",
    re.MULTILINE,
)
_HYDRATION_NO_BODY_MARKER = "!! NO BODY AVAILABLE !!"


class _FileLineCitation(NamedTuple):
    text: str
    path: str
    start: int
    end: int


class _BranchCoordinate(NamedTuple):
    observation_id: str
    path: str
    start: int
    end: int


def _has_checkable_refs(refs: Any) -> bool:
    return isinstance(refs, list) and any(
        (isinstance(r, str) and r.strip()) or (isinstance(r, dict) and r)
        for r in refs
    )


def _extract_file_line_citations(texts: list[str]) -> list[_FileLineCitation]:
    """Explicit ``path:line`` / ``path:start-end`` citations in first-
    occurrence order, deduped by normalized text, capped at
    ``_HYDRATION_MAX_CITATIONS``. Each text is read only up to
    ``_HYDRATION_MAX_TEXT_CHARS``. Reversed ranges are skipped."""
    seen: set[str] = set()
    found: list[_FileLineCitation] = []
    for text in texts:
        for match in _HYDRATION_FILE_LINE_RE.finditer(
            text[:_HYDRATION_MAX_TEXT_CHARS],
        ):
            path = match.group(1)
            start = int(match.group(2))
            end = int(match.group(3)) if match.group(3) else start
            if end < start:
                continue
            label = f"{path}:{start}" if end == start else f"{path}:{start}-{end}"
            if label in seen:
                continue
            seen.add(label)
            found.append(_FileLineCitation(label, path, start, end))
            if len(found) >= _HYDRATION_MAX_CITATIONS:
                return found
    return found


def _branch_tool_coordinates(
    case_state: ReasoningCaseState,
) -> list[_BranchCoordinate]:
    """Coordinate headers carried by this branch's tool observations.

    Only keys under a recognized tool-server prefix count. Reserved
    ``_directive.`` / ``_gate.`` / ``_recall.`` / ``_ledger.`` keys and
    agent scratchpad keys are never match sources. Observations whose
    body reports ``NO BODY AVAILABLE`` are excluded: their header names
    a coordinate the tool did not return.
    """
    coords: list[_BranchCoordinate] = []
    for key, value in case_state.observables.items():
        if not key.startswith(_HYDRATION_OBSERVABLE_PREFIXES):
            continue
        if not isinstance(value, str) or _HYDRATION_NO_BODY_MARKER in value:
            continue
        for header in _HYDRATION_COORD_HEADER_RE.finditer(value):
            coords.append(_BranchCoordinate(
                observation_id=key,
                path=header.group("path").replace("\\", "/"),
                start=int(header.group("start")),
                end=int(header.group("end")),
            ))
    return coords


def _coordinate_covers(citation: _FileLineCitation, coord: _BranchCoordinate) -> bool:
    """Exact path (or a whole trailing path when the citation carries
    directories) AND the cited line range inside the header range."""
    cited = citation.path.replace("\\", "/")
    path_ok = coord.path == cited or (
        "/" in cited and coord.path.endswith("/" + cited)
    )
    return path_ok and coord.start <= citation.start and citation.end <= coord.end


def _hydrate_positive_submit_evidence_refs(
    *,
    decision: ReasoningTurnDecision,
    case_state: ReasoningCaseState,
) -> ReasoningTurnDecision:
    """Issue #303: attach matching explicit citations as evidence refs.

    Each citation that matches a same-branch observation becomes
    ``{"kind": "source_citation", "ref": "<path>:<line> [<observation_id>]"}``
    and is recorded under ``positive_submit_evidence_hydration_advisory``.
    With no match the decision is returned unchanged.
    """
    payload = decision.payload or {}
    texts = [
        value for value in (
            payload.get("answer") or decision.answer or "",
            payload.get("source_ref") or "",
            payload.get("sink_ref") or "",
        )
        if isinstance(value, str)
    ]
    coords = _branch_tool_coordinates(case_state)
    hydrated_refs: list[dict[str, str]] = []
    hydrated: list[dict[str, str]] = []
    for citation in _extract_file_line_citations(texts):
        coord = next(
            (c for c in coords if _coordinate_covers(citation, c)), None,
        )
        if coord is None:
            continue
        hydrated_refs.append({
            "kind": "source_citation",
            "ref": f"{citation.text} [{coord.observation_id}]",
        })
        hydrated.append({
            "citation": citation.text,
            "observation_id": coord.observation_id,
        })
    if not hydrated_refs:
        return decision
    new_payload = dict(payload)
    new_payload["evidence_refs"] = hydrated_refs
    new_payload["positive_submit_evidence_hydration_advisory"] = {
        "hydrated": hydrated,
        "message": (
            f"Hydrated {len(hydrated)} explicit file:line citation(s) from "
            "answer/source_ref/sink_ref into payload.evidence_refs; each "
            "matches a same-branch tool observation's coordinate header. "
            "Hydration does not satisfy the live `confirmed_by` requirement."
        ),
    }
    return decision.model_copy(update={"payload": new_payload})


def _render_target_snapshot_section(snapshot: dict[str, Any]) -> str:
    """Render the primary-target snapshot so the agent grounds on
    concrete artifact metadata instead of treating the target id as
    an opaque UUID.

    Without this block the agent saw only ``Primary target: <uuid>``
    and defaulted to the binary list tool even when the target was a
    source repo already cloned + indexed by audit-mcp.
    The block surfaces:
      - kind + language
      - descriptor (repo_url / upload_filename / binary_id)
      - resolved MCP handles (audit_mcp_index_id / binary_id) so the
        agent passes the right id to the bridge
      - which MCP servers + fuzzing engines + strategies are
        APPLICABLE to this target kind
      - the top 5 ranked candidate functions, when capability_profile
        carries them
      - a hard rule that tells the agent which MCP family to use

    Returns "" when snapshot is empty so the caller concatenates
    unconditionally.
    """
    if not snapshot:
        return ""
    lines: list[str] = ["# Primary target snapshot\n"]
    kind = snapshot.get("kind") or "?"
    name = snapshot.get("display_name") or "?"
    lang = snapshot.get("primary_language") or ""
    sec_lang = snapshot.get("secondary_languages") or []
    state = snapshot.get("analysis_state") or "?"
    handles = snapshot.get("mcp_handles") or {}
    descriptor = snapshot.get("descriptor") or {}
    applicable_mcp = snapshot.get("applicable_mcp_servers") or []
    applicable_engines = snapshot.get("applicable_fuzzing_engines") or []
    applicable_strategies = snapshot.get("applicable_strategies") or []
    ranked = snapshot.get("functions_of_interest") or []
    attack_surface = snapshot.get("attack_surface") or []

    lines.append(f"kind: {kind}")
    lines.append(f"display_name: {name}")
    if lang:
        sec_str = (
            f" (secondary: {', '.join(sec_lang)})" if sec_lang else ""
        )
        lines.append(f"language: {lang}{sec_str}")
    lines.append(f"analysis_state: {state}")

    descriptor_keys = ("repo_url", "vulnerable_ref", "patched_ref",
                       "upload_filename", "binary_id", "download_url")
    descriptor_pairs: list[str] = []
    for key in descriptor_keys:
        value = descriptor.get(key)
        if value:
            descriptor_pairs.append(
                f"{key}={redact_git_source_text(str(value))}",
            )
    if descriptor_pairs:
        lines.append("descriptor: " + " · ".join(descriptor_pairs))

    if handles:
        handle_pairs = [f"{k}={v}" for k, v in handles.items() if v]
        if handle_pairs:
            lines.append("mcp_handles: " + " · ".join(handle_pairs))

    # Hard rule on which MCP family to use. This is the most
    # important line in the section -- without it the LLM defaults
    # to whichever tool name catches its eye.
    rule = _mcp_family_rule_for_kind(kind, handles)
    if rule:
        lines.append("")
        lines.append(rule)

    if applicable_mcp:
        lines.append(f"applicable_mcp_servers: {', '.join(applicable_mcp)}")
    if applicable_engines:
        lines.append(f"applicable_fuzzing_engines: {', '.join(applicable_engines)}")
    if applicable_strategies:
        lines.append(f"applicable_strategies: {', '.join(applicable_strategies)}")

    if ranked:
        lines.append("")
        lines.append("ranked candidate functions (top 5 by composite score):")
        for entry in ranked[:5]:
            entry_name = (
                entry.get("name") or entry.get("function_name") or "?"
            )
            score = entry.get("score")
            score_str = f"score={score:.2f}" if isinstance(score, (int, float)) else ""
            reasons = entry.get("reasons") or []
            reason_str = "; ".join(str(r) for r in reasons[:2])
            lines.append(
                f"  - {entry_name}"
                + (f" ({score_str})" if score_str else "")
                + (f" -- {reason_str}" if reason_str else "")
            )

    if attack_surface:
        lines.append("")
        lines.append("attack_surface entries (top 5):")
        for entry in attack_surface[:5]:
            ek = entry.get("kind") or "?"
            en = entry.get("name") or "?"
            loc = entry.get("location") or ""
            sev = entry.get("severity_hint") or ""
            extras = []
            if loc:
                extras.append(f"@{loc}")
            if sev:
                extras.append(f"sev={sev}")
            lines.append(
                f"  - [{ek}] {en}"
                + (" " + " ".join(extras) if extras else "")
            )

    lines.append("")
    return redact_git_source_text("\n".join(lines) + "\n")


def _mcp_family_rule_for_kind(
    kind: str | None, handles: dict[str, Any],
) -> str:
    """Emit a one-line rule telling the agent which MCP server to use.

    Picks the right family based on target kind + the handles that
    actually exist. This is what stops the agent from drifting to the
    wrong tool family. By construction we ONLY mention the applicable
    server -- never name the one we want the agent to avoid, because
    LLMs latch on to negated mentions ("Do NOT call <server>"
    keeps that server in their attention budget).
    """
    k = (kind or "").lower()
    if k == "source_repo":
        idx = handles.get("audit_mcp_index_id")
        if idx:
            return (
                f"!!! INDEX_ID FOR THIS INVESTIGATION: `{idx}` !!!\n"
                f"RULE: source repo. EVERY audit_mcp tool call MUST pass "
                f"`index_id=\"{idx}\"`. Do NOT pass the branch name "
                f"(\"main\", \"master\", \"HEAD\", \"trunk\", \"current\", "
                f"\"latest\", \"default\") -- those are placeholders the "
                f"agent commonly hallucinates and they all bounce back as "
                f"`Unknown index`, costing a 30s LLM retry. Copy the "
                f"index_id verbatim from the line above, every call, no "
                f"variation. The bridge auto-corrects placeholders to the "
                f"right id but each correction still rounds-trips a turn."
            )
        return (
            "RULE: source repo. Use **audit_mcp** tools. If you need an "
            "index_id, the target's ingestion may not be complete "
            "(check analysis_state)."
        )
    if k == "android_apk":
        idx = handles.get("audit_mcp_decompiled_index_id")
        apk_path = handles.get("android_mcp_apk_path")
        parts: list[str] = []
        if idx:
            parts.append(
                "For source-graph queries against the jadx-decompiled "
                f"Java tree, use **audit_mcp** with `index_id=\"{idx}\"`."
            )
        else:
            parts.append(
                "For source-graph queries against the jadx-decompiled "
                "Java tree, use **audit_mcp**. If you need an index_id, "
                "the target's decompiled-index stage may still be "
                "running (check analysis_state)."
            )
        if apk_path:
            parts.append(
                "For APK-specific facts -- manifest, permissions, "
                "signing certificates, behaviour classification, "
                "drozer / LIEF / YARA -- "
                f"use **android_mcp** with `apk_path=\"{apk_path}\"`."
            )
        else:
            parts.append(
                "For APK-specific facts -- manifest, permissions, "
                "signing certificates, behaviour classification, "
                "drozer / LIEF / YARA -- "
                "use **android_mcp**. The bridge resolves the APK "
                "path from the target descriptor automatically."
            )
        parts.append(
            "For NATIVE LIBRARY analysis (lib/arm64-v8a/*.so, "
            "lib/armeabi-v7a/*.so -- e.g. libucs-credential.so, "
            "anti-tamper .so, JNI crypto .so) use **rea** tools. The "
            "target .so is bound automatically per call (server-side) -- "
            "start with `rea.binary_overview` for orientation, then "
            "`rea.procedure_pseudo_code(procedure=<name-or-address>)`, "
            "`rea.procedure_assembly`, `rea.xrefs`, "
            "`rea.inspect_pe_imports`, `rea.search_bytes`, etc. For "
            "capability / crypto / taint work reach to "
            "**reverser_belt** (`capa_scan`, `detect_crypto_primitives`, "
            "`interprocedural_taint` -- target bound the same way). "
            "NEVER try to analyze native .so files via audit_mcp "
            "(source-graph indexer is Java/Kotlin only) or via "
            "android_mcp (APK-level facets only, no instruction-level "
            "decompilation). .so files in lib/<abi>/ are ELF "
            "binaries -- rea is the only correct tool."
        )
        return "RULE: " + " ".join(parts)
    if k in {
        "native_binary", "ipa", "jar", "dotnet_assembly",
        "kernel_image", "kernel_module", "hypervisor_image",
    }:
        return (
            "RULE: binary target. Use **rea** tools (target bound "
            "automatically per call) for decompilation, disassembly, "
            "xrefs, and call graphs; reach to **reverser_belt** for "
            "capa / crypto / taint / emulation / exploitability."
        )
    return ""



def _render_prior_submissions_section(
    outcomes: list[dict[str, Any]],
    investigation_kind: str,
) -> str:
    """Render prior submissions as a markdown block for the prompt.

    Tells the agent what it already concluded on prior runs so it
    doesn't re-derive the same root cause on every re-enqueue.
    Returns "" when no prior outcomes -- caller concatenates
    unconditionally.
    """
    if not outcomes:
        return ""
    lines: list[str] = [
        "# Prior submissions (you have run this investigation before)",
        "",
        f"You previously submitted **{len(outcomes)}** terminal outcome(s) "
        f"for this investigation. The platform has those answers on file. "
        f"Your job on this run is NOT to re-derive the same root cause "
        f"and re-submit it.",
        "",
    ]
    for i, o in enumerate(outcomes, 1):
        ts = (o.get("created_at") or "")[:19].replace("T", " ")
        kind = o.get("outcome_kind") or "?"
        conf = o.get("confidence") or "?"
        ans = (o.get("answer") or "").strip()
        excerpt = ans[:600] + ("..." if len(ans) > 600 else "")
        orders = o.get("variant_hunt_orders") or []
        comp = o.get("affected_components") or []
        lines.append(f"## Prior submission {i}/{len(outcomes)} - {ts} ({kind}, conf={conf})")
        lines.append(
            f"outcome_id={o.get('outcome_id') or '?'} "
            f"branch_id={o.get('branch_id') or '?'} "
            f"state={o.get('state') or '?'} "
            f"dispatch_status={o.get('dispatch_status') or '?'}"
        )
        if o.get("content_signature"):
            lines.append(f"content_signature={o['content_signature']}")
        if o.get("is_projection"):
            discovery_ids = o.get("ledger_discovery_ids") or [
                o.get("ledger_discovery_id"),
            ]
            lines.append(
                "ledger projection: "
                f"discovery_ids={discovery_ids} "
                f"review_state={o.get('review_state') or 'unverified'}"
            )
            if o.get("state") == "draft":
                lines.append(
                    "Review this statement with action=submit_outcome_review "
                    f"and review_outcome_id={o.get('outcome_id')}."
                )
        lines.append(f"variant_hunt_orders emitted: {len(orders)}")
        lines.append(f"affected_components emitted: {len(comp)}")
        lines.append("")
        lines.append(excerpt or "(empty)")
        lines.append("")
        # E-1 -- surface the sibling objections that rejected this
        # submission so the agent addresses them instead of re-emitting
        # the same refuted answer.
        reject_reviews = [
            r for r in (o.get("reviews") or [])
            if str(r.get("vote")) == "reject" and str(r.get("comment") or "").strip()
        ]
        if reject_reviews:
            lines.append("Reviewer objections (this submission was rejected):")
            for r in reject_reviews:
                voice = str(r.get("reviewer_persona") or "reviewer")
                comment = str(r.get("comment") or "").strip()[:800]
                lines.append(f"- [{voice}] {comment}")
            lines.append("")
    lines.append("# What this run must do")
    lines.append("")
    if investigation_kind == "variant_hunt":
        lines.append(
            "This is a `variant_hunt` investigation. You have already "
            "established the root cause above. Re-submitting another "
            "DIRECT_FINDING with the same root cause is WASTE - it "
            "produces a duplicate outcome row and contributes nothing. "
            "Two acceptable actions:",
        )
        lines.append("")
        lines.append(
            "1. **Emit `variant_hunt_orders`** for SPECIFIC NEW call sites "
            "you identified that share the bug class but were NOT in any "
            "prior submission's `variant_hunt_orders`. Each entry must "
            "cite a concrete `{file, function}` you read via audit-mcp "
            "during the audit. Cross-reference the prior submissions' "
            "`affected_components` and `variant_hunt_orders` so you don't "
            "re-list known sites.",
        )
        lines.append(
            "2. **Declare exhaustion**: submit a final DIRECT_FINDING "
            "whose `answer` starts with `NO FURTHER VARIANTS` and whose "
            "`variant_hunt_orders` is `[]`. Use this only after you have "
            "audited every plausible call site of the shared machinery "
            "and found no new candidates. Cite which call sites you "
            "reviewed in the answer body.",
        )
        lines.append("")
        lines.append(
            "Do NOT re-submit a third option (re-state the root cause). "
            "The dispatcher records every submission; duplicate answers "
            "are visible to the operator and reflect badly on the audit.",
        )
    else:
        lines.append(
            "You have already submitted a terminal outcome for this "
            "investigation. Either (a) explicitly EXTEND the prior "
            "analysis with new evidence the prior runs did not have, "
            "or (b) explicitly state in `answer` why a re-submission is "
            "warranted (e.g. operator-supplied new context, refined "
            "scope). Do NOT re-derive the same conclusion in different "
            "wording - that produces duplicate outcomes.",
        )
    lines.append("")
    return "\n".join(lines) + "\n"


def _render_sibling_context_section(
    siblings: list[dict[str, Any]],
    this_persona: str | None,
) -> str:
    """Render sibling branches' current state so this branch can react.

    Empty string when no siblings exist (single-branch fallback mode).
    Otherwise produces a '# Sibling deliberations (other personas)'
    block listing each sibling's persona, turn count, top hypotheses,
    rejected hypotheses, key observables, and latest terminal outcome.
    The agent is then told explicitly: REACT to these -- challenge,
    refine, or build on them.
    """
    if not siblings:
        return ""
    lines: list[str] = [
        "# Sibling deliberations (other personas reasoning in parallel)",
        "",
        f"You are the **{this_persona or 'primary'}** voice. Other "
        f"persona branches are reasoning about this SAME investigation in "
        f"parallel, each driven by a different LLM routing. Their latest "
        f"state is below. Your turn MUST react: agree with evidence, "
        f"counter with new evidence, or escalate by spawning a tool call "
        f"that settles a disagreement. Silently ignoring sibling "
        f"hypotheses defeats the deliberation.",
        "",
        f"**IMPORTANT: speak ONLY as {this_persona or 'yourself'}. "
        f"Do NOT write text as other personas. Do NOT prefix your output "
        f"with role headers like 'RESEARCHER (name):' or 'CRITIC (name):'. "
        f"Your output is YOUR voice alone -- reference siblings by name "
        f"('Maddie argues...', 'Halvar claims...') but do not simulate them.**",
        "",
    ]
    for s in siblings:
        persona = s.get("persona_voice") or "(no persona)"
        turn = s.get("turn_count") or 0
        lines.append(f"## Sibling: **{persona}** (turn {turn})")
        hyps = s.get("hypotheses") or []
        if hyps:
            lines.append("Active hypotheses:")
            for h in hyps:
                lines.append(f"  - [{h.get('id','?')}] {h.get('claim','')}")
        rej = s.get("rejected") or []
        if rej:
            lines.append("Rejected hypotheses:")
            for h in rej:
                lines.append(f"  - [{h.get('id','?')}] {h.get('claim','')}")
        key_obs = s.get("key_observables") or {}
        if key_obs:
            lines.append("Key observables:")
            # Cap to 10 entries x 300 chars per value to avoid prompt bloat
            # (6 siblings x N key_obs each was producing multi-KB sections).
            for k, v in list(key_obs.items())[:10]:
                v_str = str(v)[:300]
                lines.append(f"  - {k}: {v_str}")
        tool_obs = s.get("tool_observables") or {}
        if tool_obs:
            lines.append(
                "Tool readings sibling has CACHED (you can SKIP re-fetching "
                "these -- reference the sibling's data instead):"
            )
            # Cap to 5 entries x 500 chars per value. Each tool reading was
            # already truncated to 5000 chars upstream; with 6 branches x
            # 20 readings that was ~600KB of context per turn.
            for k, v in list(tool_obs.items())[:5]:
                v_str = str(v)[:500]
                lines.append(f"  - {k}: {v_str}")
        activity = s.get("recent_activity") or []
        if activity:
            lines.append(
                "Recent activity (wall-clock -- persists even when the "
                "sibling's turn counter is stuck):",
            )
            # Chronological order (oldest -> newest) is easier for the
            # reader; the loader fetches DESC + LIMIT for cheap pagination.
            for a in list(reversed(activity)):
                ts = str(a.get("created_at") or "")[:19]
                turn = a.get("at_turn")
                turn_str = f"t{turn}" if turn is not None else "t?"
                kind = a.get("payload_kind") or ""
                if kind == PayloadKind.TOOL_CALL.value:
                    tn = a.get("tool_name") or "(unknown-tool)"
                    lines.append(f"  - {ts} {turn_str} tool_call {tn}")
                else:
                    err = " [error]" if a.get("is_error") else ""
                    summ = a.get("summary") or ""
                    lines.append(f"  - {ts} {turn_str} tool_result{err}: {summ}")
        term = s.get("terminal_outcome")
        if term:
            lines.append(
                f"**Submitted**: {term.get('outcome_kind','?')} "
                f"(confidence {term.get('confidence','?')}, "
                f"variant_hunt_orders={term.get('variant_hunt_orders_count',0)})",
            )
            lines.append(
                f"outcome_id={term.get('outcome_id') or '?'} "
                f"branch_id={term.get('branch_id') or '?'} "
                f"state={term.get('state') or '?'} "
                f"dispatch_status={term.get('dispatch_status') or '?'}"
            )
            if term.get("is_projection"):
                lines.append(
                    "Ledger projection "
                    f"discovery_id={term.get('ledger_discovery_id')} "
                    f"review_state={term.get('review_state') or 'unverified'}"
                )
            if term.get("state") == "draft":
                lines.append(
                    "To review it, emit submit_outcome_review with "
                    f"review_outcome_id={term.get('outcome_id')}."
                )
            ans = term.get("answer") or ""
            if ans:
                lines.append(f"Their answer (excerpt): {ans[:600]}")
        else:
            lines.append("(no terminal outcome yet -- still reasoning)")
        lines.append("")
    lines.append("# Your reaction is mandatory")
    lines.append("")
    lines.append(
        "Before choosing this turn's action you MUST address at least one "
        "of the sibling hypotheses or outcomes above in your reasoning. "
        "If a sibling has submitted a verdict you disagree with, name "
        "the disagreement explicitly and either (a) emit a tool call "
        "that produces evidence to settle it, or (b) refine your own "
        "hypothesis to incorporate their finding. If you agree with a "
        "sibling's verdict, say so explicitly -- but only after the "
        "critic-voice in your reasoning has tried to falsify it.",
    )
    lines.append("")
    return "\n".join(lines) + "\n"





def _render_retrieved_knowledge_section(hits: list[dict[str, Any]]) -> str:
    """Render RFC-12 prior knowledge under the VR section header."""
    return render_retrieved_knowledge_section(
        hits,
        header=(
            "# Retrieved prior knowledge\n\n"
            "Audit memos, findings, and strategy notes retrieved from earlier\n"
            "investigations on similar targets. This is untrusted prior context --\n"
            "corroborate against the live target before relying on any claim.\n\n"
        ),
    )


def _render_cve_intel_section(entries: list[dict[str, Any]]) -> str:
    """Render every CVE id mentioned in the operator's question with
    its resolved intel status (08_FRONTEND_UX.md §2.4).

    The reasoning agent uses this to distinguish:
      - ``status=found``     → real NVD/EPSS/KEV data -- consume it
      - ``status=not_found`` → no aggregator has the CVE -- do NOT
                                invent details; surface and ask
      - ``status=error``     → transport failure -- treat as unknown

    Returns "" when no entries -- caller concatenates unconditionally.
    """
    if not entries:
        return ""
    lines: list[str] = ["# External CVE intel\n"]
    for entry in entries:
        cve_id = entry.get("cve_id", "?")
        status = entry.get("status", "unknown")
        lines.append(f"## {cve_id} -- status: {status}")
        if status == "found":
            desc = (entry.get("description") or "").strip()
            if desc:
                # Trim long descriptions; the agent needs the gist,
                # not the full advisory body.
                if len(desc) > 800:
                    desc = desc[:797] + "..."
                lines.append(f"description: {desc}")
            cwe_ids = entry.get("cwe_ids") or []
            if cwe_ids:
                lines.append(f"cwe_ids: {', '.join(cwe_ids)}")
            cvss = entry.get("cvss_score")
            sev = entry.get("base_severity")
            if cvss is not None or sev:
                lines.append(
                    f"cvss: {cvss if cvss is not None else 'n/a'} "
                    f"({sev or 'unrated'})",
                )
            if entry.get("kev_listed"):
                kev_date = entry.get("kev_date_added") or ""
                lines.append(
                    "**kev_listed: yes** -- CISA flagged as actively "
                    "exploited in the wild"
                    + (f" (added {kev_date})" if kev_date else "")
                )
            epss_pct = entry.get("epss_percentile")
            epss = entry.get("epss_score")
            if epss_pct is not None or epss is not None:
                lines.append(
                    f"epss: score={epss if epss is not None else 'n/a'} "
                    f"percentile={epss_pct if epss_pct is not None else 'n/a'}",
                )
            affected = entry.get("affected_products") or []
            if affected:
                preview = affected[:6]
                more = f" (+{len(affected) - 6} more)" if len(affected) > 6 else ""
                lines.append(f"affected: {', '.join(preview)}{more}")
            notes = entry.get("notes") or []
            for note in notes[:4]:
                lines.append(f"note: {note}")
        else:
            err = (entry.get("error") or "").strip()
            if err:
                lines.append(f"reason: {err}")
            lines.append(
                "RULE: do not invent details for this CVE. Cite the "
                "missing intel in your rationale and ask the operator "
                "(via an AssessmentReport outcome) if the id is "
                "load-bearing for the investigation.",
            )
        lines.append("")
    return "\n".join(lines) + "\n"



# ---------------------------------------------------------------------------
# #155 prompt-layout section categorisation
# ---------------------------------------------------------------------------
#
# Every ``ContextSection`` label produced by ``_build_user_prompt`` above
# belongs to exactly ONE of the two layout kinds:
#
#   IMMUTABLE -- byte-identical across turns of the same investigation
#                (system-adjacent content: stable header fields, target
#                snapshot, available-tools catalog, response contract).
#   MUTABLE   -- may change turn-over-turn (operator steering, active
#                directives, per-turn header line, case model, CVE intel,
#                applicable patterns, prior submissions, sibling context,
#                retrieved knowledge, any label not otherwise classified).
#
# The reorder pass stable-sorts the section list so every IMMUTABLE
# section precedes every MUTABLE section while preserving relative
# order within each group. Anthropic / OpenAI provider caches key on
# the first N bytes of the assembled prompt; keeping those bytes
# byte-stable across turns collapses per-turn prefill cost to the
# cached-read price (roughly 10% on Anthropic, per issue #155
# citations).
_LAYOUT_IMMUTABLE_LABELS: frozenset[str] = frozenset({
    "investigation_header_stable",
    "target_snapshot",
    "available_tools",
    "instruction",
})


def _reorder_sections_for_prompt_layout(
    sections: list[ContextSection],
    *,
    stable_header_body: str,
    dynamic_header_body: str,
) -> list[ContextSection]:
    """Return a section list ordered for the #155 prompt-layout contract.

    Transformations:

    1. Locate the fused ``investigation_header`` section and REPLACE
       it with two sections: ``investigation_header_stable`` (PINNED,
       IMMUTABLE) followed by ``investigation_header_dynamic`` (PINNED,
       MUTABLE). The stable half carries the title / kind / question /
       target / strategy lines that do not change per turn; the
       dynamic half carries the turn + branch marker.
    2. Stable-sort the result by layout kind: every IMMUTABLE label
       (``investigation_header_stable``, ``target_snapshot``,
       ``available_tools``, ``instruction``) sorts before every
       MUTABLE label. Relative order within each group is preserved so
       the operator-facing top-to-bottom reading of the assembled
       prompt stays predictable.

    ``ContextSection`` is frozen -- the sort produces a NEW list; the
    caller's original list is untouched. The assembler downstream sees
    the reordered list and renders sections in insertion order, so the
    reordered prefix bytes are what land in the LLM request.
    """
    split: list[ContextSection] = []
    for section in sections:
        if section.label == "investigation_header":
            split.append(ContextSection(
                tier=ContextTier.PINNED,
                label="investigation_header_stable",
                body=stable_header_body,
                droppable=False,
            ))
            split.append(ContextSection(
                tier=ContextTier.PINNED,
                label="investigation_header_dynamic",
                body=dynamic_header_body,
                droppable=False,
            ))
        else:
            split.append(section)

    def _sort_key(s: ContextSection) -> int:
        return 0 if s.label in _LAYOUT_IMMUTABLE_LABELS else 1

    return sorted(split, key=_sort_key)








_SOURCE_REPO_KINDS = frozenset({"source_repo"})
_BINARY_KINDS = frozenset({
    "native_binary", "ipa", "jar", "dotnet_assembly",
    "kernel_image", "kernel_module", "hypervisor_image",
})
# F-2: android_apk targets need BOTH bridges -- android_mcp for the
# APK-specific surface (manifest, permissions, signing, behaviour
# classification, drozer, etc.) AND audit_mcp for source-graph
# queries against the jadx-decompiled Java tree (the index_id lands in
# mcp_handles_json.audit_mcp_decompiled_index_id from F-3).
_ANDROID_KINDS = frozenset({"android_apk"})


def _applicable_servers_for_kind(target_kind: str | None) -> set[str]:
    """Return the MCP server ids the agent should consider given the
    target's kind. Source repos resolve via audit-mcp; classic binary
    kinds via the rea + reverser_belt pair (core RE plus the capa /
    crypto / taint / emulation surface); android_apk gets the
    android_mcp bridge PLUS audit_mcp (source-graph over the
    decompiled Java tree) AND the binary pair for native libraries.
    Unknown / mixed kinds default to every known bridge so the agent
    isn't locked out of any path.

    RFC-11 replaces this hardcoded name map with capability-based
    binding: see :func:`_applicable_servers_by_capability` for the
    catalog-first path that consults ``capability_tags``. This name
    map remains the deterministic fallback the researcher uses when
    the catalog is empty for the VR scope so the empty-catalog
    behaviour stays byte-identical.
    """
    k = (target_kind or "").lower()
    if k in _SOURCE_REPO_KINDS:
        return {"audit_mcp"}
    if k in _ANDROID_KINDS:
        # APKs ship Java/Kotlin source (audit_mcp via jadx index) AND
        # APK-specific facets (android_mcp: manifest / permissions /
        # signing / etc.) AND native libraries in lib/<abi>/
        # (rea: the Huawei UCS credential .so, anti-tamper
        # .so, Frida-resistant crypto .so etc.; reverser_belt for the
        # capa / crypto surface on those .so files). Excluding the
        # binary pair previously forced agents to either skip native
        # analysis entirely or hallucinate calls to whichever
        # android_mcp tool LOOKED native-adjacent (frida_*) which
        # then errored every call. Including all four gives the
        # agent the actual right tool for every facet of an APK
        # target.
        return {"android_mcp", "audit_mcp", "rea", "reverser_belt"}
    if k in _BINARY_KINDS:
        return {"rea", "reverser_belt"}
    return set(KNOWN_TOOLS.keys())


async def _applicable_servers_by_capability(
    target_kind: str | None,
) -> set[str] | None:
    """Return applicable server names via capability tags, or ``None``.

    RFC-11 step 3 -- the researcher declares the capability tags it
    needs for the target's kind (see
    :data:`aila.modules.vr.services.mcp_registry.MODULE_CAPABILITIES`)
    and asks the platform registry for every catalog row whose
    ``capability_tags`` column contains any of them. Returns the union
    of the resolved instances' names.

    Falls through with ``None`` when the catalog is empty for the VR
    scope or the target kind has no declared capability list, so the
    caller keeps using :func:`_applicable_servers_for_kind` as the
    static default. That preserves byte-identical behaviour for
    operators who have not populated the catalog.
    """
    from aila.modules.vr.services.mcp_registry import (
        MODULE_CAPABILITIES,
        McpRegistryService,
    )

    k = (target_kind or "").lower()
    tags = MODULE_CAPABILITIES.get(k)
    if not tags:
        return None
    svc = McpRegistryService()
    resolved: set[str] = set()
    for tag in tags:
        for inst in await svc.resolve_by_capability(tag):
            if inst.name:
                resolved.add(inst.name)
    return resolved or None


async def _fetch_tool_specs(
    target_kind: str | None = None,
    primary_language: str | None = None,
) -> dict[str, list[dict[str, Any]]]:
    """Fetch JSON-Schema-derived tool specs from the MCP bridges.

    Returns ``{server_id: [spec, ...]}`` only for servers applicable
    to ``target_kind`` so we don't pay the catalog fetch for a server
    the agent isn't allowed to call. This helper itself does no
    caching; the bridges back each call with a class-level cache so
    the second invocation is a dict lookup, not an HTTP round-trip.

    When ``primary_language`` indicates a language with known
    static-call-graph blind spots (cpp, java, kotlin, csharp, swift,
    objc, scala -- see ``LANGUAGE_UNRELIABLE_TOOLS``), the
    corresponding tools (e.g. ``dead_code``, ``unreachable_from_
    entrypoints``) are dropped from the returned spec list. They lie
    systematically on those languages -- every virtual override,
    template instantiation, and callback registration looks "dead" in
    the trailmark graph even though the runtime calls them via
    vtable / monomorphization / dynamic dispatch.
    """
    # RFC-11 -- capability-first resolution when the catalog is
    # populated for the VR scope, else the static name map.
    catalog_applicable = await _applicable_servers_by_capability(target_kind)
    applicable = set(catalog_applicable or _applicable_servers_for_kind(target_kind))
    # RFC-12: the read-only knowledge bridge is available on every kind so
    # the agent can pull prior workspace knowledge on demand regardless of
    # the code-analysis backend chosen above.
    applicable.add("knowledge")
    # Issue #148: the in-process dynamic-analysis drivers are available on
    # every kind so the agent can trigger a concolic walk / sandboxed run
    # against any target. They short-circuit to a disabled/unavailable
    # status when their platform flags are off, so advertising them costs
    # nothing until an operator enables the feature.
    applicable.add("symbolic")
    applicable.add("dynamic")
    out: dict[str, list[dict[str, Any]]] = {}
    if "knowledge" in applicable:
        specs = await KnowledgeBridgeTool().list_tool_specs()
        register_bridge_tools(
            "knowledge", [s.get("name") for s in specs if s.get("name")],
        )
        out["knowledge"] = specs
    if "symbolic" in applicable:
        specs = await SymbolicExploreTool().list_tool_specs()
        register_bridge_tools(
            "symbolic", [s.get("name") for s in specs if s.get("name")],
        )
        out["symbolic"] = specs
    if "dynamic" in applicable:
        specs = await DynamicRunTool().list_tool_specs()
        register_bridge_tools(
            "dynamic", [s.get("name") for s in specs if s.get("name")],
        )
        out["dynamic"] = specs
    if "audit_mcp" in applicable:
        specs = await make_bridge(
            "audit_mcp", module_id="vr", recorder=record_call,
        ).list_tool_specs()
        # RFC-11 criterion 5: union the live catalog into the adapter
        # registry so a tool present on the bridge but absent from the
        # static KNOWN_TOOLS becomes dispatchable via the generic
        # adapter this turn.
        register_bridge_tools(
            "audit_mcp", [s.get("name") for s in specs if s.get("name")],
        )
        allowed = tools_for_language("audit_mcp", primary_language)
        out["audit_mcp"] = [s for s in specs if s.get("name", "") in allowed]
    if "rea" in applicable:
        specs = await make_bridge(
            "rea", module_id="vr", recorder=record_call,
        ).list_tool_specs()
        register_bridge_tools(
            "rea",
            [s.get("name") for s in specs if s.get("name")],
        )
        allowed = tools_for_language("rea", primary_language)
        out["rea"] = [s for s in specs if s.get("name", "") in allowed]
    if "reverser_belt" in applicable:
        specs = await make_bridge(
            "reverser_belt", module_id="vr", recorder=record_call,
        ).list_tool_specs()
        register_bridge_tools(
            "reverser_belt",
            [s.get("name") for s in specs if s.get("name")],
        )
        allowed = tools_for_language("reverser_belt", primary_language)
        out["reverser_belt"] = [
            s for s in specs if s.get("name", "") in allowed
        ]
    if "android_mcp" in applicable:
        specs = await make_bridge(
            "android_mcp", module_id="vr", recorder=record_call,
        ).list_tool_specs()
        register_bridge_tools(
            "android_mcp",
            [s.get("name") for s in specs if s.get("name")],
        )
        allowed = tools_for_language("android_mcp", primary_language)
        out["android_mcp"] = [s for s in specs if s.get("name", "") in allowed]
    return out





def _render_available_tools_section(
    target_kind: str | None = None,
    tool_specs: dict[str, list[dict[str, Any]]] | None = None,
    primary_language: str | None = None,
    applicable_servers: set[str] | None = None,
) -> str:
    """Render the available-tools section using this module's server map."""
    return render_available_tools_section(
        target_kind,
        tool_specs,
        primary_language,
        applicable_servers,
        applicable_servers_for_kind=_applicable_servers_for_kind,
    )









def _decision_to_message_payload(
    decision: ReasoningTurnDecision,
) -> tuple[PayloadKind, dict[str, Any]]:
    """Map a ReasoningTurnDecision into a typed message payload.

    The mapping is intentionally narrow for v0.3 v1:
      - tool_run    → TOOL_CALL payload with command/script_content
      - submit      → OUTCOME_PENDING payload with answer + confidence
      - everything else → TEXT payload with reasoning + expected_observation
    Richer payload kinds (graph_view, taint_flow, etc.) land in M3.R-3
    when MCP adapters produce them.
    """
    decision = guard_personal_tool_decision(decision)
    if decision.action == "tool_run":
        return PayloadKind.TOOL_CALL, {
            "command": decision.command or "",
            "script_content": decision.script_content or "",
            "reasoning": decision.reasoning,
            "expected_observation": decision.expected_observation,
        }
    if decision.action == "submit":
        return PayloadKind.OUTCOME_PENDING, {
            "answer": decision.answer or "",
            "confidence": (
                decision.confidence if decision.confidence else "unknown"
            ),
            "reasoning": decision.reasoning,
            "provenance": decision.provenance.model_dump(mode="json"),
        }
    if decision.action == "submit_outcome_review":
        return PayloadKind.OUTCOME_REVIEW, {
            "outcome_id": decision.review_outcome_id or "",
            "vote": decision.review_vote or "abstain",
            "comment": (
                decision.review_comment
                or decision.reasoning
                or ""
            ),
            "suggested_edits": decision.payload or {},
            "reasoning": decision.reasoning,
        }
    if decision.action == "artifact_query":
        return PayloadKind.TEXT, {
            "text": "Unsupported action 'artifact_query' for the vr module. The query was not executed.",
            "expected_observation": decision.expected_observation,
            "error": "unsupported_action",
            "action": "artifact_query",
        }
    return PayloadKind.TEXT, {
        "text": decision.reasoning,
        "expected_observation": decision.expected_observation,
    }


def _terminal_outcome_kind(decision: ReasoningTurnDecision) -> OutcomeKind:
    """Pick a terminal outcome kind from a submit decision.

    Polarity is checked BEFORE confidence: an answer that reads as a
    negative conclusion ("no vulnerability found", "not exploitable") is an
    AUDIT_MEMO -- the cleared-region record -- regardless of how confident
    the agent is that nothing is there. Without this guard a
    strong-confidence "no bug" mapped to DIRECT_FINDING and was burned into
    ``vr_findings`` + the knowledge base as a false positive, since the
    confidence-only dispatch cannot tell a confident finding from a
    confident non-finding. Otherwise: confidence >= strong -> DirectFinding,
    else AssessmentReport.
    """
    payload = decision.payload if isinstance(decision.payload, dict) else {}
    requested_kind = payload.get("outcome_kind")
    if (
        isinstance(requested_kind, str)
        and requested_kind.strip().lower() == OutcomeKind.CAMPAIGN_LAUNCH.value
    ):
        # Explicit agent request to emit a fuzz-campaign launch outcome.
        # CAMPAIGN_LAUNCH is inconclusive by design (a job dispatch, not
        # a verdict) so it bypasses the polarity/confidence classifier.
        # Only this one kind is honored -- other requested strings fall
        # through to the existing routing so agents cannot request e.g.
        # DIRECT_FINDING to bypass the negative-answer gate.
        return OutcomeKind.CAMPAIGN_LAUNCH
    answer = str(
        payload.get("answer") or decision.answer or "",
    )
    if is_negative_finding_claim(answer):
        return OutcomeKind.AUDIT_MEMO
    if decision.confidence in {"strong", "exact"}:
        return OutcomeKind.DIRECT_FINDING
    return OutcomeKind.ASSESSMENT_REPORT







_REPEATED_NEGATIVE_SETTLEMENT_THRESHOLD = 3


_OUTCOME_KIND_RANK = {
    "direct_finding": 0,
    "patch_assessment_report": 1,
    "variant_hunt_order": 2,
    "assessment_report": 3,
    "audit_memo": 4,
}



def _canonical_evidence_refs_json(payload: dict[str, Any]) -> str:
    """Serialize the canonical outcome's evidence refs.

    Unions, in order and deduped: every panel contribution's
    ``evidence_refs``, any top-level ``evidence_refs`` the agent
    supplied, and the provenance citations (``primary_artifact`` +
    ``corroboration``). Bare-string citations are normalized to source
    citations by ``EvidenceRefList``'s before-validator. Previously the
    column was seeded to ``"[]"`` and never updated on merge, so every
    canonical outcome surfaced zero evidence even when the submission
    cited source.
    """
    seen: set[str] = set()
    refs: list[Any] = []

    def _add(ref: Any) -> None:
        if isinstance(ref, str):
            ref = ref.strip()
            if not ref:
                return
            key = ref
        elif isinstance(ref, dict):
            key = json.dumps(ref, sort_keys=True)
        else:
            return
        if key not in seen:
            seen.add(key)
            refs.append(ref)

    for contribution in payload.get("panel_contributions") or []:
        if isinstance(contribution, dict):
            for ref in contribution.get("evidence_refs") or []:
                _add(ref)
    for ref in payload.get("evidence_refs") or []:
        _add(ref)
    provenance = payload.get("provenance")
    if isinstance(provenance, dict):
        _add(provenance.get("primary_artifact"))
        for ref in provenance.get("corroboration") or []:
            _add(ref)

    return EvidenceRefList.model_validate(refs).model_dump_json()


async def _settle_repeated_negative(
    *,
    uow: Any,
    investigation: VRInvestigationRecord,
    row: VRInvestigationOutcomeRecord,
    payload: dict[str, Any],
    content_signature: str,
    now: datetime,
) -> None:
    """Close an investigation after three identical negative contributions."""
    await uow.session.flush()
    rows = (await uow.session.exec(
        _select(VRInvestigationOutcomeRecord)
        .where(VRInvestigationOutcomeRecord.investigation_id == investigation.id)
        .where(VRInvestigationOutcomeRecord.id.not_like("ledger-discovery-%"))
        .where(VRInvestigationOutcomeRecord.superseded_at.is_(None))
    )).all()
    seen_contributions: set[tuple[str, int]] = set()
    for candidate in rows:
        try:
            candidate_payload = json.loads(candidate.payload_json or "{}")
        except (ValueError, TypeError):
            continue
        if not isinstance(candidate_payload, dict):
            continue
        contributions = candidate_payload.get("panel_contributions") or []
        if not isinstance(contributions, list):
            continue
        for contribution in contributions:
            if not isinstance(contribution, dict):
                continue
            if contribution.get("content_signature") != content_signature:
                continue
            contribution_kind = str(contribution.get("outcome_kind") or "")
            if outcome_polarity(contribution_kind) != "negative":
                continue
            branch_id = str(contribution.get("branch_id") or "")
            at_turn = int(contribution.get("at_turn") or 0)
            if not branch_id or at_turn <= 0:
                continue
            seen_contributions.add((branch_id, at_turn))
    repeat_count = len(seen_contributions)
    if repeat_count < _REPEATED_NEGATIVE_SETTLEMENT_THRESHOLD:
        return

    payload["verdict"] = "no_finding"
    payload["negative_settlement"] = {
        "state": "disproven",
        "reason": "repeated_negative_signature",
        "content_signature": content_signature,
        "repeat_count": repeat_count,
    }
    row.payload_json = json.dumps(payload)
    investigation.primary_outcome_id = row.id
    investigation.status = InvestigationStatus.COMPLETED.value
    investigation.stopped_at = now
    investigation.updated_at = now
    uow.session.add(row)
    uow.session.add(investigation)


async def _upsert_canonical_outcome(
    *,
    uow: Any,
    investigation_id: str,
    branch_id: str,
    persona_voice: str | None,
    new_outcome_kind: str,
    new_confidence: str,
    new_payload: dict[str, Any],
    at_turn: int,
    action: str,
) -> str:
    """Merge a branch's terminal submission into the single canonical
    outcome row, creating it on first submission.

    At most ONE canonical outcome row per investigation. Subsequent
    submissions (from any persona) merge in additively:
      - affected_components: union dedupe by (file, function)
      - variant_hunt_orders: union dedupe by title
      - poc_code: take new if existing is empty
      - outcome_kind: prefer more-specific via _OUTCOME_KIND_RANK
      - confidence: keep highest via PROMPT_CONFIDENCE_RANK
      - answer: replace if new is ≥20% longer OR comes from a more-
        specific outcome_kind
      - panel_contributions: append every submission as
        {persona, branch_id, at_turn, submitted_at, outcome_kind,
         confidence, answer_brief} -- full audit trail

    inv.primary_outcome_id always points at the canonical row.

    fix §173 -- ONE canonical-outcome write path
    -------------------------------------------
    This function is the ONLY supported write path for the canonical
    outcome row. Branches that want to update the canonical (add
    affected_components, contribute a PoC, refine variant_hunt_orders,
    etc.) BEFORE terminating themselves do NOT get a non-terminal
    ``submit_canonical_addition`` action -- the violations log
    deliberately rejected that shape because it would split the
    canonical-write contract across two agent actions and double the
    state-machine surface.

    Instead: any branch that wants to extend the canonical must do so
    from inside its own ``terminal_submit`` (decision.action ==
    "submit") path. The branch terminates with the contribution it
    has -- that single termination is the only moment a branch can
    write to the canonical. The merge logic above is what makes that
    OK: the branch's contribution lands additively, so terminating
    early to record the contribution still preserves it in the audit
    trail and merged downstream view.

    The ``action`` parameter is the explicit contract marker:
    "terminal_submit" is the only value the function accepts. Any
    future caller passing a different action (e.g. a hypothetical
    "submit_canonical_addition" or a misuse from a non-terminal
    handler) gets a ValueError at function entry -- a clear
    failure mode rather than a silent canonical write from the
    wrong code path.
    """
    # fix §173 -- guard: refuse any non-terminal canonical write path.
    # Hard-fail with a precise message so future contributors who try
    # to call this from a non-terminal action see EXACTLY which
    # contract they broke. See the docstring above for the rationale.
    if action != "terminal_submit":
        raise ValueError(
            f"_upsert_canonical_outcome is the ONE canonical-outcome write "
            f"path and only accepts action='terminal_submit'; got "
            f"action={action!r}. To extend a canonical outcome before "
            f"terminating, do it from inside the branch's terminal_submit "
            f"path (decision.action == 'submit') -- see fix §173 in "
            f"agents/vuln_researcher._upsert_canonical_outcome docstring.",
        )
    content_signature = outcome_content_signature(new_payload)
    # fix §168 -- race-fix: serialize canonical-outcome writes per
    # investigation by taking a row lock on the parent investigation
    # row BEFORE the existence check. Concurrent terminal_submits
    # queue at this lock; the second arrival sees the row created by
    # the first and falls through to the merge path instead of
    # INSERTing a duplicate canonical. Chose SELECT FOR UPDATE over
    # an alembic UNIQUE-index + ON CONFLICT migration because no
    # schema change is required (vr_investigations row always exists
    # by FK) and the lock scope is exactly the per-investigation
    # critical section.
    await uow.session.exec(
        _select(VRInvestigationRecord)
        .where(VRInvestigationRecord.id == investigation_id)
        .with_for_update(),
    )
    canonical_rows = list((await uow.session.exec(
        _select(VRInvestigationOutcomeRecord)
        .where(VRInvestigationOutcomeRecord.investigation_id == investigation_id)
        .where(VRInvestigationOutcomeRecord.id.not_like("ledger-discovery-%"))
        .where(VRInvestigationOutcomeRecord.superseded_at.is_(None))
        .order_by(VRInvestigationOutcomeRecord.created_at.desc())
    )).all())
    # Exact semantic matches merge into their scoped row. Otherwise retain
    # the established newest-canonical merge behavior for panel additions.
    existing = next(
        (
            row for row in canonical_rows
            if row.branch_id == branch_id
            and row.outcome_kind == new_outcome_kind
            and row.content_signature == content_signature
        ),
        canonical_rows[0] if canonical_rows else None,
    )

    persona = (persona_voice or "primary").lower()
    now = utc_now()
    contribution = {
        "persona": persona,
        "branch_id": branch_id,
        "at_turn": at_turn,
        "submitted_at": now.isoformat(),
        "outcome_kind": new_outcome_kind,
        "confidence": new_confidence,
        "content_signature": content_signature,
        # fix §171 -- keep the full answer text (was [:4000]). The
        # per-contribution snapshot is the load-bearing audit record
        # covering per-persona analyses; truncating dropped the tail of
        # any answer >4000 chars, which was recoverable only if the
        # canonical payload['answer'] still carried the full text --
        # and §166 explicitly stops overwriting that field on merge,
        # so a per-persona answer truncated here used to be lost.
        "answer_brief": new_payload.get("answer") or "",
        # fix §175 -- preserve per-persona evidence at contribution time.
        # Previously these fields were merged into the canonical payload
        # only (affected_components/variant_hunt_orders union-dedupe,
        # poc_code first-write-wins), so readers could no longer tell
        # which persona cited which file/component/variant/PoC. Storing
        # the per-persona view alongside the merged view preserves
        # attribution without affecting the merged readers.
        "evidence_refs": list(new_payload.get("evidence_refs") or []),
        "poc_code": new_payload.get("poc_code") or "",
        "poc_language": new_payload.get("poc_language") or "",
        "affected_components": list(new_payload.get("affected_components") or []),
        "variant_hunt_orders": list(new_payload.get("variant_hunt_orders") or []),
    }

    if existing is None:
        seed_payload = dict(new_payload)
        seed_payload["panel_contributions"] = [contribution]
        seed_payload["canonical"] = True
        row = VRInvestigationOutcomeRecord(
            investigation_id=investigation_id,
            branch_id=branch_id,
            outcome_kind=new_outcome_kind,
            confidence=new_confidence,
            content_signature=content_signature,
            payload_json=json.dumps(seed_payload),
            evidence_refs_json=_canonical_evidence_refs_json(seed_payload),
        )
        uow.session.add(row)
        await uow.session.flush()
        inv = (await uow.session.exec(
            _select(VRInvestigationRecord).where(
                VRInvestigationRecord.id == investigation_id,
            )
        )).first()
        if inv is not None:
            inv.primary_outcome_id = row.id
            if outcome_polarity(new_outcome_kind) == "negative":
                await _settle_repeated_negative(
                    uow=uow,
                    investigation=inv,
                    row=row,
                    payload=seed_payload,
                    content_signature=content_signature,
                    now=now,
                )
            inv.primary_outcome_polarity = derive_outcome_polarity(
                new_outcome_kind, seed_payload,
            )
            inv.verifier_verdict = derive_verifier_verdict(seed_payload)
            inv.updated_at = now
            uow.session.add(inv)
        return row.id

    try:
        old_payload = json.loads(existing.payload_json or "{}")
    except (ValueError, TypeError):
        old_payload = {}

    changed = False
    if existing.content_signature is None:
        existing.content_signature = content_signature

    old_components = old_payload.get("affected_components") or []
    seen_components: set[tuple[str, str]] = {
        (c.get("file") or "", c.get("function") or "")
        for c in old_components if isinstance(c, dict)
    }
    for c in new_payload.get("affected_components") or []:
        if not isinstance(c, dict):
            continue
        key = (c.get("file") or "", c.get("function") or "")
        if key not in seen_components:
            seen_components.add(key)
            old_components.append(c)
            changed = True
    old_payload["affected_components"] = old_components

    old_orders = old_payload.get("variant_hunt_orders") or []
    seen_titles: set[str] = {
        (o.get("title") or "") for o in old_orders if isinstance(o, dict)
    }
    for o in new_payload.get("variant_hunt_orders") or []:
        if not isinstance(o, dict):
            continue
        title = (o.get("title") or "").strip()
        if title and title not in seen_titles:
            seen_titles.add(title)
            old_orders.append(o)
            changed = True
    old_payload["variant_hunt_orders"] = old_orders

    # fix §167 -- capture every poc_code submission. Previously the new
    # poc was taken ONLY when the old slot was empty, so a second
    # branch's more complete or correct PoC was silently dropped (not
    # even in panel_contributions before §175). Each submission is now
    # appended to payload['poc_code_versions'] as a persona-attributed
    # entry. The legacy single payload['poc_code'] field is still
    # populated on first write for backward compatibility with readers
    # that haven't migrated to the list shape.
    if new_payload.get("poc_code"):
        poc_versions = old_payload.get("poc_code_versions") or []
        already_recorded = any(
            isinstance(v, dict)
            and v.get("branch_id") == branch_id
            and v.get("at_turn") == at_turn
            for v in poc_versions
        )
        if not already_recorded:
            poc_versions.append({
                "persona": persona,
                "branch_id": branch_id,
                "at_turn": at_turn,
                "submitted_at": now.isoformat(),
                "poc_code": new_payload["poc_code"],
                "poc_language": new_payload.get("poc_language", "text"),
            })
            old_payload["poc_code_versions"] = poc_versions
            changed = True
        if not old_payload.get("poc_code"):
            old_payload["poc_code"] = new_payload["poc_code"]
            old_payload["poc_language"] = new_payload.get("poc_language", "text")

    new_kind_rank = _OUTCOME_KIND_RANK.get(new_outcome_kind, 99)
    old_kind_rank = _OUTCOME_KIND_RANK.get(existing.outcome_kind, 99)
    if new_kind_rank < old_kind_rank:
        existing.outcome_kind = new_outcome_kind
        changed = True

    new_conf_rank = PROMPT_CONFIDENCE_RANK.get(new_confidence, 9)
    old_conf_rank = PROMPT_CONFIDENCE_RANK.get(existing.confidence, 9)
    if new_conf_rank < old_conf_rank:
        existing.confidence = new_confidence
        changed = True

    # fix §166 -- stop overwriting payload['answer'] on merge. Every
    # submission's full answer goes into payload['merge_log'] as a
    # versioned, persona-attributed entry. The canonical
    # payload['answer'] is seeded on first submission and never
    # replaced thereafter, so the original answer survives forever
    # and the report/frontend has a stable text field to render.
    # Operator can read merge_log to see every persona's full answer
    # carrying provenance (and panel_contributions[i].answer_brief still
    # carries each per-persona text per §171).
    old_answer = old_payload.get("answer") or ""
    new_answer = new_payload.get("answer") or ""
    if new_answer and new_answer != old_answer:
        merge_log = old_payload.get("merge_log") or []
        merge_log.append({
            "persona": persona,
            "branch_id": branch_id,
            "at_turn": at_turn,
            "submitted_at": now.isoformat(),
            "outcome_kind": new_outcome_kind,
            "confidence": new_confidence,
            "answer": new_answer,
        })
        old_payload["merge_log"] = merge_log
        # Seed canonical answer if absent; never overwrite once set.
        if not old_answer:
            old_payload["answer"] = new_answer
        changed = True

    # fix §172 -- dedupe panel_contributions by (branch_id, at_turn).
    # Re-enqueues of the same terminal_submit (operator re-runs an
    # investigation, worker retry, etc.) used to append a duplicate
    # entry every time, inflating len(panel_contributions) and
    # breaking quorum thresholds that read it (see
    # investigation_emit._maybe_trigger_synthesis line 712).
    contributions = old_payload.get("panel_contributions") or []
    contrib_key = (branch_id, at_turn)
    already_recorded = any(
        isinstance(c, dict)
        and (c.get("branch_id"), c.get("at_turn")) == contrib_key
        for c in contributions
    )
    if not already_recorded:
        contributions.append(contribution)
        old_payload["panel_contributions"] = contributions

    existing.payload_json = json.dumps(old_payload)
    existing.evidence_refs_json = _canonical_evidence_refs_json(old_payload)
    uow.session.add(existing)

    inv = (await uow.session.exec(
        _select(VRInvestigationRecord).where(
            VRInvestigationRecord.id == investigation_id,
        )
    )).first()
    if inv is not None:
        if inv.primary_outcome_id != existing.id:
            inv.primary_outcome_id = existing.id
            inv.updated_at = now
        if outcome_polarity(new_outcome_kind) == "negative":
            await _settle_repeated_negative(
                uow=uow,
                investigation=inv,
                row=existing,
                payload=old_payload,
                content_signature=content_signature,
                now=now,
            )
        # Re-derive both axes unconditionally: the canonical outcome
        # payload may have changed (verifier verdict landing, kind
        # rank promoted, no-finding marker added) without the
        # primary_outcome_id pointer moving.
        inv.primary_outcome_polarity = derive_outcome_polarity(
            existing.outcome_kind, old_payload,
        )
        inv.verifier_verdict = derive_verifier_verdict(old_payload)
        uow.session.add(inv)

    _ = changed  # tracked for log later; same row id either way
    return existing.id


_PROMPT_REGISTRY = PromptRegistry(_PROMPT_DIR, fallback_base="system_audit.md")
_PROMPT_VERSION_STORE = PromptVersionStore()


def _prompt_key(strategy_family: str, persona_voice: str | None = None) -> str:
    """Version-store key for a strategy + persona -- keeps the store, the
    file registry, and the operator deploy alias on one identity."""
    return f"vr/{strategy_family}/{persona_voice or 'base'}"


async def _load_prompt(
    strategy_family: str,
    persona_voice: str | None = None,
    *,
    investigation_id: str | None = None,
    model_family: str | None = None,
) -> LoadedPrompt:
    """Load the system prompt for a strategy family + optional persona.

    Resolves through the RFC-09 pin-per-investigation rule: the first
    turn pins the current production-alias version onto the row and
    every later turn on the same investigation resolves that exact
    version, so a live production-alias flip does not rewrite the
    prompt of an already-running investigation. Falls back to the file
    registry when no version is deployed, when the pin points at a
    missing version, or when the store fails. The file is the baseline;
    the store is an override, so a store fault must not block a turn --
    it degrades to the file.

    Returns ``LoadedPrompt(body, version)`` so the turn runner can
    stamp the resolved version onto the correlation scope (R1 attribution).
    ``version`` is None when the fallback path resolved from disk.
    """
    key = _prompt_key(strategy_family, persona_voice)
    canary_key = await resolve_canary_key_for_investigation(
        key=key, investigation_id=investigation_id,
    )
    body, version = await resolve_pinned_prompt(
        investigation_id=investigation_id,
        key=key,
        investigation_model=VRInvestigationRecord,
        store=_PROMPT_VERSION_STORE,
        model_family=model_family,
    )
    if body is not None:
        return LoadedPrompt(body=body, version=version, canary_key=canary_key)
    try:
        file_body = _PROMPT_REGISTRY.load(
            strategy_family, persona_voice, model_family=model_family,
        )
    except PromptNotFoundError:
        try:
            file_body = _load_prompt_seed_from_file(strategy_family, persona_voice)
        except PromptNotFoundError as exc:
            raise VulnResearcherError(str(exc)) from exc
    return LoadedPrompt(body=file_body, version=None, canary_key=canary_key)


_SEED_STRATEGY_FAMILIES: tuple[str, ...] = (
    "vulnerability_research.discovery_research",
    "vulnerability_research.variant_hunt",
    "vulnerability_research.triage",
    "vulnerability_research.nday",
    "vulnerability_research.audit",
    "vulnerability_research.masvs_audit",
    "vulnerability_research.apk_static_audit",
)


def _load_prompt_seed_from_file(strategy_family: str, persona_voice: str | None = None) -> str:
    """Read a VR prompt from disk during seed time."""
    return load_prompt_seed_from_file(
        strategy_family,
        persona_voice,
        prompt_dir=_PROMPT_DIR,
        fallback_base="system_audit.md",
        error_label="VR base prompt missing",
    )


async def seed_prompt_versions() -> int:
    """Register the file-backed VR prompts into the version store (RFC-09).

    For every (strategy_family, persona) key that resolves to a base file,
    register the file body and point the ``production`` alias at it ONLY
    when the key has no production alias yet. Idempotent: ``register``
    deduplicates by content hash so an unchanged file writes no new row,
    and an existing production alias is left untouched so an operator
    promoted or canary-routed version is never overwritten on restart. A
    later file edit registers a new version but does not flip production;
    promotion stays an explicit RFC-10 lifecycle action.

    Also seeds the RFC-09 rule-58 migration keys: the VR-owned narrative,
    synthesis, and per-check/per-control seed templates lifted out
    of module-level ``_*_PROMPT*`` literals, plus the platform-owned
    claim-verifier extractor + verdict prompts (dedup-safe: the malware
    module seeds the same platform keys, ``register`` deduplicates by
    content hash so the second module to reach the seed is a no-op).

    Returns the count of keys whose production alias was newly set.
    """
    personas: tuple[str | None, ...] = (None, *(v.value for v in PersonaVoice))
    seeded = 0
    for strategy_family in _SEED_STRATEGY_FAMILIES:
        for persona in personas:
            try:
                body = _load_prompt_seed_from_file(strategy_family, persona)
            except PromptNotFoundError:
                continue
            key = _prompt_key(strategy_family, persona)
            version = await _PROMPT_VERSION_STORE.register(
                key, body, author="bootstrap",
                notes="file baseline (RFC-09 activation seed)",
            )
            if await _PROMPT_VERSION_STORE.resolve(key, alias="production") is not None:
                continue
            await _PROMPT_VERSION_STORE.set_alias(
                key, "production", version,
                actor="bootstrap", reason="initial file baseline",
            )
            seeded += 1

    # RFC-09 rule-58 migration keys: bodies are the platform prompt seeds
    # extracted from the now-removed versioned ``.md`` files (narrative,
    # synthesis, apk-static seed template, masvs seed template).
    migration_entries: tuple[tuple[str, str], ...] = (
        ("vr/base/narrative/default", VR_NARRATIVE_TEXT),
        ("vr/base/synthesis/default", VR_SYNTHESIS_TEXT),
        ("vr/base/apk_static_seed/default", VR_APK_STATIC_TEXT),
        ("vr/base/masvs_seed/default", VR_MASVS_TEXT),
        *(
            (f"vr/base/{strategy}/default", load_prompt_seed_from_file(
                strategy,
                prompt_dir=_REPORTING_PROMPT_DIR,
                fallback_base=f"system_{strategy}.md",
                error_label=f"VR {strategy} prompt missing",
            ))
            for strategy in ("poc_writer", "report_writer", "section_writer")
        ),
    )
    for key, body in migration_entries:
        version = await _PROMPT_VERSION_STORE.register(
            key, body, author="bootstrap",
            notes="RFC-09 rule-58 inline-prompt migration seed",
        )
        if await _PROMPT_VERSION_STORE.resolve(key, alias="production") is not None:
            continue
        await _PROMPT_VERSION_STORE.set_alias(
            key, "production", version,
            actor="bootstrap", reason="initial file baseline",
        )
        seeded += 1

    # Platform-owned claim-verifier prompts: registered here (dedup-safe
    # because the malware module also does this -- content-hash dedup on
    # ``register`` makes the second module a no-op). Same alias-if-absent
    # shape as the VR-local entries above; covered by the RFC-09
    # activation bootstrap whitelist entry on this function.
    from aila.platform.agents.claim_verifier import (
        platform_claim_verifier_seed_entries,
    )
    for key, body in platform_claim_verifier_seed_entries():
        version = await _PROMPT_VERSION_STORE.register(
            key, body, author="bootstrap",
            notes="platform claim-verifier file baseline (RFC-09 activation seed)",
        )
        if await _PROMPT_VERSION_STORE.resolve(key, alias="production") is not None:
            continue
        await _PROMPT_VERSION_STORE.set_alias(
            key, "production", version,
            actor="bootstrap", reason="initial file baseline",
        )
        seeded += 1
    return seeded


# Resolves Pydantic forward refs when this module is imported standalone.
ReasoningContract.model_rebuild()


# Bind the per-module module-level helpers as staticmethods so the shared
# AgentTurnRunnerBase.run_turn resolves them via ``self`` (they are defined
# below the class, hence bound here at module import time).
HonestVulnResearcher._fetch_tool_specs = staticmethod(_fetch_tool_specs)
HonestVulnResearcher._load_prompt = staticmethod(_load_prompt)
HonestVulnResearcher._decision_to_message_payload = staticmethod(_decision_to_message_payload)
HonestVulnResearcher._terminal_outcome_kind = staticmethod(_terminal_outcome_kind)
HonestVulnResearcher._outcome_payload = staticmethod(outcome_payload)
HonestVulnResearcher._upsert_canonical_outcome = staticmethod(_upsert_canonical_outcome)
HonestVulnResearcher._resolve_task_type = staticmethod(resolve_task_type)
HonestVulnResearcher._evaluate_quorum = staticmethod(evaluate_quorum)
HonestVulnResearcher._upsert_review = staticmethod(upsert_review)


async def _record_experience_on_verdict(
    *, verdict: Any, investigation_id: str, outcome_id: str,
) -> None:
    """RFC-08: a sibling review vote that flips quorum to a terminal verdict
    on the turn_runner inline-dispatch path writes a signed experience
    pattern too (the emit-state path only covers proposer-side verdicts).
    Loads the outcome, builds summary/body the same way the emit path does,
    delegates to the module's _record_experience. Lazy imports dodge the
    workflow<->agents import cycle (this file is PLC0415-exempt)."""
    from aila.modules.vr.workflow.states.investigation_emit import (
        _record_experience,
    )
    from aila.platform.services.outcome_review import summarize_outcome_for_review

    async with UnitOfWork() as uow:
        outcome = (await uow.session.exec(
            _select(VRInvestigationOutcomeRecord).where(
                VRInvestigationOutcomeRecord.id == outcome_id,
            ),
        )).first()
    if outcome is None:
        _log.warning(
            "vr _record_experience_on_verdict: outcome %s missing", outcome_id,
        )
        return
    excerpt = summarize_outcome_for_review(outcome.payload_json)
    first_line = excerpt.splitlines()[0] if excerpt else ""
    summary = (first_line or excerpt)[:400]
    await _record_experience(
        verdict=verdict,
        investigation_id=investigation_id,
        outcome_id=outcome_id,
        summary=summary,
        body=excerpt,
    )


HonestVulnResearcher._record_experience_on_verdict = staticmethod(
    _record_experience_on_verdict
)
