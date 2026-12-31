"""FastAPI router for the vulnerability research module.

Mounted at ``/vr`` by ``VRModule.route_specs()``. Every endpoint uses
``DataEnvelope[T]`` response models, the platform's authenticated rate
limiter, and require_auth so unauthenticated callers get HTTP 401 before
they can reach project / finding state.

Server-side pagination uses ``offset`` and ``limit`` query parameters per
D-26; total counts go in ``meta`` via ``PaginatedMeta``.
"""
from __future__ import annotations

import asyncio
import json as _json
import logging
from collections.abc import AsyncGenerator
from typing import Any, Literal, cast
from uuid import uuid4

import httpx
from fastapi import APIRouter, Body, Depends, File, Form, HTTPException, Query, Request, Response, UploadFile, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import Table
from sqlalchemy import exists as sa_exists
from sqlalchemy import func as sa_func
from sqlalchemy import or_ as sa_or
from sqlalchemy import text as sa_text
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import select

from aila.api.constants import ROLE_OPERATOR
from aila.api.deps import get_task_queue
from aila.api.limiter import limiter
from aila.api.schemas.envelope import DataEnvelope, PaginatedMeta
from aila.api.schemas.tasks import TaskActionResponse
from aila.modules.vr.services.outcome_polarity import derive_outcome_polarity
from aila.modules.vr.services.target_summary import build_target_summary
from aila.platform.config_base import ModuleConfigReader, _shared_registry
from aila.platform.contracts import utc_now
from aila.platform.contracts.auth import AuthContext, require_auth, require_role
from aila.platform.llm.cost_record import LLMCostRecord
from aila.platform.llm.idempotency_cache import purge_for_investigation
from aila.platform.services.factory import ServiceFactory
from aila.platform.services.http import build_async_http_client
from aila.platform.services.investigation_cost import (
    compute_live_investigation_cost,
)
from aila.platform.services.investigation_summaries import (
    build_branch_summary,
    build_investigation_summary,
    build_message_summary,
    build_outcome_summary,
)
from aila.platform.services.runtime import run_blocking_io
from aila.platform.services.ssrf import SSRFBlockedError, endpoint_of
from aila.platform.uow import UnitOfWork
from aila.storage.db_models import WorkflowStateCursor

from ._task_queue import default_task_queue
from .agents.outcome_dispatcher import OutcomeDispatcher
from .contracts import (
    AnalysisState,
    ApkStaticAuditAggregate,
    ApkStaticAuditDispatchResponse,
    BranchStatus,
    CampaignStatus,
    CrashSeverity,
    CrashTriageEvent,
    CrashTriageVerdict,
    CVEFeedSource,
    CVERecordSummary,
    DisclosureStatus,
    DisclosureSubmissionStatus,
    DisclosureTrackInfo,
    EvidenceGraphSnapshot,
    FuzzProposalDecideAccept,
    FuzzProposalDecideReject,
    FuzzProposalStatus,
    FuzzTelemetryCreate,
    FuzzTelemetryPoint,
    HypothesisProjection,
    HypothesisState,
    InvestigationKind,
    InvestigationPauseReason,
    InvestigationStatus,
    MasvsAuditAggregate,
    MasvsAuditDispatchResponse,
    OutcomeDispatchStatus,
    OutcomeKind,
    PatternKind,
    PatternScope,
    PatternStatus,
    PayloadKind,
    PersonaVoice,
    RenderedSubmission,
    SenderKind,
    StrategyBranchSpawn,
    TargetKind,
    VRBranchSummary,
    VRCVERecordCreate,
    VRDisclosureSubmissionCreate,
    VRDisclosureSubmissionPatch,
    VRDisclosureSubmissionSummary,
    VREventEnvelope,
    VREventType,
    VRFinding,
    VRFuzzCampaignCreate,
    VRFuzzCampaignPatch,
    VRFuzzCampaignProposalSummary,
    VRFuzzCampaignSummary,
    VRFuzzCrashCreate,
    VRFuzzCrashSummary,
    VRInvestigationCreate,
    VRInvestigationSummary,
    VRInvestigationTargetAttach,
    VRInvestigationTargetSummary,
    VRMessageCreate,
    VRMessageSummary,
    VROutcomeReviewCreate,
    VROutcomeReviewSummary,
    VROutcomeSummary,
    VRPatternCreate,
    VRPatternPatch,
    VRPatternSummary,
    VRProjectCreate,
    VRProjectStatus,
    VRProjectSummary,
    VRTargetCreate,
    VRTargetPatch,
    VRTargetSummary,
    VRWorkspaceCreate,
    VRWorkspacePatch,
    VRWorkspaceSummary,
    WorkspaceStatus,
    WorkspaceTheme,
)
from .contracts.target import (
    normalize_source_descriptor,
    public_target_descriptor,
    source_descriptor_generation,
)
from .db_models import (
    VRInvestigationBranchRecord,
    VRInvestigationMessageRecord,
    VRInvestigationOutcomeRecord,
    VRInvestigationOutcomeReviewRecord,
    VRInvestigationRecord,
)
from .sast.contracts import SastAuditAggregate, SastAuditDispatchResponse
from .services.outcome_review import compute_quorum
from .sse_cursor import format_event_id, resolve_stream_cursor
from .workflow.task import (
    run_vr_claim_verifier,
    run_vr_investigate,
    run_vr_narrative,
)

# SSE polling cadence for the messages stream -- 1s feels live without
# hammering the DB. Heartbeat every 15s keeps proxies from idling out.
_SSE_POLL_INTERVAL_S = 1.0
_SSE_HEARTBEAT_S = 15.0
_SSE_BATCH_LIMIT = 100


async def _root_icuhub_grant(
    auth: AuthContext,
    *,
    grant_id: str | None = None,
    required: bool = False,
) -> str | None:
    from aila.platform.services.icuhub import IcuHubGrantNotFoundError, IcuHubPrincipalError
    from aila.platform.tasks.queue import resolve_root_icuhub_grant

    try:
        return await resolve_root_icuhub_grant(
            auth_type=auth.auth_type,
            user_id=auth.user_id,
            team_id=auth.team_id,
            grant_id=grant_id,
            required=required,
        )
    except IcuHubGrantNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except IcuHubPrincipalError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc


async def _validate_icuhub_source(
    auth: AuthContext,
    descriptor: dict[str, Any],
    grant_id: str | None,
) -> dict[str, Any]:
    from aila.platform.services.icuhub import (
        IcuHubPrincipalError,
        IcuHubRequestError,
        IcuHubUnavailableError,
        resolve_icuhub_principal,
    )
    from aila.platform.services.source_materialization import (
        SourceSelectionError,
        validate_selected_icuhub_source,
    )

    if grant_id is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="an active personal ICUHUB grant is required")
    try:
        principal = await resolve_icuhub_principal(
            auth.user_id,
            team_id=auth.team_id,
            grant_id=grant_id,
        )
        return await validate_selected_icuhub_source(descriptor, principal)
    except SourceSelectionError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
    except IcuHubPrincipalError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except IcuHubUnavailableError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    except IcuHubRequestError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc


def _infer_target_kind(spec: Any) -> TargetKind:
    """Infer a TargetKind from an ingestion spec's input_source + target_format.

    Source-tree ingestion paths map to SOURCE_REPO. Binary uploads/downloads
    map to a kind derived from target_format when set, otherwise NATIVE_BINARY.
    Archive-class formats (APK/IPA/JAR/.NET) get their own TargetKind so
    enrichment routes them through the appropriate toolchain.
    """
    if spec.input_source.value in {"git_repo", "icuhub", "source_archive"}:
        return TargetKind.SOURCE_REPO
    fmt = spec.target_format.value if spec.target_format else None
    if fmt == "apk":
        return TargetKind.ANDROID_APK
    if fmt == "ipa":
        return TargetKind.IPA
    if fmt == "jar":
        return TargetKind.JAR
    if fmt == "dotnet":
        return TargetKind.DOTNET_ASSEMBLY
    return TargetKind.NATIVE_BINARY


def _descriptor_from_spec(spec: Any, *, server_transition: bool = False) -> str:
    """Serialize a TargetIngestionSpec into a vr_targets.descriptor_json string.

    The descriptor captures kind-specific identification so the workflow
    setup state can recover everything needed to materialize the binary on
    the workstation. It is also the canonical record of what was ingested.
    """
    import json as _json

    from aila.platform.services.git_source import normalize_git_ref
    from aila.platform.services.source_materialization import normalize_icuhub_ref

    descriptor: dict[str, Any] = {
        "input_source": spec.input_source.value,
        "target_format": spec.target_format.value if spec.target_format else None,
        "target_class": spec.target_class.value,
        "source_available": spec.source_available,
    }
    for field in (
        "upload_filename", "upload_sha256", "repo_url", "icuhub_connection_id",
        "icuhub_repository", "vulnerable_ref", "patched_ref", "build_command",
        "build_artifact", "download_url", "binary_id",
    ):
        value = getattr(spec, field, None)
        if value is not None:
            descriptor[field] = value
    if spec.input_source.value == "git_repo":
        for field in ("vulnerable_ref", "patched_ref"):
            if descriptor.get(field) is not None:
                descriptor[field] = normalize_git_ref(descriptor[field])
    elif spec.input_source.value == "icuhub":
        for field in ("vulnerable_ref", "patched_ref"):
            if descriptor.get(field) is not None:
                descriptor[field] = normalize_icuhub_ref(descriptor[field])
        descriptor["ref"] = descriptor.get("patched_ref") or descriptor.get("vulnerable_ref")
    elif spec.input_source.value == "source_archive":
        if not server_transition:
            raise ValueError("source_archive projects require the multipart archive upload endpoint")
        descriptor.update({
            "source_archive_name": spec.upload_filename,
            "source_archive_sha256": spec.upload_sha256,
            "source_archive_size_bytes": spec.source_archive_size_bytes,
            "source_path": spec.source_path,
        })
    if _infer_target_kind(spec) == TargetKind.SOURCE_REPO:
        descriptor = normalize_source_descriptor(
            descriptor,
            source_type={
                "git_repo": "git",
                "source_archive": "archive",
            }.get(spec.input_source.value, spec.input_source.value),
            generation=1,
            server_transition=server_transition,
        )
    return _json.dumps(descriptor)


def _target_summary(record: Any) -> VRTargetSummary:
    """Project public target metadata without staging paths or URL userinfo."""
    summary = build_target_summary(record)
    return summary.model_copy(
        update={"descriptor": public_target_descriptor(summary.descriptor)},
    )


__all__ = ["DisclosureUpdate", "FindingUpdate", "create_vr_router"]

_log = logging.getLogger(__name__)
_cfg = ModuleConfigReader("vr")


class DisclosureUpdate(BaseModel):
    """PATCH body for advancing a finding's coordinated-disclosure status."""

    model_config = ConfigDict(extra="forbid")

    disclosure_status: DisclosureStatus
    vendor_contact: str | None = Field(default=None, max_length=512)
    assigned_cve_id: str | None = Field(default=None, max_length=32)
    patch_version: str | None = Field(default=None, max_length=64)


class FindingUpdate(BaseModel):
    """PATCH body for enriching a finding's triage/classification fields."""

    model_config = ConfigDict(extra="forbid")

    crash_type: str | None = Field(default=None, max_length=64)
    vulnerable_function: str | None = Field(default=None, max_length=255)
    cvss_score: float | None = Field(default=None, ge=0, le=10)
    cvss_vector: str | None = Field(default=None, max_length=128)
    cwe_id: str | None = Field(default=None, max_length=16)
    assigned_cve_id: str | None = Field(default=None, max_length=32)
    evidence_refs: list[str] | None = Field(default=None)


class _ReenqueueBody(BaseModel):
    """Optional body for the re-enqueue endpoint.

    Module-scoped (not nested inside ``create_vr_router``) so that the
    forward reference ``_ReenqueueBody | None`` in the route handler's
    body parameter resolves against module globals at OpenAPI schema
    generation time. ``from __future__ import annotations`` defers
    every annotation to string form; pydantic's TypeAdapter then
    evaluates the string against the function's module globals when
    FastAPI builds the route's body validator. A class scoped INSIDE
    ``create_vr_router`` is invisible at that point and pydantic
    raises ``PydanticUserError: '...' is not fully defined`` -- which
    fails ``/openapi.json`` with 500 (observed after the
    cutover restart).

    When ``kind`` is supplied, the investigation's kind is updated
    BEFORE the task is submitted. Lets the operator convert a
    finished discovery into a variant_hunt without going through the
    DB, or vice versa. ``strategy_family`` moves with it via the
    kind -> strategy default map in ``_KIND_DEFAULT_STRATEGY``.
    """
    model_config = ConfigDict(extra="forbid")
    kind: InvestigationKind | None = Field(default=None)
    icuhub_grant_id: str | None = Field(default=None, min_length=1, max_length=128)


class _BranchOpBody(BaseModel):
    """Common base for branch operation bodies (fork / merge).

    Hoisted to module scope so the forward references in route
    handlers resolve under ``from __future__ import annotations``.
    See ``_ReenqueueBody`` above for the full rationale.
    """
    model_config = ConfigDict(extra="forbid")
    reason: str = Field(default="", max_length=1024)


class _ForkBody(_BranchOpBody):
    persona_voice: PersonaVoice | None = Field(default=None)
    at_turn: int | None = Field(default=None, ge=0)


class _MergeBody(_BranchOpBody):
    other_branch_id: str = Field(min_length=1, max_length=64)


class _LedgerDecisionBody(BaseModel):
    """Operator vote on a ledger capability request, cast as one branch."""
    model_config = ConfigDict(extra="forbid")
    approver_branch_id: str = Field(min_length=1, max_length=64)
    approve: bool
    reason: str = Field(default="", max_length=1024)


class _DisclosureSectionsPatch(BaseModel):
    """Operator-edited section bodies (08_FRONTEND_UX.md §1.8).

    Module-scoped per the same forward-ref resolution rule.
    """
    model_config = ConfigDict(extra="forbid")
    sections: dict[str, str]


class _LaunchResponse(BaseModel):
    """Output of POST /vr/fuzz/campaigns/{id}/launch."""
    model_config = ConfigDict(extra="forbid")
    campaign_id: str
    status: str
    remote_pid: int | None = None
    remote_corpus_dir: str | None = None
    remote_crashes_dir: str | None = None
    description: str | None = None
    task_id: str | None = None


class _ProposalAcceptResponse(BaseModel):
    """Output of POST /vr/fuzz/proposals/{id}/accept."""
    model_config = ConfigDict(extra="forbid")
    proposal_id: str
    campaign_id: str
    workdir: str
    harness_path: str | None
    seeds_written: int
    dictionary_written: bool
    auto_launched: bool
    build_log: str


class VRNarrativeRequest(BaseModel):
    """Body for the narrative-writeup endpoint.

    The narrative is a SEPARATE artifact from the structured
    synthesis -- a long-form chronological vulnerability-research
    writeup suitable for a blog post, incident writeup, RE thriller,
    academic paper, or casual community post. Stored under
    ``payload['investigation_narrative']`` on the canonical outcome
    row alongside (not replacing) ``panel_summary``.

    Module-scoped so the ``VRNarrativeRequest | None`` forward
    reference on the route handler resolves against module globals
    at OpenAPI schema-generation time (see ``_ReenqueueBody`` for
    the full rationale on why nested-in-factory request models
    break ``/openapi.json``).
    """

    model_config = ConfigDict(extra="forbid")

    force: bool = False
    """Re-run and overwrite when a narrative is already present on
    the canonical outcome. Defaults False so a repeat POST is a
    no-op; the frontend passes True on operator-driven regenerate."""

    tone: Literal[
        "blog",
        "incident_report",
        "thriller",
        "academic",
        "casual",
    ] = "blog"
    """Voice the narrative writes in.
      ``blog``            -- mid-friction blog-post voice, second
                            person asides, technical but readable;
                            the default
      ``incident_report`` -- vulnerability-research writeup;
                            chronological, evidence-cited, no
                            flourishes
      ``thriller``        -- pulpy reverse-engineering long-read
                            voice; tension + reveal beats; for
                            community writeups
      ``academic``        -- conference-paper voice; passive,
                            citation-dense, structured abstract ->
                            body -> discussion
      ``casual``          -- discord / mastodon thread voice;
                            lower formality, still technically
                            precise
    """
    length: Literal["short", "standard", "long"] = "standard"
    operator_focus: str = Field(default="", max_length=2000)


def _summary_from_record(
    record: Any,
    finding_count: int = 0,
    *,
    latest_disclosure_status: str | None = None,
    disclosure_submission_count: int = 0,
) -> VRProjectSummary:
    """Project a ``VRProjectRecord`` row to the public ``VRProjectSummary``.

    Target metadata (target_class, input_source, format) lives on the
    linked vr_targets row -- callers can fetch it via /vr/targets/{id}.
    """
    return VRProjectSummary(
        id=record.id,
        name=record.name,
        cve_id=record.cve_id,
        status=VRProjectStatus(record.status),
        target_id=record.target_id,
        patched_target_id=record.patched_target_id,
        finding_count=finding_count,
        operator_id=getattr(record, "created_by", None),
        latest_disclosure_status=latest_disclosure_status,
        disclosure_submission_count=disclosure_submission_count,
        analysis_system_id=getattr(record, "analysis_system_id", None),
        poc_system_id=getattr(record, "poc_system_id", None),
        created_at=record.created_at.isoformat() if record.created_at else None,
    )


def _finding_from_record(
    record: Any,
    *,
    workflow_state: str = "new",
) -> VRFinding:
    """Project a ``VRFindingRecord`` row to the public ``VRFinding``.

    ``workflow_state`` is the caller-resolved value from the latest
    ``FindingWorkflowRecord`` row for this finding (module_id='vr'), or
    ``"new"`` when the caller has no batch mapping to consult or the
    finding has no workflow row yet.
    """
    from .contracts import CrashType, PoCResult

    poc: PoCResult | None = None
    if record.poc_code:
        poc = PoCResult(
            code=record.poc_code,
            language=record.poc_language or "python",
            asan_report=record.asan_report or "",
        )
    # Older finding rows may carry a crash_type the current CrashType
    # enum does not recognise (extensions added by experimental tools,
    # imports from prior schemas, etc). Fall back to None rather than
    # crashing the whole listing on a single rogue value.
    if record.crash_type:
        try:
            crash_type = CrashType(record.crash_type)
        except ValueError:
            crash_type = None
    else:
        crash_type = None
    # Derive evidence count from the underlying JSON list once, so the
    # global findings explorer can render an "evidence" column without
    # forcing every caller to parse the JSON itself.
    import json as _json
    try:
        evidence_list = _json.loads(record.evidence_refs_json or "[]")
    except (TypeError, ValueError):
        evidence_list = []
    evidence_count = (
        len(evidence_list) if isinstance(evidence_list, list) else 0
    )
    return VRFinding(
        id=record.id,
        project_id=record.project_id,
        crash_type=crash_type,
        crash_signature=None,
        root_cause=record.root_cause or "",
        vulnerable_function=record.vulnerable_function or "",
        poc=poc,
        poc_skip_reason=record.poc_skip_reason,
        disclosure_status=DisclosureStatus(record.disclosure_status),
        vendor_contact=record.vendor_contact,
        reported_at=record.reported_at.isoformat() if record.reported_at else None,
        embargo_until=record.embargo_until.isoformat() if record.embargo_until else None,
        assigned_cve_id=record.assigned_cve_id,
        patch_version=record.patch_version,
        cvss_score=record.cvss_score,
        cvss_vector=record.cvss_vector,
        cwe_id=record.cwe_id,
        evidence_count=evidence_count,
        workflow_state=workflow_state,
    )


def _fuzz_proposal_summary(record: Any) -> VRFuzzCampaignProposalSummary:
    """Project a VRFuzzCampaignProposalRecord row → public summary."""
    import json as _json

    from .contracts import SeedCorpusEntry

    def _safe_dict(blob: str | None) -> dict[str, Any]:
        if not blob:
            return {}
        try:
            v = _json.loads(blob)
            return v if isinstance(v, dict) else {}
        except (ValueError, TypeError) as exc:
            _log.warning("_safe_dict failed reason=%s", exc)
            return {}

    seeds_raw = []
    try:
        decoded = _json.loads(record.seed_corpus_json or "[]")
        if isinstance(decoded, list):
            seeds_raw = decoded
    except (ValueError, TypeError):
        seeds_raw = []
    seeds: list[SeedCorpusEntry] = []
    for entry in seeds_raw:
        if not isinstance(entry, dict):
            continue
        fn = entry.get("filename")
        b64 = entry.get("content_base64")
        if not fn or not b64:
            continue
        try:
            seeds.append(SeedCorpusEntry(
                filename=str(fn),
                content_base64=str(b64),
                notes=str(entry.get("notes") or ""),
            ))
        except (TypeError, ValueError):
            continue

    return VRFuzzCampaignProposalSummary(
        id=record.id,
        investigation_id=record.investigation_id,
        outcome_id=record.outcome_id,
        target_id=record.target_id,
        workspace_id=record.workspace_id,
        profile=record.profile,
        rationale=record.rationale or "",
        confidence=record.confidence or "medium",
        target_descriptor=_safe_dict(record.target_descriptor_json),
        suggested_engine_id=record.suggested_engine_id,
        suggested_engine_config=_safe_dict(record.suggested_engine_config_json),
        suggested_strategy_id=record.suggested_strategy_id,
        suggested_duration_hours=record.suggested_duration_hours,
        harness_source=record.harness_source,
        harness_language=record.harness_language,
        harness_build_command=record.harness_build_command,
        harness_target_path=record.harness_target_path,
        seed_corpus=seeds,
        dictionary_content=record.dictionary_content,
        status=FuzzProposalStatus(record.status),
        accepted_campaign_id=record.accepted_campaign_id,
        decided_at=record.decided_at,
        decided_by=record.decided_by,
        decision_reason=record.decision_reason,
        prepare_log=record.prepare_log,
        created_at=record.created_at,
        updated_at=record.updated_at,
    )



def _workspace_summary(
    record: Any,
    target_count: int = 0,
    active_investigation_count: int = 0,
) -> VRWorkspaceSummary:
    """Project a VRWorkspaceRecord row to the public VRWorkspaceSummary.

    Counts default to 0 for endpoints that don't need them (e.g. create).
    List/get endpoints supply real counts via batched queries below.
    """
    return VRWorkspaceSummary(
        id=record.id,
        name=record.name,
        slug=record.slug,
        description=record.description or "",
        theme=WorkspaceTheme(record.theme),
        status=WorkspaceStatus(record.status),
        target_count=target_count,
        active_investigation_count=active_investigation_count,
        created_at=record.created_at.isoformat() if record.created_at else None,
        updated_at=record.updated_at.isoformat() if record.updated_at else None,
    )


async def _workspace_counts(
    uow: Any,
    workspace_ids: list[str],
) -> tuple[dict[str, int], dict[str, int]]:
    """Two batched queries returning per-workspace counts.

    Returns ``(target_counts, active_investigation_counts)``: each a
    dict mapping ``workspace_id`` -> count. Workspaces with no rows
    are absent from the dict (caller defaults to 0).

    Active investigation = status in {CREATED, RUNNING, PAUSED}.
    COMPLETED/FAILED/ABANDONED are terminal and excluded.
    """
    from sqlmodel import select as _select

    from .contracts.investigation import InvestigationStatus
    from .db_models import VRInvestigationRecord, VRTargetRecord

    if not workspace_ids:
        return {}, {}

    target_rows = (await uow.session.exec(
        _select(
            VRTargetRecord.workspace_id,
            sa_func.count().label("c"),
        )
        .where(VRTargetRecord.workspace_id.in_(workspace_ids))
        .group_by(VRTargetRecord.workspace_id),
    )).all()
    target_counts: dict[str, int] = {row[0]: int(row[1]) for row in target_rows}

    active_statuses = (
        InvestigationStatus.CREATED.value,
        InvestigationStatus.RUNNING.value,
        InvestigationStatus.PAUSED.value,
    )
    inv_rows = (await uow.session.exec(
        _select(
            VRTargetRecord.workspace_id,
            sa_func.count().label("c"),
        )
        .join(
            VRInvestigationRecord,
            VRInvestigationRecord.target_id == VRTargetRecord.id,
        )
        .where(VRTargetRecord.workspace_id.in_(workspace_ids))
        .where(VRInvestigationRecord.status.in_(active_statuses))
        .group_by(VRTargetRecord.workspace_id),
    )).all()
    active_inv_counts: dict[str, int] = {row[0]: int(row[1]) for row in inv_rows}

    return target_counts, active_inv_counts


# Private-alias re-export of the polarity helper.
#
# The reducer moved to ``vr/services/outcome_polarity.py`` so the
# follow-up-discovery take-over service (and any other non-router
# consumer) can pull it without dragging in the FastAPI router.
# ``_derive_outcome_polarity`` is preserved as a module-level name so
# both list/single summary builders below and the polarity test module
# (``tests/modules/vr/test_outcome_polarity.py``) keep working
# unchanged.
_derive_outcome_polarity = derive_outcome_polarity


def _investigation_summary(
    record: Any,
    branch_count: int = 0,
    message_count: int = 0,
    outcome_count: int = 0,
    primary_outcome_kind: str | None = None,
    primary_outcome_confidence: str | None = None,
    primary_outcome_verdict_head: str | None = None,
    primary_outcome_polarity: Literal["finding", "no_finding", "inconclusive"] | None = None,
    verifier_verdict: str | None = None,
    verifier_confidence: float | None = None,
    live_cost_usd: float | None = None,
    failure_reason: str | None = None,
) -> VRInvestigationSummary:
    """Project a VRInvestigationRecord row to the public summary.

    Binds the shared platform builder to VR's contract class. VR does not
    set ``workspace_id`` from this path (callers that need it join it
    separately). ``live_cost_usd`` overrides the stored
    ``cost_actual_usd`` when provided (see the detail endpoint: the
    stored column is materialized on write by ``accrue_investigation_cost``
    and the override is a fresh recompute from ``LLMCostRecord`` for
    detail reads, so pre-#135 rows and any accrue drift still surface
    the true spend).

    ``primary_outcome_polarity`` is injected via ``model_copy`` after
    the shared platform builder returns, because the shared builder
    also projects the malware summary contract (which does not carry
    this field). Keeping polarity out of the platform builder avoids
    breaking malware's ``extra='forbid'`` summary at serialization
    time.
    """
    summary = build_investigation_summary(
        record,
        summary_cls=VRInvestigationSummary,
        branch_count=branch_count,
        message_count=message_count,
        outcome_count=outcome_count,
        primary_outcome_kind=primary_outcome_kind,
        primary_outcome_confidence=primary_outcome_confidence,
        primary_outcome_verdict_head=primary_outcome_verdict_head,
        verifier_verdict=verifier_verdict,
        verifier_confidence=verifier_confidence,
        live_cost_usd=live_cost_usd,
    )
    return summary.model_copy(
        update={
            "primary_outcome_polarity": primary_outcome_polarity,
            "failure_reason": failure_reason,
        },
    )


def _branch_summary(
    record: Any,
    cursor_state: str | None = None,
    cursor_archived_state: str | None = None,
) -> VRBranchSummary:
    """Project a VRInvestigationBranchRecord row to summary.

    Thin binding to the platform builder. ``cursor_state`` +
    ``cursor_archived_state`` come from :class:`WorkflowStateCursor`
    joined by ``run_id == branch.id``; callers that haven't joined pass
    ``None`` and the UI falls back to the legacy ``status`` field for
    paused-state detection (Phase B precision loss noted in the
    contract docstring).
    """
    return build_branch_summary(
        record,
        summary_cls=VRBranchSummary,
        cursor_state=cursor_state,
        cursor_archived_state=cursor_archived_state,
    )


def _message_summary(
    record: Any,
    persona_voice: str | None = None,
) -> VRMessageSummary:
    """Project a VRInvestigationMessageRecord row to summary.

    ``persona_voice`` is resolved by the caller from the owning branch.
    The branch may be abandoned (completed/terminated investigation) and
    therefore absent from the live branch list, so the message carries
    the persona for display rather than relying on a branch lookup.
    """
    return build_message_summary(
        record,
        summary_cls=VRMessageSummary,
        persona_voice=persona_voice,
    )


def _outcome_summary(
    record: Any,
    *,
    approve_count: int,
    reject_count: int,
    request_edit_count: int,
    abstain_count: int,
    quorum_k: int,
) -> VROutcomeSummary:
    """Project a VRInvestigationOutcomeRecord row to summary.

    Vote counts and ``quorum_k`` are supplied by the caller from the
    grouped stored review rows (see ``_outcome_vote_counts``); an outcome
    with no reviews passes zeros explicitly. The platform builder maps
    legacy NULL ``state`` to ``'dispatched'``.
    """
    return build_outcome_summary(
        record,
        summary_cls=VROutcomeSummary,
        review_counts={
            "approve": approve_count,
            "reject": reject_count,
            "request_edit": request_edit_count,
            "abstain": abstain_count,
            "quorum_k": quorum_k,
        },
    )


async def _outcome_vote_counts(
    session: Any, *, investigation_id: str, outcome_ids: list[str],
) -> tuple[dict[str, dict[str, int]], int]:
    """Return ``({outcome_id: {vote: count}}, quorum_k)`` in two queries.

    One GROUP BY over ``vr_outcome_reviews`` covers every outcome, so the
    list endpoint never issues a per-outcome count. ``quorum_k`` is uniform
    across an investigation's outcomes (it depends on the branch count, not
    on any single outcome's votes) and is only computed when outcomes exist,
    matching the malware rule: non-proposing siblings = non-abandoned
    branches - 1.
    """
    vote_counts: dict[str, dict[str, int]] = {}
    if not outcome_ids:
        return vote_counts, 0
    rev_rows = (await session.exec(
        select(
            VRInvestigationOutcomeReviewRecord.outcome_id,
            VRInvestigationOutcomeReviewRecord.vote,
            sa_func.count().label("n"),
        )
        .where(VRInvestigationOutcomeReviewRecord.outcome_id.in_(outcome_ids))
        .group_by(
            VRInvestigationOutcomeReviewRecord.outcome_id,
            VRInvestigationOutcomeReviewRecord.vote,
        ),
    )).all()
    for row in rev_rows:
        vote_counts.setdefault(row[0], {})[row[1]] = int(row[2] or 0)
    branch_count = int((await session.exec(
        select(sa_func.count(VRInvestigationBranchRecord.id))
        .where(VRInvestigationBranchRecord.investigation_id == investigation_id)
        .where(VRInvestigationBranchRecord.status != "abandoned"),
    )).one() or 0)
    return vote_counts, compute_quorum(max(0, branch_count - 1))


# Default strategy_family per InvestigationKind. Used both at create-time
# (when the operator omits strategy_family) and on /re-enqueue with an
# explicit kind change so strategy_family always tracks kind's default.
_KIND_DEFAULT_STRATEGY: dict[InvestigationKind, str] = {
    InvestigationKind.DISCOVERY:    "vulnerability_research.discovery_research",
    InvestigationKind.VARIANT_HUNT: "vulnerability_research.variant_hunt",
    InvestigationKind.TRIAGE:       "vulnerability_research.triage",
    InvestigationKind.N_DAY:        "vulnerability_research.nday",
    InvestigationKind.AUDIT:        "vulnerability_research.audit",
}


def create_vr_router() -> APIRouter:
    """Construct and return the VR module APIRouter."""
    router = APIRouter(tags=["vr"])

    def _team_filter(stmt: Any, model: Any, auth: AuthContext) -> Any:
        if auth.team_id is not None:
            stmt = stmt.where(model.team_id == auth.team_id)
        return stmt

    async def _team_owned_or_404(
        record_id: str,
        model: Any,
        auth: AuthContext,
        not_found_detail: str,
    ) -> Any:
        """Load a row by id with team-scope enforcement; raise 404 on miss.

        Mirrors the _team_filter pattern: callers that hold a row from
        this helper have already been authorized for the row's team.
        """
        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(model).where(model.id == record_id),
                    model, auth,
                ),
            )).first()
        if row is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=not_found_detail,
            )
        return row

    def _require_project_ownership(project: Any, auth: AuthContext) -> None:
        if auth.team_id is not None and getattr(project, "team_id", None) != auth.team_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Project is not owned by your team.",
            )

    @router.get(
        "/projects",
        response_model=DataEnvelope[list[VRProjectSummary]],
        summary="List VR projects.",
    )
    @limiter.limit("60/minute")
    async def list_projects(
        request: Request,
        auth: AuthContext = Depends(require_auth),
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=20, ge=1, le=100),
    ) -> DataEnvelope[list[VRProjectSummary]]:
        del request
        from .db_models import (
            VRDisclosureSubmissionRecord,
            VRFindingRecord,
            VRProjectRecord,
        )

        async with UnitOfWork() as uow:
            count_stmt = _team_filter(
                select(sa_func.count()).select_from(VRProjectRecord),
                VRProjectRecord, auth,
            )
            total = (await uow.session.exec(count_stmt)).one()

            page_stmt = _team_filter(
                select(VRProjectRecord), VRProjectRecord, auth,
            ).order_by(
                VRProjectRecord.created_at.desc()
            ).offset(offset).limit(limit)
            rows = (await uow.session.exec(page_stmt)).all()

            counts_by_project: dict[str, int] = {}
            disclosure_by_project: dict[str, tuple[str | None, int]] = {}
            if rows:
                project_ids = [r.id for r in rows]
                count_rows = (await uow.session.exec(
                    select(VRFindingRecord.project_id, sa_func.count())
                    .where(VRFindingRecord.project_id.in_(project_ids))
                    .group_by(VRFindingRecord.project_id)
                )).all()
                counts_by_project = {pid: int(n) for pid, n in count_rows}

                # Aggregate disclosure submissions by joining findings →
                # disclosure_submissions. The "latest" status is the
                # max(updated_at) row's status per project; the count is
                # the number of submissions across all findings of the
                # project.
                disclosure_rows = (await uow.session.exec(
                    select(
                        VRFindingRecord.project_id,
                        VRDisclosureSubmissionRecord.status,
                        VRDisclosureSubmissionRecord.updated_at,
                    )
                    .join(
                        VRDisclosureSubmissionRecord,
                        VRDisclosureSubmissionRecord.finding_id
                        == VRFindingRecord.id,
                    )
                    .where(VRFindingRecord.project_id.in_(project_ids))
                )).all()
                # Pick the latest per project + count submissions.
                latest: dict[str, tuple[str, Any]] = {}
                count_subs: dict[str, int] = {}
                for pid, sub_status, sub_updated in disclosure_rows:
                    count_subs[pid] = count_subs.get(pid, 0) + 1
                    prev = latest.get(pid)
                    if prev is None or (
                        sub_updated is not None
                        and (prev[1] is None or sub_updated > prev[1])
                    ):
                        latest[pid] = (sub_status, sub_updated)
                disclosure_by_project = {
                    pid: (latest[pid][0], count_subs[pid])
                    for pid in latest
                }

        items = [
            _summary_from_record(
                r,
                counts_by_project.get(r.id, 0),
                latest_disclosure_status=(
                    disclosure_by_project.get(r.id, (None, 0))[0]
                ),
                disclosure_submission_count=(
                    disclosure_by_project.get(r.id, (None, 0))[1]
                ),
            )
            for r in rows
        ]
        meta = PaginatedMeta(total=int(total), offset=offset, limit=limit).model_dump()
        return DataEnvelope(data=items, meta=meta)

    @router.post(
        "/projects",
        response_model=DataEnvelope[VRProjectSummary],
        status_code=status.HTTP_201_CREATED,
        summary="Create a new VR project.",
    )
    @limiter.limit("30/minute")
    async def create_project(
        request: Request,
        body: VRProjectCreate,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRProjectSummary]:
        from aila.api.deps import get_task_queue

        from .db_models import VRInvestigationRecord, VRProjectRecord, VRTargetRecord
        from .services.investigation_hub import (
            NDAY_DEFAULT_BUDGET_USD,
            build_nday_question,
            create_nday_investigation,
        )
        from .workflow.task import run_vr_investigate

        async def _require_system(
            uow_session: Any, sys_id: int, auth_ctx: AuthContext,
        ) -> None:
            from aila.storage.db_models import ManagedSystemRecord

            sys_stmt = select(ManagedSystemRecord).where(
                ManagedSystemRecord.id == sys_id,
            )
            if auth_ctx.team_id is not None:
                sys_stmt = sys_stmt.where(
                    ManagedSystemRecord.team_id == auth_ctx.team_id,
                )
            if (await uow_session.exec(sys_stmt)).first() is None:
                raise HTTPException(
                    status_code=404,
                    detail=f"System {sys_id} not found.",
                )

        archives_staged = getattr(request, "scope", {}).get("_vr_archives_staged") is True
        try:
            primary_descriptor = _descriptor_from_spec(
                body.target,
                server_transition=archives_staged and body.target.input_source.value == "source_archive",
            )
            patched_descriptor = (
                _descriptor_from_spec(
                    body.patched_target,
                    server_transition=archives_staged and body.patched_target.input_source.value == "source_archive",
                )
                if body.patched_target
                else None
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=str(exc),
            ) from exc

        uses_icuhub = any(
            spec.input_source.value == "icuhub"
            for spec in (body.target, body.patched_target)
            if spec is not None
        )
        root_icuhub_grant = await _root_icuhub_grant(auth, required=uses_icuhub)
        if body.target.input_source.value == "icuhub":
            primary_descriptor = _json.dumps(await _validate_icuhub_source(
                auth, _json.loads(primary_descriptor), root_icuhub_grant,
            ))
        if body.patched_target and body.patched_target.input_source.value == "icuhub":
            patched_descriptor = _json.dumps(await _validate_icuhub_source(
                auth, _json.loads(patched_descriptor or "{}"), root_icuhub_grant,
            ))

        async with UnitOfWork() as uow:
            await _require_system(uow.session, body.analysis_system_id, auth)
            if body.poc_system_id is not None:
                await _require_system(uow.session, body.poc_system_id, auth)

            primary_target = VRTargetRecord(
                id=(
                    body.target.materialization_id
                    if archives_staged and body.target.input_source.value == "source_archive"
                    else str(uuid4())
                ),
                workspace_id=body.workspace_id,
                team_id=auth.team_id,
                display_name=body.name,
                kind=_infer_target_kind(body.target).value,
                descriptor_json=primary_descriptor,
                primary_language=None,
                secondary_languages_json="[]",
                status="active",
                capability_profile_json="{}",
                tags_json="[]",
            )
            uow.session.add(primary_target)
            await uow.session.flush()

            patched_target: VRTargetRecord | None = None
            if body.patched_target:
                patched_target = VRTargetRecord(
                    id=(
                        body.patched_target.materialization_id
                        if archives_staged and body.patched_target.input_source.value == "source_archive"
                        else str(uuid4())
                    ),
                    workspace_id=body.workspace_id,
                    team_id=auth.team_id,
                    display_name=f"{body.name} (patched)",
                    kind=_infer_target_kind(body.patched_target).value,
                    descriptor_json=patched_descriptor,
                    primary_language=None,
                    secondary_languages_json="[]",
                    status="active",
                    capability_profile_json="{}",
                    tags_json='["patched"]',
                )
                uow.session.add(patched_target)
                await uow.session.flush()

            record = VRProjectRecord(
                name=body.name,
                cve_id=body.cve_id,
                target_id=primary_target.id,
                patched_target_id=patched_target.id if patched_target else None,
                context_notes=body.context_notes,
                status=VRProjectStatus.CREATED.value,
                team_id=auth.team_id,
                created_by=auth.user_id,
                analysis_system_id=body.analysis_system_id,
                poc_system_id=body.poc_system_id,
            )
            uow.session.add(record)
            await uow.session.flush()
            nday_inv = await create_nday_investigation(
                uow.session,
                target_id=primary_target.id,
                project_id=record.id,
                team_id=auth.team_id,
                title=body.name,
                initial_question=build_nday_question(body.cve_id, body.context_notes),
                cost_budget_usd=NDAY_DEFAULT_BUDGET_USD,
                auto_pilot=True,
            )
            nday_investigation_id = nday_inv.id
            await uow.session.commit()
            await uow.session.refresh(record)

        try:
            task_queue = get_task_queue("vr", request)
            handle = await task_queue.submit(
                track="vr",
                fn=run_vr_investigate,
                kwargs={"investigation_id": nday_investigation_id},
                user_id=auth.user_id,
                group_id=auth.role,
                team_id=auth.team_id,
                icuhub_grant_id=root_icuhub_grant,
            )
        except (OSError, RuntimeError, HTTPException, SQLAlchemyError) as exc:
            async with UnitOfWork() as uow:
                failed_inv = await uow.session.get(
                    VRInvestigationRecord,
                    nday_investigation_id,
                )
                failed_project = await uow.session.get(VRProjectRecord, record.id)
                if failed_inv is not None:
                    failed_inv.status = InvestigationStatus.FAILED.value
                    failed_inv.stopped_at = utc_now()
                    failed_inv.updated_at = utc_now()
                    uow.session.add(failed_inv)
                if failed_project is not None:
                    failed_project.status = VRProjectStatus.FAILED.value
                    uow.session.add(failed_project)
                await uow.session.commit()
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail={
                    "message": "Project was created, but investigation dispatch failed.",
                    "investigation_id": nday_investigation_id,
                    "retry": f"POST /vr/investigations/{nday_investigation_id}/re-enqueue",
                },
            ) from exc

        return DataEnvelope(
            data=_summary_from_record(record),
            meta={"task_id": handle.task_id, "status": "queued"},
        )

    @router.post(
        "/projects/upload",
        response_model=DataEnvelope[VRProjectSummary],
        status_code=status.HTTP_201_CREATED,
        summary="Create a VR project from bounded source archives.",
    )
    @limiter.limit("10/minute")
    async def create_project_with_archives(
        request: Request,
        payload: str = Form(...),
        target_archive: UploadFile | None = File(default=None),
        patched_archive: UploadFile | None = File(default=None),
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRProjectSummary]:
        import shutil
        from pathlib import Path

        from aila.api.uploads import read_upload_bounded
        from aila.platform.services.source_materialization import (
            MaterializedSource,
            SourceMaterializationError,
            stage_source_archive_content,
        )

        try:
            body = VRProjectCreate.model_validate_json(payload)
        except ValidationError as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
        pairs = (
            (body.target, target_archive),
            (body.patched_target, patched_archive),
        )
        for spec, archive in pairs:
            if spec is None:
                if archive is not None:
                    raise HTTPException(
                        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                        detail="archive supplied without its corresponding target",
                    )
                continue
            if (spec.input_source.value == "source_archive") != (archive is not None):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail="source_archive inputs require exactly one matching archive file",
                )
        if target_archive is None and patched_archive is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="at least one source archive is required",
            )

        configured_root = (await _cfg.get_str("source_staging_dir")).strip()
        staging_root = Path(configured_root).expanduser()
        upload_cap = await _cfg.get_int("upload_max_bytes")
        max_uncompressed = await _cfg.get_int("source_archive_max_uncompressed_bytes")
        max_members = await _cfg.get_int("source_archive_max_members")
        staged: list[tuple[Any, MaterializedSource]] = []
        try:
            for spec, archive in pairs:
                if spec is None or archive is None:
                    continue
                if not archive.filename:
                    raise HTTPException(status_code=400, detail="archive filename is required")
                contents = await read_upload_bounded(archive, upload_cap)
                materialization_id = str(uuid4())
                materialized = await stage_source_archive_content(
                    contents,
                    archive.filename,
                    staging_root=staging_root,
                    target_id=materialization_id,
                    generation=1,
                    max_archive_bytes=upload_cap,
                    max_uncompressed_bytes=max_uncompressed,
                    max_members=max_members,
                )
                staged.append((spec, materialized))
            if body.target.input_source.value == "source_archive":
                materialized = next(item for spec, item in staged if spec is body.target)
                body.target = body.target.model_copy(update={
                    "materialization_id": materialized.generation_dir.parent.name,
                    "upload_filename": Path(target_archive.filename or "source.zip").name,
                    "upload_sha256": materialized.archive_sha256,
                    "source_archive_size_bytes": materialized.archive_size_bytes,
                    "source_path": materialized.source_path,
                })
            if body.patched_target and body.patched_target.input_source.value == "source_archive":
                materialized = next(item for spec, item in staged if spec is body.patched_target)
                body.patched_target = body.patched_target.model_copy(update={
                    "materialization_id": materialized.generation_dir.parent.name,
                    "upload_filename": Path(patched_archive.filename or "patched.zip").name,
                    "upload_sha256": materialized.archive_sha256,
                    "source_archive_size_bytes": materialized.archive_size_bytes,
                    "source_path": materialized.source_path,
                })
            request.scope["_vr_archives_staged"] = True
            try:
                return await create_project(request=request, body=body, auth=auth)
            finally:
                request.scope.pop("_vr_archives_staged", None)
        except SourceMaterializationError as exc:
            for _spec, materialized in staged:
                shutil.rmtree(materialized.generation_dir, ignore_errors=True)
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except (OSError, ValueError) as exc:
            for _spec, materialized in staged:
                shutil.rmtree(materialized.generation_dir, ignore_errors=True)
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except (HTTPException, RuntimeError, SQLAlchemyError):
            from .db_models import VRTargetRecord

            # A queue failure can occur after the project commit. Retain source
            # bytes whenever their target row exists; otherwise roll back files.
            async with UnitOfWork() as uow:
                for spec, materialized in staged:
                    target_id = materialized.generation_dir.parent.name
                    exists = await uow.session.get(VRTargetRecord, target_id)
                    if exists is None:
                        shutil.rmtree(materialized.generation_dir, ignore_errors=True)
            raise

    @router.get(
        "/projects/{project_id}",
        response_model=DataEnvelope[VRProjectSummary],
        summary="Get VR project details.",
    )
    @limiter.limit("60/minute")
    async def get_project(
        request: Request,
        project_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[VRProjectSummary]:
        del request
        from .db_models import (
            VRDisclosureSubmissionRecord,
            VRFindingRecord,
            VRProjectRecord,
        )

        async with UnitOfWork() as uow:
            project = (await uow.session.exec(
                select(VRProjectRecord).where(VRProjectRecord.id == project_id)
            )).first()
            if project is None:
                raise HTTPException(status_code=404, detail=f"VR project {project_id!r} not found.")
            _require_project_ownership(project, auth)

            finding_count = int((await uow.session.exec(
                select(sa_func.count()).select_from(VRFindingRecord).where(
                    VRFindingRecord.project_id == project_id
                )
            )).one())

            # Aggregate disclosure submissions across all of the
            # project's findings; the most recently updated submission
            # provides the headline status (mirrors list_projects).
            sub_rows = (await uow.session.exec(
                select(
                    VRDisclosureSubmissionRecord.status,
                    VRDisclosureSubmissionRecord.updated_at,
                )
                .join(
                    VRFindingRecord,
                    VRFindingRecord.id == VRDisclosureSubmissionRecord.finding_id,
                )
                .where(VRFindingRecord.project_id == project_id)
            )).all()
            latest_status: str | None = None
            latest_ts: Any = None
            for sub_status, sub_updated in sub_rows:
                if latest_status is None or (
                    sub_updated is not None
                    and (latest_ts is None or sub_updated > latest_ts)
                ):
                    latest_status = sub_status
                    latest_ts = sub_updated

        return DataEnvelope(
            data=_summary_from_record(
                project,
                finding_count,
                latest_disclosure_status=latest_status,
                disclosure_submission_count=len(sub_rows),
            )
        )

    @router.get(
        "/projects/{project_id}/events",
        summary=(
            "Typed SSE event stream for one project. Multiplexes "
            "message.created / branch.state_changed / outcome.created "
            "across all of the project's investigations and "
            "campaign.crash_found / campaign.progress across its "
            "fuzz campaigns (08_FRONTEND_UX.md §2.1)."
        ),
        response_class=StreamingResponse,
        responses={
            200: {
                "description": "SSE stream of typed VREventEnvelope events.",
                "content": {"text/event-stream": {"schema": {"type": "string"}}},
            },
        },
    )
    @limiter.limit("30/minute")
    async def stream_project_events(
        request: Request,
        project_id: str,
        since_iso: str | None = Query(
            default=None,
            description="ISO-8601 timestamp; only events newer than this are streamed.",
        ),
        auth: AuthContext = Depends(require_auth),
    ) -> StreamingResponse:
        from aila.api.sse_gate import enforce_sse_cap

        # #60 global SSE ceiling: refuse new streams when ACTIVE_SSE is
        # at or above the configured cap.
        enforce_sse_cap()
        from .db_models import (
            VRFuzzCampaignRecord,
            VRFuzzCrashRecord,
            VRInvestigationBranchRecord,
            VRInvestigationMessageRecord,
            VRInvestigationOutcomeRecord,
            VRInvestigationRecord,
            VRProjectRecord,
        )

        async with UnitOfWork() as uow:
            project = (await uow.session.exec(
                _team_filter(
                    select(VRProjectRecord).where(
                        VRProjectRecord.id == project_id,
                    ),
                    VRProjectRecord, auth,
                )
            )).first()
            if project is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"VR project {project_id!r} not found.",
                )

        cursor = resolve_stream_cursor(since_iso, request.headers.get("last-event-id"))

        async def _generator() -> AsyncGenerator[str, None]:
            import json as _json

            # #60 global SSE ceiling: count this stream against ACTIVE_SSE
            # so enforce_sse_cap sees every live SSE connection. The
            # try/finally guarantees .dec() on every exit path (normal
            # completion, client disconnect, mid-stream exception).
            from aila.api.metrics import ACTIVE_SSE

            ACTIVE_SSE.inc()
            try:
              last_heartbeat = utc_now()
              local_cursor = cursor

              open_env = VREventEnvelope(
                  type=VREventType.HEARTBEAT,
                  ts=utc_now().isoformat(),
                  project_id=project_id,
                  payload={"connected": True},
              )
              yield (
                  "event: open\n"
                  f"data: {_json.dumps(open_env.model_dump(mode='json'))}\n\n"
              )
              while True:
                async with UnitOfWork() as poll_uow:
                    # All investigations rooted at this project.
                    inv_ids = [
                        row.id
                        for row in (await poll_uow.session.exec(
                            select(VRInvestigationRecord).where(
                                VRInvestigationRecord.project_id == project_id,
                            )
                        )).all()
                    ]
                    # All campaigns whose target is the project's target.
                    camp_rows = (await poll_uow.session.exec(
                        select(VRFuzzCampaignRecord).where(
                            VRFuzzCampaignRecord.target_id == project.target_id,
                        )
                    )).all() if project.target_id else []
                    camp_ids = [c.id for c in camp_rows]

                    new_messages = (
                        (await poll_uow.session.exec(
                            select(VRInvestigationMessageRecord)
                            .where(
                                VRInvestigationMessageRecord.investigation_id.in_(inv_ids),
                                local_cursor.sql_after(
                                    VRInvestigationMessageRecord.created_at,
                                    VRInvestigationMessageRecord.id,
                                ),
                            )
                            .order_by(
                                VRInvestigationMessageRecord.created_at.asc(),
                                VRInvestigationMessageRecord.id.collate("C").asc(),
                            )
                            .limit(_SSE_BATCH_LIMIT)
                        )).all()
                        if inv_ids else []
                    )
                    new_branches = (
                        (await poll_uow.session.exec(
                            select(VRInvestigationBranchRecord)
                            .where(
                                VRInvestigationBranchRecord.investigation_id.in_(inv_ids),
                                local_cursor.sql_after(
                                    VRInvestigationBranchRecord.updated_at,
                                    VRInvestigationBranchRecord.id,
                                ),
                            )
                            .order_by(
                                VRInvestigationBranchRecord.updated_at.asc(),
                                VRInvestigationBranchRecord.id.collate("C").asc(),
                            )
                            .limit(_SSE_BATCH_LIMIT)
                        )).all()
                        if inv_ids else []
                    )
                    new_outcomes = (
                        (await poll_uow.session.exec(
                            select(VRInvestigationOutcomeRecord)
                            .where(
                                VRInvestigationOutcomeRecord.investigation_id.in_(inv_ids),
                                local_cursor.sql_after(
                                    VRInvestigationOutcomeRecord.created_at,
                                    VRInvestigationOutcomeRecord.id,
                                ),
                            )
                            .order_by(
                                VRInvestigationOutcomeRecord.created_at.asc(),
                                VRInvestigationOutcomeRecord.id.collate("C").asc(),
                            )
                            .limit(_SSE_BATCH_LIMIT)
                        )).all()
                        if inv_ids else []
                    )
                    new_crashes = (
                        (await poll_uow.session.exec(
                            select(VRFuzzCrashRecord)
                            .where(
                                VRFuzzCrashRecord.campaign_id.in_(camp_ids),
                                local_cursor.sql_after(
                                    VRFuzzCrashRecord.discovered_at,
                                    VRFuzzCrashRecord.id,
                                ),
                            )
                            .order_by(
                                VRFuzzCrashRecord.discovered_at.asc(),
                                VRFuzzCrashRecord.id.collate("C").asc(),
                            )
                            .limit(_SSE_BATCH_LIMIT)
                        )).all()
                        if camp_ids else []
                    )

                # Emit each in chronological order across all sources.
                events: list[tuple[Any, str, str, dict[str, Any]]] = []
                for m in new_messages:
                    is_op = m.sender_kind == SenderKind.OPERATOR.value
                    events.append((
                        m.created_at,
                        m.id,
                        (
                            VREventType.OPERATOR_STEERING.value
                            if is_op else VREventType.MESSAGE_CREATED.value
                        ),
                        {
                            "investigation_id": m.investigation_id,
                            "branch_id": m.branch_id,
                            "payload": _message_summary(m).model_dump(mode="json"),
                        },
                    ))
                for b in new_branches:
                    events.append((
                        b.updated_at,
                        b.id,
                        VREventType.HYPOTHESIS_STATE_CHANGED.value,
                        {
                            "investigation_id": b.investigation_id,
                            "branch_id": b.id,
                            "payload": _branch_summary(b).model_dump(mode="json"),
                        },
                    ))
                for o in new_outcomes:
                    events.append((
                        o.created_at,
                        o.id,
                        VREventType.OUTCOME_CREATED.value,
                        {
                            "investigation_id": o.investigation_id,
                            "payload": {
                                "id": o.id,
                                "kind": o.outcome_kind,
                                "branch_id": o.branch_id,
                            },
                        },
                    ))
                for c in new_crashes:
                    events.append((
                        c.discovered_at,
                        c.id,
                        VREventType.CAMPAIGN_CRASH_FOUND.value,
                        {
                            "payload": {
                                "id": c.id,
                                "campaign_id": c.campaign_id,
                                "crash_type": c.crash_type,
                                "severity": c.severity,
                                "stack_hash": c.stack_hash,
                            },
                        },
                    ))
                # A source that filled its batch can hold rows after its last
                # one. Emit only through the earliest such last row so the
                # shared cursor never passes rows a later poll still owes.
                full_tails: list[tuple[Any, str]] = []
                if len(new_messages) >= _SSE_BATCH_LIMIT:
                    full_tails.append((new_messages[-1].created_at, new_messages[-1].id))
                if len(new_branches) >= _SSE_BATCH_LIMIT:
                    full_tails.append((new_branches[-1].updated_at, new_branches[-1].id))
                if len(new_outcomes) >= _SSE_BATCH_LIMIT:
                    full_tails.append((new_outcomes[-1].created_at, new_outcomes[-1].id))
                if len(new_crashes) >= _SSE_BATCH_LIMIT:
                    full_tails.append((new_crashes[-1].discovered_at, new_crashes[-1].id))
                if full_tails:
                    bound = min(full_tails)
                    events = [e for e in events if (e[0], e[1]) <= bound]
                events.sort(key=lambda e: (e[0], e[1]))
                for ts_, row_id, type_, body in events:
                    envelope = VREventEnvelope(
                        type=VREventType(type_),
                        ts=ts_.isoformat(),
                        project_id=project_id,
                        investigation_id=body.get("investigation_id"),
                        branch_id=body.get("branch_id"),
                        campaign_id=body.get("payload", {}).get("campaign_id"),
                        payload=body.get("payload", {}),
                    )
                    yield (
                        f"id: {format_event_id(ts_, row_id)}\n"
                        f"event: {type_}\n"
                        f"data: {_json.dumps(envelope.model_dump(mode='json'))}\n\n"
                    )
                    local_cursor = local_cursor.advanced_to(ts_, row_id)

                now = utc_now()
                if (now - last_heartbeat).total_seconds() >= _SSE_HEARTBEAT_S:
                    heartbeat_env = VREventEnvelope(
                        type=VREventType.HEARTBEAT,
                        ts=now.isoformat(),
                        project_id=project_id,
                    )
                    yield (
                        "event: heartbeat\n"
                        f"data: {_json.dumps(heartbeat_env.model_dump(mode='json'))}\n\n"
                    )
                    last_heartbeat = now

                await asyncio.sleep(_SSE_POLL_INTERVAL_S)
            finally:
                ACTIVE_SSE.dec()

        return StreamingResponse(
            _generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "X-Accel-Buffering": "no",
            },
        )

    @router.delete(
        "/projects/{project_id}",
        status_code=status.HTTP_204_NO_CONTENT,
        summary=(
            "Delete a VR project and all of its findings. Targets created "
            "from this project's spec are NOT deleted -- they live in the "
            "workspace independently."
        ),
    )
    @limiter.limit("10/minute")
    async def delete_project(
        request: Request,
        project_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> Response:
        del request
        from aila.platform.services.audit import record_audit_event

        from .db_models import VRFindingRecord, VRProjectRecord

        async with UnitOfWork() as uow:
            project = (await uow.session.exec(
                select(VRProjectRecord).where(VRProjectRecord.id == project_id),
            )).first()
            if project is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"VR project {project_id!r} not found.",
                )
            _require_project_ownership(project, auth)

            findings = (await uow.session.exec(
                select(VRFindingRecord).where(VRFindingRecord.project_id == project_id),
            )).all()
            for f in findings:
                await uow.session.delete(f)
            record_audit_event(
                uow.session,
                run_id=project_id,
                stage="vr",
                action="project_deleted",
                target=f"project:{project_id}",
                user_id=auth.user_id,
                team_id=auth.team_id,
                details={
                    "project_id": project_id,
                    "findings_deleted": len(findings),
                },
            )
            await uow.session.delete(project)
            await uow.session.commit()

        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @router.get(
        "/findings",
        response_model=DataEnvelope[list[VRFinding]],
        summary="List every finding the caller can see (team-scoped, filterable).",
    )
    @limiter.limit("60/minute")
    async def list_findings_global(
        request: Request,
        auth: AuthContext = Depends(require_auth),
        project_id: str | None = Query(default=None),
        disclosure_status: str | None = Query(default=None),
        crash_type: str | None = Query(default=None),
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=100, ge=1, le=500),
    ) -> DataEnvelope[list[VRFinding]]:
        """Global findings explorer endpoint.

        The project-scoped sibling `GET /projects/{id}/findings` still
        exists for the per-project drill-down; this endpoint is what the
        operator's standalone Findings explorer hits so they can browse
        every finding (across all VR projects in their team) without
        navigating through a project chooser first.

        Tenancy: only rows with team_id matching `auth.team_id` are
        returned. The optional filters narrow the list further but do
        NOT widen the team scope. `limit` defaults to 100 (vs 50 on the
        scoped sibling) because the explorer is the catalogue view.
        """
        del request
        from .db_models import VRFindingRecord

        async with UnitOfWork() as uow:
            stmt = select(VRFindingRecord)
            count_stmt = select(sa_func.count()).select_from(VRFindingRecord)
            if auth.team_id is not None:
                stmt = stmt.where(VRFindingRecord.team_id == auth.team_id)
                count_stmt = count_stmt.where(
                    VRFindingRecord.team_id == auth.team_id,
                )
            if project_id:
                stmt = stmt.where(VRFindingRecord.project_id == project_id)
                count_stmt = count_stmt.where(
                    VRFindingRecord.project_id == project_id,
                )
            if disclosure_status:
                stmt = stmt.where(
                    VRFindingRecord.disclosure_status == disclosure_status,
                )
                count_stmt = count_stmt.where(
                    VRFindingRecord.disclosure_status == disclosure_status,
                )
            if crash_type:
                stmt = stmt.where(VRFindingRecord.crash_type == crash_type)
                count_stmt = count_stmt.where(
                    VRFindingRecord.crash_type == crash_type,
                )

            total = int((await uow.session.exec(count_stmt)).one())
            rows = (await uow.session.exec(
                stmt.order_by(VRFindingRecord.created_at.desc())
                .offset(offset).limit(limit),
            )).all()

            # D-37/D-29 -- one batch query resolves the latest workflow
            # state per finding on the page. Ordered ascending so the
            # dict-fold's "last wins" leaves the most recent transition
            # for every finding_id.
            page_ids = [r.id for r in rows]
            state_by_finding: dict[str, str] = {}
            if page_ids:
                from aila.storage.db_models import FindingWorkflowRecord
                wf_rows = (await uow.session.exec(
                    select(
                        FindingWorkflowRecord.finding_id,
                        FindingWorkflowRecord.current_state,
                    )
                    .where(FindingWorkflowRecord.finding_id.in_(page_ids))
                    .where(FindingWorkflowRecord.module_id == "vr")
                    .order_by(FindingWorkflowRecord.created_at.asc()),
                )).all()
                for wf in wf_rows:
                    fid = wf[0] if hasattr(wf, "__getitem__") else wf.finding_id
                    state = wf[1] if hasattr(wf, "__getitem__") else wf.current_state
                    state_by_finding[str(fid)] = state

        items = [
            _finding_from_record(
                r,
                workflow_state=state_by_finding.get(r.id, "new"),
            )
            for r in rows
        ]
        meta = PaginatedMeta(total=total, offset=offset, limit=limit).model_dump()
        return DataEnvelope(data=items, meta=meta)

    @router.get(
        "/findings/{finding_id}",
        response_model=DataEnvelope[VRFinding],
        summary="Get a single finding by id (project-agnostic, team-scoped).",
    )
    @limiter.limit("120/minute")
    async def get_finding_global(
        request: Request,
        finding_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[VRFinding]:
        """Project-agnostic finding fetch.

        The sibling project-scoped endpoint
        `GET /projects/{project_id}/findings/{finding_id}` keeps
        existing deep-link semantics; this endpoint is what the global
        Findings explorer routes click into so findings with a null
        project_id (stubs auto-created by the disclosure-from-
        investigation flow, or imports that didn't carry a project
        link) still open in the detail page. Tenancy: only the
        caller's team_id sees the row.
        """
        del request
        from .db_models import VRFindingRecord

        async with UnitOfWork() as uow:
            stmt = select(VRFindingRecord).where(
                VRFindingRecord.id == finding_id,
            )
            if auth.team_id is not None:
                stmt = stmt.where(VRFindingRecord.team_id == auth.team_id)
            row = (await uow.session.exec(stmt)).first()
            if row is None:
                raise HTTPException(
                    status_code=404,
                    detail=f"Finding {finding_id!r} not found.",
                )
        return DataEnvelope(data=_finding_from_record(row))

    @router.patch(
        "/findings/{finding_id}",
        response_model=DataEnvelope[VRFinding],
        summary="Enrich a finding's triage/classification fields.",
    )
    @limiter.limit("30/minute")
    async def update_finding_global(
        request: Request,
        finding_id: str,
        body: FindingUpdate,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRFinding]:
        """Enrich a finding in place (project-agnostic, team-scoped).

        Companion to the disclosure PATCH: that route advances the
        coordinated-disclosure lifecycle, this one fills the triage and
        classification fields (crash_type, vulnerable_function, cvss,
        cwe, cve, evidence refs) that a writer left NULL. Project-agnostic
        so stub findings with a null project_id can still be enriched.
        """
        del request
        from aila.platform.contracts import utc_now

        from .contracts.evidence_ref import EvidenceRefList
        from .db_models import VRFindingRecord

        async with UnitOfWork() as uow:
            stmt = select(VRFindingRecord).where(
                VRFindingRecord.id == finding_id,
            )
            if auth.team_id is not None:
                stmt = stmt.where(VRFindingRecord.team_id == auth.team_id)
            finding = (await uow.session.exec(stmt)).first()
            if finding is None:
                raise HTTPException(
                    status_code=404,
                    detail=f"Finding {finding_id!r} not found.",
                )

            if body.crash_type is not None:
                finding.crash_type = body.crash_type
            if body.vulnerable_function is not None:
                finding.vulnerable_function = body.vulnerable_function
            if body.cvss_score is not None:
                finding.cvss_score = body.cvss_score
            if body.cvss_vector is not None:
                finding.cvss_vector = body.cvss_vector
            if body.cwe_id is not None:
                finding.cwe_id = body.cwe_id
            if body.assigned_cve_id is not None:
                finding.assigned_cve_id = body.assigned_cve_id
            if body.evidence_refs is not None:
                finding.evidence_refs_json = EvidenceRefList.model_validate(
                    body.evidence_refs,
                ).model_dump_json()
            finding.updated_at = utc_now()
            uow.session.add(finding)
            await uow.session.commit()
            await uow.session.refresh(finding)

        return DataEnvelope(data=_finding_from_record(finding))

    @router.get(
        "/projects/{project_id}/findings",
        response_model=DataEnvelope[list[VRFinding]],
        summary="List findings for a VR project.",
    )
    @limiter.limit("60/minute")
    async def list_findings(
        request: Request,
        project_id: str,
        auth: AuthContext = Depends(require_auth),
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=50, ge=1, le=200),
    ) -> DataEnvelope[list[VRFinding]]:
        del request
        from .db_models import VRFindingRecord, VRProjectRecord

        async with UnitOfWork() as uow:
            project = (await uow.session.exec(
                select(VRProjectRecord).where(VRProjectRecord.id == project_id)
            )).first()
            if project is None:
                raise HTTPException(status_code=404, detail=f"VR project {project_id!r} not found.")
            _require_project_ownership(project, auth)

            total = int((await uow.session.exec(
                select(sa_func.count()).select_from(VRFindingRecord).where(
                    VRFindingRecord.project_id == project_id
                )
            )).one())

            rows = (await uow.session.exec(
                select(VRFindingRecord)
                .where(VRFindingRecord.project_id == project_id)
                .order_by(VRFindingRecord.created_at.desc())
                .offset(offset).limit(limit)
            )).all()

        items = [_finding_from_record(r) for r in rows]
        meta = PaginatedMeta(total=total, offset=offset, limit=limit).model_dump()
        return DataEnvelope(data=items, meta=meta)

    @router.get(
        "/projects/{project_id}/findings/{finding_id}",
        response_model=DataEnvelope[VRFinding],
        summary="Get a single VR finding.",
    )
    @limiter.limit("60/minute")
    async def get_finding(
        request: Request,
        project_id: str,
        finding_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[VRFinding]:
        del request
        from .db_models import VRFindingRecord, VRProjectRecord

        async with UnitOfWork() as uow:
            project = (await uow.session.exec(
                select(VRProjectRecord).where(VRProjectRecord.id == project_id)
            )).first()
            if project is None:
                raise HTTPException(status_code=404, detail=f"VR project {project_id!r} not found.")
            _require_project_ownership(project, auth)

            finding = (await uow.session.exec(
                select(VRFindingRecord).where(
                    VRFindingRecord.id == finding_id,
                    VRFindingRecord.project_id == project_id,
                )
            )).first()
            if finding is None:
                raise HTTPException(
                    status_code=404,
                    detail=f"Finding {finding_id!r} not found in project {project_id!r}.",
                )

        return DataEnvelope(data=_finding_from_record(finding))

    @router.patch(
        "/projects/{project_id}/findings/{finding_id}/disclosure",
        response_model=DataEnvelope[VRFinding],
        summary="Update a finding's coordinated-disclosure status.",
    )
    @limiter.limit("30/minute")
    async def update_disclosure(
        request: Request,
        project_id: str,
        finding_id: str,
        body: DisclosureUpdate,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRFinding]:
        del request
        from aila.platform.contracts import utc_now

        from .db_models import VRFindingRecord, VRProjectRecord

        async with UnitOfWork() as uow:
            project = (await uow.session.exec(
                select(VRProjectRecord).where(VRProjectRecord.id == project_id)
            )).first()
            if project is None:
                raise HTTPException(status_code=404, detail=f"VR project {project_id!r} not found.")
            _require_project_ownership(project, auth)

            finding = (await uow.session.exec(
                select(VRFindingRecord).where(
                    VRFindingRecord.id == finding_id,
                    VRFindingRecord.project_id == project_id,
                )
            )).first()
            if finding is None:
                raise HTTPException(
                    status_code=404,
                    detail=f"Finding {finding_id!r} not found in project {project_id!r}.",
                )

            new_status = body.disclosure_status
            previous_status = finding.disclosure_status
            finding.disclosure_status = new_status.value
            if body.vendor_contact is not None:
                finding.vendor_contact = body.vendor_contact
            if body.assigned_cve_id is not None:
                finding.assigned_cve_id = body.assigned_cve_id
            if body.patch_version is not None:
                finding.patch_version = body.patch_version
            # Stamp reported_at on first transition out of UNDISCLOSED so the
            # disclosure timeline reflects when the vendor was notified, not
            # when the row was updated.
            if (
                previous_status == DisclosureStatus.UNDISCLOSED.value
                and new_status != DisclosureStatus.UNDISCLOSED
                and finding.reported_at is None
            ):
                finding.reported_at = utc_now()
            finding.updated_at = utc_now()
            uow.session.add(finding)
            await uow.session.commit()
            await uow.session.refresh(finding)

        return DataEnvelope(data=_finding_from_record(finding))

    # ── Workspaces (D-49) ──────────────────────────────────────────────

    @router.post(
        "/workspaces",
        response_model=DataEnvelope[VRWorkspaceSummary],
        status_code=status.HTTP_201_CREATED,
        summary="Create a VR workspace (thematic project per D-49).",
    )
    @limiter.limit("30/minute")
    async def create_workspace(
        request: Request,
        body: VRWorkspaceCreate,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRWorkspaceSummary]:
        del request
        from .db_models import VRWorkspaceRecord

        async with UnitOfWork() as uow:
            existing = (await uow.session.exec(
                _team_filter(
                    select(VRWorkspaceRecord).where(VRWorkspaceRecord.slug == body.slug),
                    VRWorkspaceRecord, auth,
                )
            )).first()
            if existing is not None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Workspace slug {body.slug!r} already exists for this team.",
                )
            record = VRWorkspaceRecord(
                name=body.name,
                slug=body.slug,
                description=body.description,
                theme=body.theme.value,
                team_id=auth.team_id,
            )
            uow.session.add(record)
            await uow.session.commit()
            await uow.session.refresh(record)

        return DataEnvelope(data=_workspace_summary(record))

    @router.get(
        "/workspaces",
        response_model=DataEnvelope[list[VRWorkspaceSummary]],
        summary="List VR workspaces.",
    )
    @limiter.limit("60/minute")
    async def list_workspaces(
        request: Request,
        auth: AuthContext = Depends(require_auth),
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=50, ge=1, le=200),
    ) -> DataEnvelope[list[VRWorkspaceSummary]]:
        del request
        from .db_models import VRWorkspaceRecord

        async with UnitOfWork() as uow:
            count_stmt = _team_filter(
                select(sa_func.count()).select_from(VRWorkspaceRecord),
                VRWorkspaceRecord, auth,
            )
            total = (await uow.session.exec(count_stmt)).one()

            page_stmt = _team_filter(
                select(VRWorkspaceRecord), VRWorkspaceRecord, auth,
            ).order_by(
                VRWorkspaceRecord.created_at.desc()
            ).offset(offset).limit(limit)
            rows = (await uow.session.exec(page_stmt)).all()

            workspace_ids = [r.id for r in rows]
            target_counts, active_inv_counts = await _workspace_counts(
                uow, workspace_ids,
            )

        items = [
            _workspace_summary(
                r,
                target_count=target_counts.get(r.id, 0),
                active_investigation_count=active_inv_counts.get(r.id, 0),
            )
            for r in rows
        ]
        return DataEnvelope(
            data=items,
            meta=PaginatedMeta(total=int(total), offset=offset, limit=limit).model_dump(),
        )

    @router.get(
        "/workspaces/{workspace_id}",
        response_model=DataEnvelope[VRWorkspaceSummary],
        summary="Get one VR workspace by id (with live counts).",
    )
    @limiter.limit("120/minute")
    async def get_workspace(
        request: Request,
        workspace_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[VRWorkspaceSummary]:
        del request
        from .db_models import VRWorkspaceRecord

        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRWorkspaceRecord).where(VRWorkspaceRecord.id == workspace_id),
                    VRWorkspaceRecord, auth,
                )
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Workspace {workspace_id} not found.",
                )
            target_counts, active_inv_counts = await _workspace_counts(uow, [workspace_id])

        return DataEnvelope(data=_workspace_summary(
            row,
            target_count=target_counts.get(workspace_id, 0),
            active_investigation_count=active_inv_counts.get(workspace_id, 0),
        ))

    @router.patch(
        "/workspaces/{workspace_id}",
        response_model=DataEnvelope[VRWorkspaceSummary],
        summary="Partial update of workspace fields (name / description / theme / status).",
    )
    @limiter.limit("30/minute")
    async def patch_workspace(
        request: Request,
        workspace_id: str,
        body: VRWorkspacePatch,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRWorkspaceSummary]:
        del request
        from aila.platform.contracts import utc_now

        from .db_models import VRWorkspaceRecord

        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRWorkspaceRecord).where(VRWorkspaceRecord.id == workspace_id),
                    VRWorkspaceRecord, auth,
                )
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Workspace {workspace_id} not found.",
                )
            mutated = False
            if body.name is not None and body.name != row.name:
                row.name = body.name
                mutated = True
            if body.description is not None and body.description != (row.description or ""):
                row.description = body.description
                mutated = True
            if body.theme is not None and body.theme.value != row.theme:
                row.theme = body.theme.value
                mutated = True
            if body.status is not None and body.status.value != row.status:
                row.status = body.status.value
                mutated = True
            if mutated:
                row.updated_at = utc_now()
                uow.session.add(row)
                await uow.session.commit()
                await uow.session.refresh(row)

            target_counts, active_inv_counts = await _workspace_counts(uow, [workspace_id])

        return DataEnvelope(data=_workspace_summary(
            row,
            target_count=target_counts.get(workspace_id, 0),
            active_investigation_count=active_inv_counts.get(workspace_id, 0),
        ))

    @router.delete(
        "/workspaces/{workspace_id}",
        status_code=status.HTTP_204_NO_CONTENT,
        summary="Delete a workspace (refuses if any targets still belong to it).",
    )
    @limiter.limit("10/minute")
    async def delete_workspace(
        request: Request,
        workspace_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> Response:
        del request
        from .db_models import VRTargetRecord, VRWorkspaceRecord

        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRWorkspaceRecord).where(VRWorkspaceRecord.id == workspace_id),
                    VRWorkspaceRecord, auth,
                )
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Workspace {workspace_id} not found.",
                )
            target_count = (await uow.session.exec(
                select(sa_func.count())
                .select_from(VRTargetRecord)
                .where(VRTargetRecord.workspace_id == workspace_id),
            )).one()
            if int(target_count) > 0:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"Workspace {workspace_id} has {int(target_count)} target(s). "
                        "Move or delete them first."
                    ),
                )
            await uow.session.delete(row)
            await uow.session.commit()

        return Response(status_code=status.HTTP_204_NO_CONTENT)

    # ── Targets (D-50/D-51) ────────────────────────────────────────────

    @router.post(
        "/targets",
        response_model=DataEnvelope[VRTargetSummary],
        status_code=status.HTTP_201_CREATED,
        summary="Create a standalone VR target inside a workspace.",
    )
    @limiter.limit("30/minute")
    async def create_target(
        request: Request,
        body: VRTargetCreate,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRTargetSummary]:
        import json as _json

        from aila.api.deps import get_task_queue

        from .db_models import VRTargetRecord, VRWorkspaceRecord

        descriptor = body.descriptor
        if body.kind == TargetKind.SOURCE_REPO:
            try:
                descriptor = normalize_source_descriptor(descriptor)
            except ValueError as exc:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=str(exc),
                ) from exc

        root_icuhub_grant = await _root_icuhub_grant(
            auth,
            required=descriptor.get("source_type") == "icuhub",
        )
        if descriptor.get("source_type") == "icuhub":
            descriptor = await _validate_icuhub_source(auth, descriptor, root_icuhub_grant)
        async with UnitOfWork() as uow:
            workspace = (await uow.session.exec(
                _team_filter(
                    select(VRWorkspaceRecord).where(VRWorkspaceRecord.id == body.workspace_id),
                    VRWorkspaceRecord, auth,
                )
            )).first()
            if workspace is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Workspace {body.workspace_id} not found or not owned by your team.",
                )
            record = VRTargetRecord(
                workspace_id=body.workspace_id,
                team_id=auth.team_id,
                display_name=body.display_name,
                kind=body.kind.value,
                descriptor_json=_json.dumps(descriptor),
                primary_language=body.primary_language,
                secondary_languages_json=_json.dumps(list(body.secondary_languages)),
                tags_json=_json.dumps(
                    [{"tag": t, "source": "operator"} for t in body.tags],
                ),
                status="active",
                capability_profile_json="{}",
            )
            uow.session.add(record)
            await uow.session.commit()
            await uow.session.refresh(record)
            target_id = record.id

        if (
            body.kind == TargetKind.SOURCE_REPO
            and descriptor.get("source_type") == "pending"
        ):
            return DataEnvelope(
                data=_target_summary(record),
                meta={"status": "awaiting_source_archive"},
            )

        # Auto-enqueue backend ingestion (v0.4.5). Operator does not
        # have to click anything -- the dispatch starts immediately.
        try:
            from .workflow.task import run_target_analysis

            task_queue = get_task_queue("vr", request)
            await task_queue.submit(
                track="vr",
                fn=run_target_analysis,
                kwargs={"target_id": target_id},
                user_id=auth.user_id,
                group_id=auth.role,
                team_id=auth.team_id,
                icuhub_grant_id=root_icuhub_grant,
            )
        except (OSError, RuntimeError, HTTPException) as exc:
            # Don't fail the create -- operator can retry analyze
            # via POST /vr/targets/{id}/analyze. Persist the reason
            # on the row so the UI shows it.
            async with UnitOfWork() as uow:
                row = (await uow.session.exec(
                    select(VRTargetRecord).where(VRTargetRecord.id == target_id),
                )).first()
                if row is not None:
                    row.analysis_state = AnalysisState.FAILED.value
                    row.analysis_state_message = (
                        f"failed to enqueue ingestion: {exc}"
                    )
                    uow.session.add(row)
                    await uow.session.commit()

        return DataEnvelope(data=_target_summary(record))

    @router.get(
        "/targets",
        response_model=DataEnvelope[list[VRTargetSummary]],
        summary="List VR targets (filterable by workspace_id + kind + status).",
    )
    @limiter.limit("60/minute")
    async def list_targets(
        request: Request,
        auth: AuthContext = Depends(require_auth),
        workspace_id: str | None = Query(default=None),
        kind: str | None = Query(default=None),
        target_status: str | None = Query(default=None, alias="status"),
        q: str | None = Query(default=None, max_length=200),
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=50, ge=1, le=200),
    ) -> DataEnvelope[list[VRTargetSummary]]:
        del request
        from .db_models import VRTargetRecord

        async with UnitOfWork() as uow:
            base = _team_filter(select(VRTargetRecord), VRTargetRecord, auth)
            count_base = _team_filter(
                select(sa_func.count()).select_from(VRTargetRecord),
                VRTargetRecord, auth,
            )
            if workspace_id is not None:
                base = base.where(VRTargetRecord.workspace_id == workspace_id)
                count_base = count_base.where(VRTargetRecord.workspace_id == workspace_id)
            if kind is not None:
                base = base.where(VRTargetRecord.kind == kind)
                count_base = count_base.where(VRTargetRecord.kind == kind)
            if target_status is not None:
                base = base.where(VRTargetRecord.status == target_status)
                count_base = count_base.where(VRTargetRecord.status == target_status)
            if q is not None and (query := q.strip()):
                query_filter = sa_or(
                    VRTargetRecord.id == query,
                    sa_func.lower(VRTargetRecord.display_name).contains(
                        query.lower(), autoescape=True,
                    ),
                )
                base = base.where(query_filter)
                count_base = count_base.where(query_filter)

            total = (await uow.session.exec(count_base)).one()
            rows = (await uow.session.exec(
                base.order_by(VRTargetRecord.created_at.desc()).offset(offset).limit(limit)
            )).all()

        items = [_target_summary(r) for r in rows]
        return DataEnvelope(
            data=items,
            meta=PaginatedMeta(total=int(total), offset=offset, limit=limit).model_dump(),
        )

    @router.get(
        "/targets/{target_id}",
        response_model=DataEnvelope[dict],
        summary="Get one VR target including raw capability_profile_json.",
    )
    @limiter.limit("120/minute")
    async def get_target(
        request: Request,
        target_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[dict]:
        del request
        import json as _json

        from .db_models import VRTargetRecord

        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRTargetRecord).where(VRTargetRecord.id == target_id),
                    VRTargetRecord, auth,
                )
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Target {target_id} not found.",
                )

        summary = _target_summary(row)
        return DataEnvelope(data={
            **summary.model_dump(mode="json"),
            "capability_profile": _json.loads(row.capability_profile_json or "{}"),
            "descriptor": _json.loads(row.descriptor_json or "{}"),
        })

    @router.patch(
        "/targets/{target_id}",
        response_model=DataEnvelope[VRTargetSummary],
        summary="Partial update of mutable target fields.",
    )
    @limiter.limit("30/minute")
    async def patch_target(
        request: Request,
        target_id: str,
        body: VRTargetPatch,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRTargetSummary]:
        del request
        import json as _json

        from aila.platform.contracts import utc_now

        from .contracts.target import TargetTag, TargetTagSource
        from .db_models import VRTargetRecord

        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRTargetRecord).where(VRTargetRecord.id == target_id),
                    VRTargetRecord, auth,
                )
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Target {target_id} not found.",
                )
            mutated = False
            if body.display_name is not None and body.display_name != row.display_name:
                row.display_name = body.display_name
                mutated = True
            if body.primary_language is not None and body.primary_language != row.primary_language:
                row.primary_language = body.primary_language
                mutated = True
            if body.secondary_languages is not None:
                new_langs_json = _json.dumps(body.secondary_languages)
                if new_langs_json != (row.secondary_languages_json or "[]"):
                    row.secondary_languages_json = new_langs_json
                    mutated = True
            if body.status is not None and body.status.value != row.status:
                row.status = body.status.value
                mutated = True
            if body.tags is not None:
                # Replace operator-supplied tag set. System + pattern tags
                # are persisted in vr_target_tag_index separately.
                serialized = [
                    TargetTag(tag=t, source=TargetTagSource.OPERATOR).model_dump(mode="json")
                    for t in body.tags
                ]
                new_tags_json = _json.dumps(serialized)
                if new_tags_json != (row.tags_json or "[]"):
                    row.tags_json = new_tags_json
                    mutated = True
            if mutated:
                row.updated_at = utc_now()
                uow.session.add(row)
                await uow.session.commit()
                await uow.session.refresh(row)

        return DataEnvelope(data=_target_summary(row))

    @router.delete(
        "/targets/{target_id}",
        status_code=status.HTTP_204_NO_CONTENT,
        summary=(
            "Delete a target. Refuses with 409 if any investigations or "
            "findings reference it. Cascade-deletes stub/log dependents "
            "(vr_projects, vr_target_tag_index, vr_investigation_targets, "
            "mcp_call_log, vr_fuzz_campaign_proposals) in the same "
            "transaction so a stale operator-created project stub does not "
            "block the delete with an FK violation."
        ),
    )
    @limiter.limit("10/minute")
    async def delete_target(
        request: Request,
        target_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> Response:
        del request
        from .db_models import VRFindingRecord, VRInvestigationRecord, VRTargetRecord

        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRTargetRecord).where(VRTargetRecord.id == target_id),
                    VRTargetRecord, auth,
                )
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Target {target_id} not found.",
                )

            # Refuse on real content. A target with investigations or
            # findings is load-bearing; cascading those silently would
            # destroy evidence.
            inv_count = (await uow.session.exec(
                select(sa_func.count())
                .select_from(VRInvestigationRecord)
                .where(VRInvestigationRecord.target_id == target_id),
            )).one()
            if int(inv_count) > 0:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"Target {target_id} has {int(inv_count)} investigation(s). "
                        "Archive or delete them first."
                    ),
                )
            finding_count = (await uow.session.exec(
                select(sa_func.count())
                .select_from(VRFindingRecord)
                .where(VRFindingRecord.target_id == target_id),
            )).one()
            if int(finding_count) > 0:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"Target {target_id} has {int(finding_count)} finding(s). "
                        "Retract or move them before deleting the target."
                    ),
                )

            # Cascade stub + log dependents. None of these tables hold
            # evidence -- vr_projects is operator-created scaffolding,
            # vr_target_tag_index is denormalized tag lookup,
            # vr_investigation_targets is a join row (already guarded
            # by the inv_count check above), mcp_call_log is historical
            # audit trail keyed by target, and vr_fuzz_campaign_proposals
            # are auto-generated. Same transaction so partial failure
            # rolls back. Tables that don't exist on this deployment are
            # tolerated (the audit_log + fuzz tables are newer).
            for stub_table in (
                "vr_projects",
                "vr_target_tag_index",
                "vr_investigation_targets",
                "mcp_call_log",
                "vr_fuzz_campaign_proposals",
            ):
                try:
                    await uow.session.execute(
                        sa_text(f"DELETE FROM {stub_table} WHERE target_id = :tid"),
                        {"tid": target_id},
                    )
                except (SQLAlchemyError, OSError, RuntimeError) as exc:
                    # If a deployment lacks one of these tables, log + continue.
                    # The final target delete will surface any real FK still binding.
                    _log.warning(
                        "delete_target: cascade cleanup of %s skipped (%s: %s)",
                        stub_table, type(exc).__name__, str(exc)[:120],
                        exc_info=True,
                    )

            await uow.session.delete(row)
            await uow.session.commit()

        return Response(status_code=status.HTTP_204_NO_CONTENT)

    # ── Enrichment triggers (M3.T-3 + M3.T-4) ──────────────────────────

    @router.post(
        "/targets/{target_id}/rank",
        response_model=DataEnvelope[dict],
        status_code=status.HTTP_202_ACCEPTED,
        summary="Enqueue function ranking (M3.T-3) for one target.",
    )
    @limiter.limit("10/minute")
    async def enqueue_ranking(
        request: Request,
        target_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[dict]:
        from aila.api.deps import get_task_queue

        from .db_models import VRTargetRecord
        from .enrichment.workers import run_function_ranking

        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRTargetRecord).where(VRTargetRecord.id == target_id),
                    VRTargetRecord, auth,
                )
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Target {target_id} not found.",
                )

        task_queue = get_task_queue("vr", request)
        handle = await task_queue.submit(
            track="vr",
            fn=run_function_ranking,
            kwargs={"target_id": target_id},
            user_id=auth.user_id,
            group_id=auth.role,
            team_id=auth.team_id,
            icuhub_grant_id=await _root_icuhub_grant(auth),
        )
        return DataEnvelope(data={"task_id": handle.task_id, "target_id": target_id})

    @router.post(
        "/targets/{target_id}/analyze",
        response_model=DataEnvelope[dict],
        status_code=status.HTTP_202_ACCEPTED,
        summary=(
            "Re-run the backend ingestion pipeline for a target. "
            "Idempotent -- also runs automatically on target create."
        ),
    )
    @limiter.limit("10/minute")
    async def enqueue_analyze(
        request: Request,
        target_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[dict]:
        from aila.api.deps import get_task_queue

        from .db_models import VRTargetRecord
        from .workflow.task import run_target_analysis

        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRTargetRecord).where(VRTargetRecord.id == target_id),
                    VRTargetRecord, auth,
                ),
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Target {target_id} not found.",
                )

        task_queue = get_task_queue("vr", request)
        handle = await task_queue.submit(
            track="vr",
            fn=run_target_analysis,
            kwargs={"target_id": target_id},
            user_id=auth.user_id,
            group_id=auth.role,
            team_id=auth.team_id,
            icuhub_grant_id=await _root_icuhub_grant(auth),
        )
        return DataEnvelope(data={"task_id": handle.task_id, "target_id": target_id})

    @router.post(
        "/targets/{target_id}/resume-analysis",
        response_model=DataEnvelope[dict],
        status_code=status.HTTP_202_ACCEPTED,
        summary=(
            "Resume target analysis from the last completed stage. "
            "Resets any FAILED stages back to PENDING and re-enqueues "
            "the full ingest → profile → ranking pipeline. Stages "
            "already DONE are skipped (idempotent -- StageTracker)."
        ),
    )
    @limiter.limit("10/minute")
    async def resume_target_analysis(
        request: Request,
        target_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[dict]:
        import json as _json

        from aila.api.deps import get_task_queue
        from aila.modules.vr.services.stage_tracker import (
            parse_stages,
            save_target_stages,
        )
        from aila.platform.contracts.target_stages import StageState

        from ._task_queue import enqueue_downstream_target_stages
        from .db_models import VRTargetRecord
        from .workflow.task import run_target_analysis

        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRTargetRecord).where(VRTargetRecord.id == target_id),
                    VRTargetRecord, auth,
                ),
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Target {target_id} not found.",
                )

        # Reset FAILED stages to PENDING so the next analyze run picks
        # them up. DONE stages stay DONE (idempotent skip in tracker).
        # RUNNING stages stay RUNNING -- the reaper will fail them on
        # timeout if they're actually dead.
        stages = parse_stages(row.analysis_stages_json)
        reset_count = 0
        for stage_name, status_obj in stages.all_stages():
            if status_obj.state == StageState.FAILED:
                status_obj.state = StageState.PENDING
                status_obj.error = None
                status_obj.started_at = None
                status_obj.completed_at = None
                # Keep attempts counter -- operator visibility into retry depth.
                stages.set(stage_name, status_obj)
                reset_count += 1

        from aila.platform.services.audit import record_audit_event

        def _record_resume_audit(session: Any) -> None:
            record_audit_event(
                session,
                run_id=target_id,
                stage="vr",
                action="target_analysis_resumed",
                target=f"target:{target_id}",
                user_id=auth.user_id,
                team_id=auth.team_id,
                details={
                    "target_id": target_id,
                    "stages_reset": reset_count,
                },
            )

        await save_target_stages(
            target_id, stages, before_commit=_record_resume_audit,
        )

        # Fan out enrichment. CAPABILITY_PROFILE + FUNCTION_RANKING both
        # depend on INGESTION (need handles/index_id) and are now sequenced
        # inside the ``run_target_enrichment`` orchestrator (M3.T-4). If
        # ingestion is not yet DONE we enqueue ingestion alone; the worker's
        # run_target_analysis auto-chains the orchestrator when it finishes
        # (see _task_queue.enqueue_downstream_target_stages, also invoked
        # from the end of that task). When ingestion is already DONE we skip
        # straight to enqueuing the orchestrator from here so the operator
        # gets immediate progress and skips the ingestion no-op cycle.
        task_queue = get_task_queue("vr", request)
        enqueued: list[dict[str, str]] = []
        ingestion_state = stages.ingestion.state
        if ingestion_state != StageState.DONE:
            handle = await task_queue.submit(
                track="vr",
                fn=run_target_analysis,
                kwargs={"target_id": target_id},
                user_id=auth.user_id,
                group_id=auth.role,
                team_id=auth.team_id,
                icuhub_grant_id=await _root_icuhub_grant(auth),
            )
            enqueued.append({"stage": "ingestion", "task_id": handle.task_id})
        else:
            enqueued.extend(await enqueue_downstream_target_stages(
                target_id,
                task_queue,
                user_id=auth.user_id,
                group_id=auth.role,
                team_id=auth.team_id,
                icuhub_grant_id=await _root_icuhub_grant(auth),
            ))

        # Back-compat: keep ``task_id`` at the top of the payload pointing
        # at the first enqueued task so existing UI/CLI that reads it
        # doesn't break. Empty enqueue list means everything was DONE.
        first_task = enqueued[0]["task_id"] if enqueued else None
        return DataEnvelope(data={
            "task_id": first_task,
            "target_id": target_id,
            "stages_reset": reset_count,
            "enqueued": enqueued,
            "stages": _json.loads(stages.model_dump_json()),
        })

    @router.post(
        "/targets/{target_id}/refresh-source",
        response_model=DataEnvelope[dict],
        status_code=status.HTTP_200_OK,
        summary=(
            "Re-run a target's ingestion. Git-backed kinds "
            "(source_repo / patch_diff / cve) hit audit-mcp's "
            "refresh_index -- idempotent when upstream did not "
            "move (returns status=current). android_apk targets "
            "reset every applicable APK stage to PENDING and "
            "re-enqueue the staged-analysis worker (returns "
            "status=rebuilding)."
        ),
    )
    @limiter.limit("10/minute")
    async def refresh_target_source(
        request: Request,
        target_id: str,
        force: bool = False,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[dict]:
        """Refresh a single target's ingestion artifacts.

        Git-backed kinds (source_repo / patch_diff / cve) must
        already carry an ``audit_mcp_index_id`` handle (i.e.
        INGESTION has completed at least once). Calling refresh
        on a never-indexed target returns 409 with a hint to run
        analysis first.

        For ``kind=android_apk`` targets the call resets every
        applicable APK stage (APK_DECODE / JADX_DECOMPILE /
        INDEX_DECOMPILED / STATIC_SUMMARY) back to
        PENDING -- leaving any stage currently RUNNING untouched so
        the reaper owns it -- and re-enqueues
        ``run_target_analysis`` on the vr worker queue. The
        response carries ``status="rebuilding"`` with the count of
        stages reset and the new task_id.
        """
        import json as _json

        from .db_models import VRTargetRecord
        from .services.mcp_registry import McpRegistryService

        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRTargetRecord).where(VRTargetRecord.id == target_id),
                    VRTargetRecord, auth,
                ),
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Target {target_id} not found.",
                )
            try:
                handles = _json.loads(row.mcp_handles_json or "{}")
            except (ValueError, TypeError):
                handles = {}
            try:
                descriptor = _json.loads(row.descriptor_json or "{}")
            except (ValueError, TypeError):
                descriptor = {}
            index_id = (handles.get("audit_mcp_index_id") or "").strip()
            display_name = row.display_name
            kind_str = row.kind
            analysis_stages_json = row.analysis_stages_json

        # Android APK targets follow a different ingestion path (no
        # audit-mcp refresh_index involved). Reset every applicable
        # APK stage back to PENDING -- leaving RUNNING stages alone so
        # we don't race a live worker -- and re-enqueue
        # ``run_target_analysis`` on the vr worker queue.
        if kind_str == TargetKind.ANDROID_APK.value:
            from aila.api.deps import get_task_queue
            from aila.modules.vr.services.stage_tracker import (
                parse_stages,
                save_target_stages,
            )
            from aila.platform.contracts.target_stages import StageName, StageState

            from .workflow.task import run_target_analysis

            stages = parse_stages(analysis_stages_json)
            android_stage_names = (
                StageName.APK_DECODE,
                StageName.JADX_DECOMPILE,
                StageName.INDEX_DECOMPILED,
                StageName.STATIC_SUMMARY,
            )
            reset_count = 0
            for stage_name in android_stage_names:
                status_obj = stages.get(stage_name)
                if status_obj.state == StageState.RUNNING:
                    continue
                status_obj.state = StageState.PENDING
                status_obj.error = None
                status_obj.started_at = None
                status_obj.completed_at = None
                stages.set(stage_name, status_obj)
                reset_count += 1
            await save_target_stages(target_id, stages)

            task_queue = get_task_queue("vr", request)
            handle = await task_queue.submit(
                track="vr",
                fn=run_target_analysis,
                kwargs={"target_id": target_id},
                user_id=auth.user_id,
                group_id=auth.role,
                team_id=auth.team_id,
                icuhub_grant_id=await _root_icuhub_grant(auth),
            )
            apk_path = descriptor.get("apk_path")
            root_path = (
                apk_path
                if isinstance(apk_path, str) and apk_path
                else None
            )
            return DataEnvelope(data={
                "target_id": target_id,
                "display_name": display_name,
                "status": "rebuilding",
                "old_sha": None,
                "new_sha": None,
                "index_id": "",
                "forced": bool(force),
                "root_path": root_path,
                "stages_reset": reset_count,
                "task_id": handle.task_id,
            })
        if not index_id:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=(
                    f"Target {display_name!r} has no audit-mcp index "
                    "yet -- run analysis (POST /targets/{id}/analyze or "
                    "resume-analysis) before refreshing."
                ),
            )

        registry_svc = McpRegistryService()
        # _spec/_resolved_url are underscore-prefixed by convention but
        # called directly here to resolve the operator-set audit_mcp
        # base_url (env -> ConfigRegistry -> catalog -> default) for the
        # SSRF-guarded refresh POST below. They back no HTTP route.
        spec = registry_svc._spec("audit_mcp")
        if spec is None:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="audit_mcp not registered in MCP_SERVERS catalog.",
            )
        base_url, _src = await registry_svc._resolved_url(spec)

        # #181: route the refresh through the platform-guarded async client
        # so the operator-set base_url is re-validated against the SSRF
        # egress policy before the POST opens a socket.
        from aila.config import get_settings as _get_settings
        from aila.platform.config import (
            build_platform_settings as _build_platform_settings,
        )
        try:
            async with build_async_http_client(
                _build_platform_settings(_get_settings()),
                timeout=120.0,
                allow_endpoints=endpoint_of(base_url),
            ) as client:
                resp = await client.post(
                    f"{base_url}/tools/refresh_index",
                    json={"index_id": index_id, "force": bool(force)},
                )
        except SSRFBlockedError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"audit-mcp base_url refused by egress policy: {exc}",
            ) from exc
        except (httpx.ConnectError, httpx.TimeoutException) as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=f"audit-mcp at {base_url} unreachable: {exc}",
            ) from exc
        try:
            mcp_result = resp.json()
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"audit-mcp returned non-JSON: {resp.text[:200]}",
            ) from exc
        if resp.status_code >= 400 or mcp_result.get("status") == "error":
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=(
                    f"audit-mcp refresh_index failed: "
                    f"{mcp_result.get('error', resp.text[:200])}"
                ),
            )

        # If audit-mcp re-keyed the index (drop + start_index can yield a
        # new id when the deterministic path-based key changes), persist
        # the new handle so subsequent calls find it.
        new_index_id = mcp_result.get("index_id")
        if new_index_id and new_index_id != index_id:
            async with UnitOfWork() as uow:
                refreshed_row = (await uow.session.exec(
                    _team_filter(
                        select(VRTargetRecord).where(VRTargetRecord.id == target_id),
                        VRTargetRecord, auth,
                    ),
                )).first()
                if refreshed_row is not None:
                    try:
                        h = _json.loads(refreshed_row.mcp_handles_json or "{}")
                    except (ValueError, TypeError):
                        h = {}
                    h["audit_mcp_index_id"] = new_index_id
                    refreshed_row.mcp_handles_json = _json.dumps(h)
                    uow.session.add(refreshed_row)
                    await uow.commit()

        return DataEnvelope(data={
            "target_id": target_id,
            "display_name": display_name,
            "status": mcp_result.get("status", "unknown"),
            "old_sha": mcp_result.get("old_sha"),
            "new_sha": mcp_result.get("new_sha") or mcp_result.get("sha"),
            "index_id": new_index_id or index_id,
            "forced": bool(force),
            "root_path": mcp_result.get("root_path"),
        })

    @router.post(
        "/targets/{target_id}/upload",
        response_model=DataEnvelope[dict],
        status_code=status.HTTP_202_ACCEPTED,
        summary=(
            "Upload a binary artifact or a source_repo archive (.zip, "
            ".tar, .tar.gz, .tgz). Archives are validated and extracted "
            "into a new shared source generation before analysis is scheduled."
        ),
    )
    @limiter.limit("10/minute")
    async def upload_target_artifact(
        request: Request,
        target_id: str,
        file: UploadFile = File(...),
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[dict]:
        from aila.api.deps import get_task_queue

        from .db_models import VRTargetRecord
        from .workflow.task import run_target_analysis

        # 1) Resolve target + verify kind is uploadable.
        # android_apk is NOT in this set -- it has its dedicated multipart
        # endpoint POST /vr/targets/upload-apk that runs the four-stage
        # ingestion pipeline. This legacy upload path handles raw binary
        # kinds only.
        upload_kinds = {
            "native_binary", "kernel_image", "kernel_module",
            "hypervisor_image", "ipa", "jar", "dotnet_assembly",
            TargetKind.SOURCE_REPO.value,
        }
        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRTargetRecord).where(VRTargetRecord.id == target_id),
                    VRTargetRecord, auth,
                ),
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Target {target_id} not found.",
                )
            if row.kind not in upload_kinds:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Target kind {row.kind!r} does not accept uploads.",
                )
            is_source_archive = row.kind == TargetKind.SOURCE_REPO.value

        # 2) Buffer + stage the bytes on the LOCAL disk. REA opens targets
        #    by absolute local path, so unlike the retired HTTP-bridge flow
        #    the uploaded artifact must exist where the REA child runs.
        #    #57: buffer through the bounded reader so a chunked upload
        #    without Content-Length cannot OOM the worker.
        if not file.filename:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="file.filename is required.",
            )
        import hashlib as _hashlib
        import shutil
        from pathlib import Path
        from uuid import uuid4

        from aila.api.uploads import read_upload_bounded
        from aila.platform.services.source_archive import (
            SourceArchiveError,
            extract_source_archive,
            is_supported_source_archive,
        )

        from .services.target_staging import VR_UPLOAD_STAGING

        if is_source_archive and not is_supported_source_archive(file.filename):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="source_repo uploads must be a .zip, .tar.gz, .tgz, or .tar archive.",
            )

        upload_cap = await _cfg.get_int("upload_max_bytes")
        contents = await read_upload_bounded(file, upload_cap)
        upload_sha256 = _hashlib.sha256(contents).hexdigest()
        staged_path: Path
        source_staging_root: Path | None = None
        candidate_dir: Path | None = None
        candidate_extraction: Path | None = None
        source_relative_root = Path()
        if is_source_archive:
            configured_root = (await _cfg.get_str("source_staging_dir")).strip()
            if not configured_root:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="vr.source_staging_dir is not configured.",
                )
            source_staging_root = Path(configured_root).expanduser()
            candidate_dir = source_staging_root / target_id / f".upload-{uuid4().hex}"
            candidate_extraction = candidate_dir / "src"
            staged_path = candidate_dir / Path(file.filename).name
        else:
            staging_dir = VR_UPLOAD_STAGING / target_id
            staged_path = staging_dir / Path(file.filename).name

        try:
            staged_path.parent.mkdir(parents=True, exist_ok=True)
            await run_blocking_io(staged_path.write_bytes, contents)
            if is_source_archive:
                if candidate_extraction is None:
                    raise RuntimeError("source archive extraction path was not initialized")
                extracted_root = await run_blocking_io(
                    extract_source_archive,
                    staged_path,
                    candidate_extraction,
                    max_uncompressed_bytes=await _cfg.get_int(
                        "source_archive_max_uncompressed_bytes",
                    ),
                    max_members=await _cfg.get_int("source_archive_max_members"),
                )
                source_relative_root = extracted_root.relative_to(candidate_extraction)
        except SourceArchiveError as exc:
            if candidate_dir is not None:
                shutil.rmtree(candidate_dir, ignore_errors=True)
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(exc),
            ) from exc
        except OSError as exc:
            if candidate_dir is not None:
                shutil.rmtree(candidate_dir, ignore_errors=True)
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Failed to stage upload on local disk: {exc}",
            ) from exc

        # 3) Atomically publish the new source generation and its provenance.
        import json as _json

        from aila.platform.contracts.target_stages import StageState
        from aila.platform.services.stage_tracker import _apply_stages_to_row

        from .services.stage_tracker import parse_stages
        from .services.target_analysis import source_transition_handles

        active_source_ingestion = False
        source_generation: int | None = None
        final_generation_dir: Path | None = None
        source_published = False
        try:
            async with UnitOfWork() as uow:
                row = (await uow.session.exec(
                    _team_filter(
                        select(VRTargetRecord).where(VRTargetRecord.id == target_id),
                        VRTargetRecord,
                        auth,
                    ).with_for_update(),
                )).first()
                if row is None:
                    raise HTTPException(
                        status_code=status.HTTP_404_NOT_FOUND,
                        detail=f"Target {target_id} vanished mid-upload.",
                    )

                if is_source_archive:
                    if source_staging_root is None:
                        raise RuntimeError("source archive staging root was not initialized")
                    if candidate_extraction is None:
                        raise RuntimeError("source archive extraction path was not initialized")
                    current_descriptor = _json.loads(row.descriptor_json or "{}")
                    if not isinstance(current_descriptor, dict):
                        raise ValueError("target descriptor_json must contain an object")
                    source_generation = (
                        source_descriptor_generation(current_descriptor) + 1
                    )
                    final_generation_dir = (
                        source_staging_root / target_id / str(source_generation)
                    )
                    while final_generation_dir.exists():
                        source_generation += 1
                        final_generation_dir = (
                            source_staging_root / target_id / str(source_generation)
                        )
                    final_extraction = final_generation_dir / "src"
                    source_root = final_extraction / source_relative_root
                    descriptor = normalize_source_descriptor(
                        current_descriptor,
                        source_type="archive",
                        generation=source_generation,
                        server_transition=True,
                        archive={
                            "source_archive_name": Path(file.filename).name,
                            "source_archive_sha256": upload_sha256,
                            "source_archive_size_bytes": len(contents),
                            "source_path": str(source_root),
                        },
                    )
                    handles = source_transition_handles(descriptor)

                    stages = parse_stages(row.analysis_stages_json)
                    active_source_ingestion = (
                        stages.ingestion.state == StageState.RUNNING
                    )
                    for stage_name, status_obj in stages.all_stages():
                        if status_obj.state == StageState.RUNNING:
                            continue
                        status_obj.state = StageState.PENDING
                        status_obj.error = None
                        status_obj.started_at = None
                        status_obj.completed_at = None
                        stages.set(stage_name, status_obj)
                    if not any(
                        status_obj.state == StageState.RUNNING
                        for _stage_name, status_obj in stages.all_stages()
                    ):
                        row.analysis_started_at = None
                    row.analysis_completed_at = None
                    row.descriptor_json = _json.dumps(descriptor)
                    _apply_stages_to_row(
                        row,
                        stages,
                        {"mcp_handles_json": _json.dumps(handles)},
                    )

                    final_generation_dir.parent.mkdir(parents=True, exist_ok=True)
                    final_generation_dir.mkdir(exist_ok=False)
                    await run_blocking_io(
                        candidate_extraction.rename,
                        final_extraction,
                    )
                else:
                    handles = _json.loads(row.mcp_handles_json or "{}")
                    handles.update({
                        "target_path": str(staged_path),
                        "uploaded_filename": file.filename,
                        "uploaded_sha256": upload_sha256,
                    })
                    row.mcp_handles_json = _json.dumps(handles)
                    from .services.stage_tracker import (
                        load_target_stages,
                        save_target_stages,
                    )

                    stages = await load_target_stages(target_id)
                    for stage_name, status_obj in stages.all_stages():
                        if status_obj.state == StageState.RUNNING:
                            continue
                        status_obj.state = StageState.PENDING
                        status_obj.error = None
                        status_obj.started_at = None
                        status_obj.completed_at = None
                        stages.set(stage_name, status_obj)
                    await save_target_stages(target_id, stages)

                uow.session.add(row)
                await uow.session.commit()
                source_published = True
        except SQLAlchemyError as exc:
            if not is_source_archive:
                raise
            if not source_published and final_generation_dir is not None:
                shutil.rmtree(final_generation_dir, ignore_errors=True)
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Source archive was not published; retry the upload.",
            ) from exc
        except (OSError, ValueError) as exc:
            if is_source_archive:
                if not source_published and final_generation_dir is not None:
                    shutil.rmtree(final_generation_dir, ignore_errors=True)
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Failed to publish source archive: {exc}",
                ) from exc
            raise
        finally:
            if candidate_dir is not None and candidate_dir.exists():
                shutil.rmtree(candidate_dir, ignore_errors=True)

        task_id: str | None = None
        follow_up: str | None = None
        if active_source_ingestion:
            # The active worker checks the generation after ingestion and after
            # stage commit. It resets stale state and submits the latest source.
            follow_up = "after_active_ingestion"
        else:
            try:
                task_queue = get_task_queue("vr", request)
                handle = await task_queue.submit(
                    track="vr",
                    fn=run_target_analysis,
                    kwargs={"target_id": target_id},
                    user_id=auth.user_id,
                    group_id=auth.role,
                    team_id=auth.team_id,
                    icuhub_grant_id=await _root_icuhub_grant(auth),
                )
            except (OSError, RuntimeError, HTTPException, SQLAlchemyError) as exc:
                async with UnitOfWork() as uow:
                    failed_row = (await uow.session.exec(
                        _team_filter(
                            select(VRTargetRecord).where(VRTargetRecord.id == target_id),
                            VRTargetRecord,
                            auth,
                        ),
                    )).first()
                    if failed_row is not None:
                        failed_row.analysis_state = AnalysisState.FAILED.value
                        failed_row.analysis_state_message = (
                            "Source generation was published, but ingestion dispatch failed; "
                            "retry the upload or resume analysis."
                        )
                        uow.session.add(failed_row)
                        await uow.session.commit()
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail={
                        "message": "Upload was published, but ingestion dispatch failed.",
                        "target_id": target_id,
                        "source_generation": source_generation,
                        "retry": "Retry this target's upload or resume analysis.",
                    },
                ) from exc
            task_id = handle.task_id
        return DataEnvelope(
            data={
                "task_id": task_id,
                "target_id": target_id,
                "uploaded_filename": file.filename,
                "source_generation": source_generation,
                "follow_up": follow_up,
            },
        )

    @router.post(
        "/targets/upload-apk",
        response_model=DataEnvelope[dict],
        status_code=status.HTTP_201_CREATED,
        summary=(
            "Upload an Android APK and create a new android_apk target. "
            "Streams the bytes to the android-mcp uploads directory "
            "(`~/.android-mcp/uploads/<team_id>/<sha>.apk`, override via "
            "`ANDROID_MCP_UPLOAD_DIR`), creates a VRTargetRecord with "
            "kind=android_apk and an apk_path descriptor, and auto-enqueues "
            "the APK_DECODE / JADX_DECOMPILE / INDEX_DECOMPILED / "
            "STATIC_SUMMARY ingestion stages."
        ),
    )
    @limiter.limit("10/minute")
    async def upload_apk_target(
        request: Request,
        workspace_id: str = Form(..., min_length=1, max_length=64),
        display_name: str = Form(..., min_length=1, max_length=255),
        file: UploadFile = File(...),
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[dict]:
        """Upload an APK as a new ``android_apk`` target (PRD §C-19).

        The endpoint is content-addressed: two uploads with identical
        SHA-256 share the on-disk APK file but still create distinct
        target rows (each row carries its own descriptor + lifecycle).
        ``ANDROID_MCP_UPLOAD_DIR`` overrides the default
        ``~/.android-mcp/uploads`` root so the operator can stage uploads
        on a different volume without symlink tricks.

        Per-stage ingestion (APK_DECODE / JADX_DECOMPILE / INDEX_DECOMPILED
        / STATIC_SUMMARY) is dispatched via
        ``run_target_analysis``; ``TargetAnalysisService.analyze()`` routes
        ``android_apk`` through ``_analyze_android_apk`` so each stage runs
        under its own ``StageTracker`` and persists handles in
        ``mcp_handles_json``.
        """
        import hashlib
        import json as _json
        import os
        import tempfile
        from pathlib import Path

        from aila.api.deps import get_task_queue

        from .db_models import VRTargetRecord, VRWorkspaceRecord

        # 1) Validate workspace ownership before touching disk.
        async with UnitOfWork() as uow:
            workspace = (await uow.session.exec(
                _team_filter(
                    select(VRWorkspaceRecord).where(VRWorkspaceRecord.id == workspace_id),
                    VRWorkspaceRecord, auth,
                ),
            )).first()
            if workspace is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=(
                        f"Workspace {workspace_id} not found or not "
                        "owned by your team."
                    ),
                )

        if not file.filename:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="file.filename is required.",
            )
        if not file.filename.lower().endswith(".apk"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Expected an .apk file extension.",
            )

        # 2) Resolve the upload root + per-team subdir. With admin auth
        #    (TEAM-06 god-tier) team_id is None; those uploads land
        #    under a "shared" subdir to avoid clashing with team data.
        # fix #132 -- ConfigRegistry-backed knob (env
        # ``AILA_VR_ANDROID_MCP_UPLOAD_DIR``, DB overridable via
        # ``PUT /config/vr/android_mcp_upload_dir``).
        upload_root_cfg = str(_shared_registry().get_sync(
            "vr", "android_mcp_upload_dir",
        ) or "").strip()
        upload_root = (
            Path(upload_root_cfg)
            if upload_root_cfg
            else Path.home() / ".android-mcp" / "uploads"
        )
        team_subdir = auth.team_id or "shared"
        team_dir = upload_root / team_subdir
        try:
            team_dir.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Failed to create upload directory {team_dir}: {exc}",
            ) from exc

        # 3) Stream to a temp file in the same directory and hash on the
        #    fly. Atomic rename only after we know the digest -- keeps
        #    half-written partials out of the SHA-named slot.
        #
        #    #57: iter_upload_bounded caps the total bytes drained from
        #    the multipart body and raises HTTP 413 mid-stream if the
        #    client tries to push past the configured cap. This closes
        #    the chunked-without-Content-Length hole that the global
        #    _reject_oversized_requests middleware misses. The
        #    partially-written temp file is unlinked in the except
        #    branches below so a rejected upload leaves no residue.
        from aila.api.uploads import iter_upload_bounded
        upload_cap = await _cfg.get_int("upload_max_bytes")
        sha256 = hashlib.sha256()
        fd, tmp_str = tempfile.mkstemp(
            prefix=".upload-", suffix=".apk.partial", dir=str(team_dir),
        )
        tmp_path = Path(tmp_str)
        bytes_written = 0
        try:
            with os.fdopen(fd, "wb") as out:
                async for chunk in iter_upload_bounded(
                    file, upload_cap, chunk_size=1 << 20,
                ):
                    sha256.update(chunk)
                    out.write(chunk)
                    bytes_written += len(chunk)
        except HTTPException:
            # 413 from the bounded iterator: drop the partial and
            # re-raise so FastAPI turns it into the 413 response the
            # client sees.
            tmp_path.unlink(missing_ok=True)
            raise
        except OSError as exc:
            tmp_path.unlink(missing_ok=True)
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Failed to persist APK upload: {exc}",
            ) from exc

        if bytes_written == 0:
            tmp_path.unlink(missing_ok=True)
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Empty APK upload.",
            )

        digest = sha256.hexdigest()
        apk_path = team_dir / f"{digest}.apk"
        if apk_path.exists():
            # Same content already on disk -- discard the duplicate copy.
            tmp_path.unlink(missing_ok=True)
        else:
            try:
                tmp_path.replace(apk_path)
            except OSError as exc:
                tmp_path.unlink(missing_ok=True)
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail=f"Failed to finalize APK upload at {apk_path}: {exc}",
                ) from exc

        # 4) Create the target row. descriptor.apk_path matches the key
        #    used by the existing `apk` (IDA) kind so the C-20 staged
        #    ingestion can resolve the path with the same lookup.
        descriptor = {
            "apk_path": str(apk_path.resolve()),
            "uploaded_filename": file.filename,
            "uploaded_sha256": digest,
        }
        async with UnitOfWork() as uow:
            record = VRTargetRecord(
                workspace_id=workspace_id,
                team_id=auth.team_id,
                display_name=display_name,
                kind=TargetKind.ANDROID_APK.value,
                descriptor_json=_json.dumps(descriptor),
                primary_language=None,
                secondary_languages_json="[]",
                tags_json="[]",
                status="active",
                capability_profile_json="{}",
            )
            uow.session.add(record)
            await uow.session.commit()
            await uow.session.refresh(record)
            target_id = record.id

        # 5) Enqueue ingestion. Mirrors create_target's "fire-and-fall-
        #    back" pattern: if the queue isn't reachable, persist the
        #    failure on the row so the operator can retry via
        #    POST /vr/targets/{id}/analyze without a 500.
        enqueue_error: str | None = None
        try:
            from .workflow.task import run_target_analysis

            task_queue = get_task_queue("vr", request)
            await task_queue.submit(
                track="vr",
                fn=run_target_analysis,
                kwargs={"target_id": target_id},
                user_id=auth.user_id,
                group_id=auth.role,
                team_id=auth.team_id,
                icuhub_grant_id=await _root_icuhub_grant(auth),
            )
        except (OSError, RuntimeError, HTTPException) as exc:
            enqueue_error = f"failed to enqueue ingestion: {exc}"
            async with UnitOfWork() as uow:
                row = (await uow.session.exec(
                    select(VRTargetRecord).where(VRTargetRecord.id == target_id),
                )).first()
                if row is not None:
                    row.analysis_state = AnalysisState.FAILED.value
                    row.analysis_state_message = enqueue_error
                    uow.session.add(row)
                    await uow.session.commit()

        return DataEnvelope(
            data={
                "target_id": target_id,
                "uploaded_filename": file.filename,
                "uploaded_sha256": digest,
                "apk_path": str(apk_path.resolve()),
                "bytes_written": bytes_written,
                "enqueue_error": enqueue_error,
            },
        )

    @router.post(
        "/targets/{target_id}/masvs-audit",
        response_model=DataEnvelope[MasvsAuditDispatchResponse],
        status_code=status.HTTP_201_CREATED,
        summary=(
            "Dispatch an OWASP MASVS audit against an android_apk target. "
            "Creates one parent VRInvestigation (kind=masvs_audit) + one "
            "child VRInvestigation per L1 control (kind=audit, "
            "parent_investigation_id pointing at the parent). Each child "
            "carries a verification prompt built from the catalog entry "
            "plus the parent target's apk_overview, and is submitted to "
            "the vr ARQ queue via the existing run_vr_investigate task "
            "(D-2). Per-child submit failures land in enqueue_errors so "
            "a transient queue outage on one child does not roll back "
            "the parent + sibling rows."
        ),
    )
    @limiter.limit("6/minute")
    async def dispatch_masvs_audit(
        request: Request,
        target_id: str,
        response: Response,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[MasvsAuditDispatchResponse]:
        """Fan one MASVS audit out into per-control child investigations.

        Refuses with 409 when the target is not an ``android_apk`` or
        when ``STATIC_SUMMARY`` has not yet populated
        ``apk_overview.static_summary`` -- the per-control prompt builder
        needs at least the package name / version / decompiled-index id
        cells for a useful scout brief.

        Per-child ARQ submission (D-2) runs in a best-effort loop after
        the parent + children commit: each child id either lands in the
        ``vr`` queue via ``run_vr_investigate`` or surfaces in the
        response's ``enqueue_errors`` map. Partial failures do NOT roll
        back the records -- the operator can retry an individual child
        via ``POST /vr/investigations/{id}/re-enqueue``.

        Idempotency (D-3): when the target already has an active MASVS
        audit parent (``kind=masvs_audit``, status in CREATED / RUNNING /
        PAUSED) whose catalog version matches the current
        :data:`aila.modules.vr.masvs.CATALOG_VERSION`, the endpoint
        returns that parent's ids verbatim with ``idempotent_reuse=True``
        and HTTP 200 -- no second parent or sibling children are
        materialized, and the ARQ queue is not re-touched. A parent in
        a terminal status (COMPLETED / FAILED / ABANDONED) does NOT
        block a fresh dispatch: an operator deliberately re-running an
        audit expects a new batch against the latest target state.
        """
        import json as _json

        from aila.api.deps import get_task_queue
        from aila.modules.vr.masvs import (
            CATALOG_VERSION,
            MASVS_CONTROLS,
            MasvsLevel,
            MasvsSeedBuilder,
        )

        from .db_models import (
            VRInvestigationBranchRecord,
            VRInvestigationRecord,
            VRTargetRecord,
        )
        from .workflow.task import run_vr_investigate

        async with UnitOfWork() as uow:
            target = (await uow.session.exec(
                _team_filter(
                    select(VRTargetRecord).where(VRTargetRecord.id == target_id),
                    VRTargetRecord, auth,
                ),
            )).first()
            if target is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=(
                        f"Target {target_id} not found or not owned by your team."
                    ),
                )
            if target.kind != TargetKind.ANDROID_APK.value:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"Target {target_id} kind is {target.kind!r}; MASVS "
                        "audit applies to android_apk targets only."
                    ),
                )

            target_summary = _target_summary(target)
            apk_overview = target_summary.apk_overview
            static_summary: dict[str, Any] = {}
            if isinstance(apk_overview, dict):
                maybe_static = apk_overview.get("static_summary")
                if isinstance(maybe_static, dict):
                    static_summary = maybe_static
            if not static_summary:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"Target {target_id} has not completed the "
                        "STATIC_SUMMARY ingestion stage; the MASVS "
                        "dispatcher needs the package / version / "
                        "decompiled-index cells before fanning out."
                    ),
                )

            # D-3 idempotency: same target + same catalog version with
            # an existing parent in a non-terminal status returns that
            # parent verbatim, with response status 200 and
            # ``idempotent_reuse=True`` so the client can distinguish a
            # reuse from a fresh dispatch. The catalog-version match
            # parses each candidate's secondary_target_refs_json rather
            # than running a JSON-shaped LIKE -- secondary_target_refs_json
            # is a Text column on every backend, and the candidate set
            # per (target, kind, active status) is tiny (typically 0 or
            # 1). Terminal parents (COMPLETED / FAILED / ABANDONED) are
            # excluded so an operator can re-run an audit after the
            # previous batch finished.
            _active_parent_statuses = (
                InvestigationStatus.CREATED.value,
                InvestigationStatus.RUNNING.value,
                InvestigationStatus.PAUSED.value,
            )
            candidate_parents = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord)
                    .where(VRInvestigationRecord.target_id == target.id)
                    .where(
                        VRInvestigationRecord.kind
                        == InvestigationKind.MASVS_AUDIT.value,
                    )
                    .where(
                        VRInvestigationRecord.parent_investigation_id.is_(
                            None,
                        ),
                    )
                    .where(
                        VRInvestigationRecord.status.in_(
                            _active_parent_statuses,
                        ),
                    )
                    .order_by(VRInvestigationRecord.created_at.desc()),
                    VRInvestigationRecord, auth,
                ),
            )).all()
            existing_parent: VRInvestigationRecord | None = None
            for candidate in candidate_parents:
                try:
                    refs = _json.loads(
                        candidate.secondary_target_refs_json or "[]",
                    )
                except ValueError:
                    continue
                if not isinstance(refs, list):
                    continue
                for ref in refs:
                    if (
                        isinstance(ref, dict)
                        and ref.get("masvs_spec_version") == CATALOG_VERSION
                    ):
                        existing_parent = candidate
                        break
                if existing_parent is not None:
                    break
            if existing_parent is not None:
                existing_children = (await uow.session.exec(
                    select(VRInvestigationRecord)
                    .where(
                        VRInvestigationRecord.parent_investigation_id
                        == existing_parent.id,
                    )
                    .order_by(VRInvestigationRecord.created_at.asc()),
                )).all()
                response.status_code = status.HTTP_200_OK
                return DataEnvelope(
                    data=MasvsAuditDispatchResponse(
                        parent_investigation_id=existing_parent.id,
                        child_investigation_ids=[
                            c.id for c in existing_children
                        ],
                        total_controls=len(existing_children),
                        masvs_spec_version=CATALOG_VERSION,
                        cost_budget_total_usd=existing_parent.cost_budget_usd,
                        enqueue_errors={},
                        idempotent_reuse=True,
                    ),
                )

            l1_controls = tuple(
                c for c in MASVS_CONTROLS if c.level == MasvsLevel.L1
            )
            if not l1_controls:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail=(
                        "MASVS catalog has zero L1 controls; refusing to "
                        "dispatch an empty audit. Check "
                        "aila.modules.vr.masvs.catalog.MASVS_CONTROLS."
                    ),
                )

            package_label = static_summary.get("package")
            if not isinstance(package_label, str) or not package_label.strip():
                package_label = target.display_name
            child_budget_usd = 50.0
            total_budget_usd = child_budget_usd * len(l1_controls)

            parent = VRInvestigationRecord(
                target_id=target.id,
                team_id=auth.team_id,
                secondary_target_refs_json=_json.dumps(
                    [{"masvs_spec_version": CATALOG_VERSION}],
                ),
                kind=InvestigationKind.MASVS_AUDIT.value,
                title=f"MASVS audit: {package_label}",
                initial_question=(
                    f"MASVS audit batch parent -- {len(l1_controls)} child "
                    "investigations dispatched, one per OWASP MASVS L1 "
                    f"control (catalog {CATALOG_VERSION}). See child "
                    "investigations for per-control evidence and verdicts."
                ),
                status=InvestigationStatus.CREATED.value,
                auto_pilot=False,
                strategy_family="vulnerability_research.masvs_audit",
                cost_budget_usd=total_budget_usd,
            )
            uow.session.add(parent)
            await uow.session.flush()

            child_ids: list[str] = []
            for control in l1_controls:
                child_title = f"MASVS {control.id}: {control.title[:200]}"
                child_question = MasvsSeedBuilder.build(
                    control,
                    apk_overview if isinstance(apk_overview, dict) else None,
                )
                child = VRInvestigationRecord(
                    target_id=target.id,
                    team_id=auth.team_id,
                    parent_investigation_id=parent.id,
                    secondary_target_refs_json=_json.dumps([
                        {
                            "masvs_control_id": control.id,
                            "masvs_spec_version": CATALOG_VERSION,
                        },
                    ]),
                    kind=InvestigationKind.AUDIT.value,
                    title=child_title[:255],
                    initial_question=child_question,
                    status=InvestigationStatus.CREATED.value,
                    auto_pilot=True,
                    strategy_family=_KIND_DEFAULT_STRATEGY[
                        InvestigationKind.AUDIT
                    ],
                    cost_budget_usd=child_budget_usd,
                )
                uow.session.add(child)
                await uow.session.flush()
                child_ids.append(child.id)

                primary_branch = VRInvestigationBranchRecord(
                    investigation_id=child.id,
                    status=BranchStatus.ACTIVE.value,
                    fork_reason="primary",
                    # Phase E §177/§178 -- every primary branch carries
                    # the lead-researcher persona ('halvar'). Without
                    # this, alembic 064 defaults the NULL write to
                    # 'unspecified' and the frontend renders "Unnamed
                    # branch" for every fresh investigation.
                    persona_voice=PersonaVoice.HALVAR.value,
                )
                uow.session.add(primary_branch)

            await uow.session.commit()
            await uow.session.refresh(parent)

        # D-2: submit each child to the vr ARQ queue via the existing
        # run_vr_investigate task -- same code path as a one-off
        # /vr/investigations dispatch. The full scout / critic / verifier
        # chain then runs against each child with the standard
        # android_apk tool surface (android_mcp + audit_mcp against the
        # jadx-decompiled index). Submission happens AFTER the commit so
        # the worker can always find the row; a transient queue outage
        # leaves the children in CREATED status with a captured error
        # rather than rolling back the parent + sibling rows.
        # APK MASVS audits are throttled: fan-out of N=46 children all
        # streaming through OmniRoute simultaneously was OOM-ing the
        # local LLM proxy (~9.7 GB available, Node default heap ~4 GB,
        # each agent's streaming buffers add up). Operator-tunable batch
        # size keeps only MASVS_AUDIT_BATCH_SIZE children in flight at
        # any given moment for android_apk targets; the masvs parent
        # reconciler enqueues the next batch when slots free up.
        #
        # Source-repo / cve / patch-diff targets continue to fan-out-all
        # because their per-child LLM cost is small enough to not strain
        # the proxy (no jadx graph traversal, no 64K-token contexts).
        # fix #132 -- ConfigRegistry-backed knob
        # (``AILA_VR_MASVS_AUDIT_BATCH_SIZE`` / DB via
        # ``PUT /config/vr/masvs_audit_batch_size``).
        try:
            _batch_size_raw = int(
                _shared_registry().get_sync("vr", "masvs_audit_batch_size"),
            )
        except (TypeError, ValueError):
            _batch_size_raw = 5
        masvs_batch_size = max(1, min(_batch_size_raw, len(child_ids)))
        is_apk = target.kind == TargetKind.ANDROID_APK.value
        initial_batch = child_ids[:masvs_batch_size] if is_apk else child_ids
        deferred = child_ids[masvs_batch_size:] if is_apk else []

        enqueue_errors: dict[str, str] = {}
        try:
            task_queue = get_task_queue("vr", request)
        except HTTPException as exc:
            err_msg = f"task queue unavailable: {exc.detail}"
            _log.warning(
                "MASVS audit %s could not acquire the vr task queue: %s; "
                "all %d children remain in CREATED status awaiting "
                "/re-enqueue.", parent.id, exc.detail, len(child_ids),
            )
            enqueue_errors = {cid: err_msg for cid in child_ids}
        else:
            root_icuhub_grant = await _root_icuhub_grant(auth)
            for cid in initial_batch:
                try:
                    await task_queue.submit(
                        track="vr",
                        fn=run_vr_investigate,
                        kwargs={"investigation_id": cid},
                        user_id=auth.user_id,
                        group_id=auth.role,
                        team_id=auth.team_id,
                        icuhub_grant_id=root_icuhub_grant,
                    )
                except (OSError, RuntimeError, HTTPException) as exc:
                    err_msg = f"failed to enqueue: {exc}"
                    enqueue_errors[cid] = err_msg
                    _log.warning(
                        "MASVS audit %s child %s failed to enqueue: %s",
                        parent.id, cid, exc,
                    )
            if deferred:
                _log.info(
                    "MASVS audit %s (APK) batched: enqueued %d/%d children, "
                    "%d deferred (parent reconciler will enqueue as slots free). "
                    "batch_size=%d via vr.masvs_audit_batch_size config knob.",
                    parent.id, len(initial_batch), len(child_ids),
                    len(deferred), masvs_batch_size,
                )

        return DataEnvelope(
            data=MasvsAuditDispatchResponse(
                parent_investigation_id=parent.id,
                child_investigation_ids=child_ids,
                total_controls=len(l1_controls),
                masvs_spec_version=CATALOG_VERSION,
                cost_budget_total_usd=total_budget_usd,
                enqueue_errors=enqueue_errors,
            ),
        )

    @router.post(
        "/targets/{target_id}/apk-static-audit",
        response_model=DataEnvelope[ApkStaticAuditDispatchResponse],
        status_code=status.HTTP_201_CREATED,
        summary=(
            "Dispatch an APK static-analysis audit against an "
            "android_apk target. Creates one parent VRInvestigation "
            "(kind=apk_static_audit) + one child VRInvestigation per "
            "STATIC catalog check (kind=audit). Each child carries a "
            "verification prompt built from the check's evidence hints."
        ),
    )
    @limiter.limit("6/minute")
    async def dispatch_apk_static_audit(
        request: Request,
        target_id: str,
        response: Response,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[ApkStaticAuditDispatchResponse]:
        """Fan one APK static audit out into per-check child investigations.

        Mirrors the MASVS dispatcher: refuses with 409 when the target is
        not an ``android_apk`` or when ``STATIC_SUMMARY`` has not yet
        populated ``apk_overview.static_summary``. Only
        :attr:`ApkStaticMode.STATIC` catalog checks are dispatched --
        EXTRACTOR checks depend on a pipeline stage not yet built and are
        skipped so no child is asked a question the current pipeline
        cannot answer.

        Idempotency: an existing active parent (``kind=apk_static_audit``,
        status CREATED / RUNNING / PAUSED) whose pinned
        ``apk_static_spec_version`` matches the current
        :data:`APK_STATIC_CATALOG_VERSION` is returned verbatim with
        ``idempotent_reuse=True`` and HTTP 200. Terminal parents do not
        block a fresh dispatch.

        Enqueue is throttled the same way as the MASVS batch (shared
        ``MASVS_AUDIT_BATCH_SIZE`` knob -- the constraint is the shared
        LLM proxy, not the catalog): only the first batch of children is
        submitted here, the rest are deferred and the parent reconciler
        enqueues them as slots free.
        """
        import json as _json

        from aila.api.deps import get_task_queue
        from aila.modules.vr.apk_static import (
            APK_STATIC_CATALOG_VERSION,
            APK_STATIC_CHECKS,
            ApkStaticMode,
            ApkStaticSeedBuilder,
        )

        from .db_models import (
            VRInvestigationBranchRecord,
            VRInvestigationRecord,
            VRTargetRecord,
        )
        from .workflow.task import run_vr_investigate

        async with UnitOfWork() as uow:
            target = (await uow.session.exec(
                _team_filter(
                    select(VRTargetRecord).where(
                        VRTargetRecord.id == target_id,
                    ),
                    VRTargetRecord, auth,
                ),
            )).first()
            if target is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=(
                        f"Target {target_id} not found or not owned by "
                        "your team."
                    ),
                )
            if target.kind != TargetKind.ANDROID_APK.value:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"Target {target_id} kind is {target.kind!r}; APK "
                        "static audit applies to android_apk targets only."
                    ),
                )

            target_summary = _target_summary(target)
            apk_overview = target_summary.apk_overview
            static_summary: dict[str, Any] = {}
            if isinstance(apk_overview, dict):
                maybe_static = apk_overview.get("static_summary")
                if isinstance(maybe_static, dict):
                    static_summary = maybe_static
            if not static_summary:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"Target {target_id} has not completed the "
                        "STATIC_SUMMARY ingestion stage; the APK static "
                        "dispatcher needs the package / version / "
                        "decompiled-index cells before fanning out."
                    ),
                )

            _active_parent_statuses = (
                InvestigationStatus.CREATED.value,
                InvestigationStatus.RUNNING.value,
                InvestigationStatus.PAUSED.value,
            )
            candidate_parents = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord)
                    .where(VRInvestigationRecord.target_id == target.id)
                    .where(
                        VRInvestigationRecord.kind
                        == InvestigationKind.APK_STATIC_AUDIT.value,
                    )
                    .where(
                        VRInvestigationRecord.parent_investigation_id.is_(
                            None,
                        ),
                    )
                    .where(
                        VRInvestigationRecord.status.in_(
                            _active_parent_statuses,
                        ),
                    )
                    .order_by(VRInvestigationRecord.created_at.desc()),
                    VRInvestigationRecord, auth,
                ),
            )).all()
            existing_parent: VRInvestigationRecord | None = None
            for candidate in candidate_parents:
                try:
                    refs = _json.loads(
                        candidate.secondary_target_refs_json or "[]",
                    )
                except ValueError:
                    continue
                if not isinstance(refs, list):
                    continue
                for ref in refs:
                    if (
                        isinstance(ref, dict)
                        and ref.get("apk_static_spec_version")
                        == APK_STATIC_CATALOG_VERSION
                    ):
                        existing_parent = candidate
                        break
                if existing_parent is not None:
                    break
            if existing_parent is not None:
                existing_children = (await uow.session.exec(
                    select(VRInvestigationRecord)
                    .where(
                        VRInvestigationRecord.parent_investigation_id
                        == existing_parent.id,
                    )
                    .order_by(VRInvestigationRecord.created_at.asc()),
                )).all()
                response.status_code = status.HTTP_200_OK
                return DataEnvelope(
                    data=ApkStaticAuditDispatchResponse(
                        parent_investigation_id=existing_parent.id,
                        child_investigation_ids=[
                            c.id for c in existing_children
                        ],
                        total_checks=len(existing_children),
                        apk_static_spec_version=APK_STATIC_CATALOG_VERSION,
                        cost_budget_total_usd=existing_parent.cost_budget_usd,
                        enqueue_errors={},
                        idempotent_reuse=True,
                    ),
                )

            static_checks = tuple(
                c for c in APK_STATIC_CHECKS
                if c.mode == ApkStaticMode.STATIC
            )
            if not static_checks:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail=(
                        "APK static catalog has zero STATIC checks; "
                        "refusing to dispatch an empty audit. Check "
                        "aila.modules.vr.apk_static.catalog."
                        "APK_STATIC_CHECKS."
                    ),
                )

            package_label = static_summary.get("package")
            if (
                not isinstance(package_label, str)
                or not package_label.strip()
            ):
                package_label = target.display_name
            child_budget_usd = 30.0
            total_budget_usd = child_budget_usd * len(static_checks)

            parent = VRInvestigationRecord(
                target_id=target.id,
                team_id=auth.team_id,
                secondary_target_refs_json=_json.dumps(
                    [{"apk_static_spec_version": APK_STATIC_CATALOG_VERSION}],
                ),
                kind=InvestigationKind.APK_STATIC_AUDIT.value,
                title=f"APK static audit: {package_label}",
                initial_question=(
                    f"APK static audit batch parent -- {len(static_checks)} "
                    "child investigations dispatched, one per STATIC "
                    f"catalog check (catalog {APK_STATIC_CATALOG_VERSION}). "
                    "See child investigations for per-check evidence and "
                    "findings."
                ),
                status=InvestigationStatus.CREATED.value,
                auto_pilot=False,
                strategy_family="vulnerability_research.apk_static_audit",
                cost_budget_usd=total_budget_usd,
            )
            uow.session.add(parent)
            await uow.session.flush()

            child_ids: list[str] = []
            for check in static_checks:
                child_title = f"APK {check.id}: {check.title[:200]}"
                child_question = ApkStaticSeedBuilder.build(
                    check,
                    apk_overview if isinstance(apk_overview, dict) else None,
                )
                child = VRInvestigationRecord(
                    target_id=target.id,
                    team_id=auth.team_id,
                    parent_investigation_id=parent.id,
                    secondary_target_refs_json=_json.dumps([
                        {
                            "apk_static_check_id": check.id,
                            "apk_static_spec_version": (
                                APK_STATIC_CATALOG_VERSION
                            ),
                        },
                    ]),
                    kind=InvestigationKind.AUDIT.value,
                    title=child_title[:255],
                    initial_question=child_question,
                    status=InvestigationStatus.CREATED.value,
                    auto_pilot=True,
                    strategy_family=_KIND_DEFAULT_STRATEGY[
                        InvestigationKind.AUDIT
                    ],
                    cost_budget_usd=child_budget_usd,
                )
                uow.session.add(child)
                await uow.session.flush()
                child_ids.append(child.id)

                primary_branch = VRInvestigationBranchRecord(
                    investigation_id=child.id,
                    status=BranchStatus.ACTIVE.value,
                    fork_reason="primary",
                    persona_voice=PersonaVoice.HALVAR.value,
                )
                uow.session.add(primary_branch)

            await uow.session.commit()
            await uow.session.refresh(parent)

        # Throttled enqueue -- identical rationale to the MASVS batch: a
        # full fan-out of ~80 children streaming through the shared LLM
        # proxy at once OOMs it. Only ``vr.masvs_audit_batch_size``
        # children go in now; the parent reconciler enqueues the rest
        # as slots free. fix #132 -- ConfigRegistry-backed.
        try:
            _batch_size_raw = int(
                _shared_registry().get_sync("vr", "masvs_audit_batch_size"),
            )
        except (TypeError, ValueError):
            _batch_size_raw = 5
        apk_batch_size = max(1, min(_batch_size_raw, len(child_ids)))
        initial_batch = child_ids[:apk_batch_size]
        deferred = child_ids[apk_batch_size:]

        enqueue_errors: dict[str, str] = {}
        try:
            task_queue = get_task_queue("vr", request)
        except HTTPException as exc:
            err_msg = f"task queue unavailable: {exc.detail}"
            _log.warning(
                "APK static audit %s could not acquire the vr task queue: "
                "%s; all %d children remain in CREATED status awaiting "
                "/re-enqueue.", parent.id, exc.detail, len(child_ids),
            )
            enqueue_errors = {cid: err_msg for cid in child_ids}
        else:
            root_icuhub_grant = await _root_icuhub_grant(auth)
            for cid in initial_batch:
                try:
                    await task_queue.submit(
                        track="vr",
                        fn=run_vr_investigate,
                        kwargs={"investigation_id": cid},
                        user_id=auth.user_id,
                        group_id=auth.role,
                        team_id=auth.team_id,
                        icuhub_grant_id=root_icuhub_grant,
                    )
                except (OSError, RuntimeError, HTTPException) as exc:
                    err_msg = f"failed to enqueue: {exc}"
                    enqueue_errors[cid] = err_msg
                    _log.warning(
                        "APK static audit %s child %s failed to enqueue: "
                        "%s", parent.id, cid, exc,
                    )
            if deferred:
                _log.info(
                    "APK static audit %s batched: enqueued %d/%d children, "
                    "%d deferred (parent reconciler enqueues as slots free). "
                    "batch_size=%d via vr.masvs_audit_batch_size config knob.",
                    parent.id, len(initial_batch), len(child_ids),
                    len(deferred), apk_batch_size,
                )

        return DataEnvelope(
            data=ApkStaticAuditDispatchResponse(
                parent_investigation_id=parent.id,
                child_investigation_ids=child_ids,
                total_checks=len(static_checks),
                apk_static_spec_version=APK_STATIC_CATALOG_VERSION,
                cost_budget_total_usd=total_budget_usd,
                enqueue_errors=enqueue_errors,
            ),
        )

    @router.post(
        "/targets/{target_id}/masvs-report",
        response_model=TaskActionResponse,
        status_code=status.HTTP_202_ACCEPTED,
        summary=(
            "Queue the MASVS audit report PDF for one parent "
            "investigation. Returns 202 with a task id. The reporting "
            "worker aggregates every child outcome through the S-4 "
            "verdict mapper and renders the per-group ReportLab PDF. "
            "Fetch GET /tasks/{task_id}/result for the filename and "
            "artifact id, then GET /tasks/{task_id}/artifact for the "
            "PDF. Partial reports are valid -- children still in flight "
            "render as INCONCLUSIVE rows."
        ),
    )
    @limiter.limit("10/minute")
    async def request_masvs_report(
        request: Request,
        target_id: str,
        audit_id: str = Query(
            ...,
            description=(
                "Parent VRInvestigation id (kind=masvs_audit) returned "
                "by POST /vr/targets/{target_id}/masvs-audit."
            ),
        ),
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> TaskActionResponse:
        """Validate the target / audit pair and enqueue the MASVS report task.

        Refuses with:

        * **404** when the target is not visible to the caller's team,
          when the parent investigation does not exist, or when it
          exists but points at a different target.
        * **409** when the parent exists but its ``kind`` is not
          ``masvs_audit``. The renderer is specific to MASVS batches --
          a one-off audit investigation has its own
          ``POST /investigations/{id}/report.pdf`` route.

        The render itself runs on the ``reporting`` track; the worker
        re-validates the same pair before rendering.
        """
        from aila.modules.vr.reporting.tasks import run_vr_masvs_report

        from .db_models import VRInvestigationRecord, VRTargetRecord

        async with UnitOfWork() as uow:
            target = (await uow.session.exec(
                _team_filter(
                    select(VRTargetRecord).where(
                        VRTargetRecord.id == target_id,
                    ),
                    VRTargetRecord, auth,
                ),
            )).first()
            if target is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=(
                        f"Target {target_id} not found or not owned "
                        "by your team."
                    ),
                )
            parent = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == audit_id,
                    ),
                    VRInvestigationRecord, auth,
                ),
            )).first()
            if parent is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=(
                        f"MASVS audit {audit_id} not found or not "
                        "owned by your team."
                    ),
                )
            if parent.kind != InvestigationKind.MASVS_AUDIT.value:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"Investigation {audit_id} kind={parent.kind!r}; "
                        "MASVS report requires a parent investigation "
                        "with kind='masvs_audit'."
                    ),
                )
            if parent.target_id != target_id:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=(
                        f"MASVS audit {audit_id} does not belong to "
                        f"target {target_id}."
                    ),
                )
        task_queue = get_task_queue("vr", request)
        handle = await task_queue.submit(
            track="reporting",
            fn=run_vr_masvs_report,
            kwargs={"target_id": target_id, "audit_id": audit_id},
            user_id=auth.user_id,
            group_id=auth.role,
            team_id=auth.team_id,
            icuhub_grant_id=await _root_icuhub_grant(auth),
            bypass_dedup=True,
        )
        return TaskActionResponse(task_id=handle.task_id, status="queued")

    @router.get(
        "/targets/{target_id}/masvs-audit-aggregate",
        response_model=DataEnvelope[MasvsAuditAggregate],
        summary=(
            "Return the structured MASVS audit aggregate as JSON. "
            "Drives the operator-facing per-control table (U-2): one "
            "verdict row per child investigation, grouped by MASVS "
            "control group, with verifier confidence and evidence "
            "links. Same aggregation pipeline the PDF report uses -- "
            "partial aggregates are valid (children still in flight "
            "render as INCONCLUSIVE)."
        ),
    )
    @limiter.limit("30/minute")
    async def get_masvs_audit_aggregate(
        request: Request,
        target_id: str,
        audit_id: str = Query(
            ...,
            description=(
                "Parent VRInvestigation id (kind=masvs_audit) returned "
                "by POST /vr/targets/{target_id}/masvs-audit."
            ),
        ),
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[MasvsAuditAggregate]:
        """Return the JSON aggregate for ``audit_id`` under ``target_id``.

        Refuses with the same shape as the PDF report endpoint so a
        frontend can rely on consistent error semantics across the
        two surfaces:

        * **404** when the target is not visible to the caller's team,
          when the parent investigation does not exist, or when it
          exists but points at a different target (defensive guard
          against pasted audit ids under the wrong target context).
        * **409** when the parent exists but its ``kind`` is not
          ``masvs_audit`` -- the aggregator is specific to MASVS
          batches.

        Aggregation is forwarded to :func:`collect_findings`. The
        endpoint does *not* materialize the PDF -- clients that want
        the PDF call ``GET /vr/targets/{id}/masvs-report`` instead.
        """
        del request

        from aila.modules.vr.reporting.masvs_report import collect_findings

        from .db_models import VRInvestigationRecord, VRTargetRecord

        async with UnitOfWork() as uow:
            target = (await uow.session.exec(
                _team_filter(
                    select(VRTargetRecord).where(
                        VRTargetRecord.id == target_id,
                    ),
                    VRTargetRecord, auth,
                ),
            )).first()
            if target is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=(
                        f"Target {target_id} not found or not owned "
                        "by your team."
                    ),
                )
            parent = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == audit_id,
                    ),
                    VRInvestigationRecord, auth,
                ),
            )).first()
            if parent is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=(
                        f"MASVS audit {audit_id} not found or not "
                        "owned by your team."
                    ),
                )
            if parent.kind != InvestigationKind.MASVS_AUDIT.value:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"Investigation {audit_id} kind={parent.kind!r}; "
                        "MASVS aggregate requires a parent investigation "
                        "with kind='masvs_audit'."
                    ),
                )
            if parent.target_id != target_id:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=(
                        f"MASVS audit {audit_id} does not belong to "
                        f"target {target_id}."
                    ),
                )

        try:
            aggregate = await collect_findings(audit_id)
        except ValueError as exc:
            # collect_findings re-validates parent kind / existence; a
            # race between the lookup above and the aggregate query
            # (parent deleted mid-request) surfaces as 404 so the
            # caller gets the same shape as the up-front guard.
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=str(exc),
            ) from exc

        return DataEnvelope(data=aggregate)

    @router.get(
        "/targets/{target_id}/apk-static-audit-aggregate",
        response_model=DataEnvelope[ApkStaticAuditAggregate],
        summary=(
            "Return the structured APK static-analysis audit aggregate "
            "as JSON. Mirrors the MASVS aggregate endpoint: one verdict "
            "row per child investigation, grouped by APK static group, "
            "with verifier confidence and evidence links. Partial "
            "aggregates are valid -- children still in flight render "
            "as INCONCLUSIVE."
        ),
    )
    @limiter.limit("30/minute")
    async def get_apk_static_audit_aggregate(
        request: Request,
        target_id: str,
        audit_id: str = Query(
            ...,
            description=(
                "Parent VRInvestigation id (kind=apk_static_audit) "
                "returned by "
                "POST /vr/targets/{target_id}/apk-static-audit."
            ),
        ),
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[ApkStaticAuditAggregate]:
        """Return the JSON aggregate for ``audit_id`` under ``target_id``.

        Refuses with the same shape as the MASVS aggregate endpoint so a
        frontend can rely on consistent error semantics across the two
        audit surfaces:

        * **404** when the target is not visible to the caller's team,
          when the parent investigation does not exist, or when it
          exists but points at a different target (defensive guard
          against pasted audit ids under the wrong target context).
        * **409** when the parent exists but its ``kind`` is not
          ``apk_static_audit`` -- the collector is specific to APK
          static batches.

        Aggregation is forwarded to :func:`collect_apk_static_findings`.
        The endpoint does *not* materialize a PDF -- the APK static PDF
        renderer lands in a later phase and will consume the same
        aggregate.
        """
        del request

        from aila.modules.vr.apk_static.aggregate import (
            collect_apk_static_findings,
        )

        from .db_models import VRInvestigationRecord, VRTargetRecord

        async with UnitOfWork() as uow:
            target = (await uow.session.exec(
                _team_filter(
                    select(VRTargetRecord).where(
                        VRTargetRecord.id == target_id,
                    ),
                    VRTargetRecord, auth,
                ),
            )).first()
            if target is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=(
                        f"Target {target_id} not found or not owned "
                        "by your team."
                    ),
                )
            parent = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == audit_id,
                    ),
                    VRInvestigationRecord, auth,
                ),
            )).first()
            if parent is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=(
                        f"APK static audit {audit_id} not found or not "
                        "owned by your team."
                    ),
                )
            if parent.kind != InvestigationKind.APK_STATIC_AUDIT.value:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"Investigation {audit_id} kind={parent.kind!r}; "
                        "APK static aggregate requires a parent "
                        "investigation with kind='apk_static_audit'."
                    ),
                )
            if parent.target_id != target_id:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=(
                        f"APK static audit {audit_id} does not belong "
                        f"to target {target_id}."
                    ),
                )

        try:
            aggregate = await collect_apk_static_findings(audit_id)
        except ValueError as exc:
            # collect_apk_static_findings re-validates parent kind /
            # existence; a race between the lookup above and the
            # aggregate query (parent deleted mid-request) surfaces as
            # 404 so the caller gets the same shape as the up-front
            # guard.
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=str(exc),
            ) from exc

        return DataEnvelope(data=aggregate)

    # ── SAST prepared-list audits ────────────────────────────────────────

    @router.post(
        "/targets/{target_id}/sast-audit",
        response_model=DataEnvelope[SastAuditDispatchResponse],
        status_code=status.HTTP_201_CREATED,
    )
    @limiter.limit("6/minute")
    async def dispatch_sast_audit(
        request: Request,
        target_id: str,
        response: Response,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[SastAuditDispatchResponse]:
        """Create one parent plus all 16 staged SAST skill investigations."""
        import uuid

        from .db_models import VRTargetRecord
        from .sast import SAST_CATALOG_VERSION, SAST_SKILLS, SAST_UPSTREAM_COMMIT, SastPhase, SastSeedBuilder

        async with UnitOfWork() as uow:
            target = (await uow.session.exec(
                _team_filter(
                    select(VRTargetRecord).where(VRTargetRecord.id == target_id),
                    VRTargetRecord, auth,
                ),
            )).first()
            if target is None:
                raise HTTPException(status_code=404, detail="target not found or not owned by your team")
            if target.kind != TargetKind.SOURCE_REPO.value:
                raise HTTPException(status_code=422, detail="SAST prepared audits require a source repository target")
            if target.analysis_state != AnalysisState.READY.value:
                raise HTTPException(status_code=409, detail="source target must have completed source indexing before SAST dispatch")

            active_parent = (
                await uow.session.exec(
                    select(VRInvestigationRecord)
                    .where(VRInvestigationRecord.target_id == target_id)
                    .where(VRInvestigationRecord.kind == InvestigationKind.SAST_AUDIT.value)
                    .where(VRInvestigationRecord.parent_investigation_id.is_(None))
                    .where(VRInvestigationRecord.status.in_((
                        InvestigationStatus.CREATED.value,
                        InvestigationStatus.RUNNING.value,
                        InvestigationStatus.PAUSED.value,
                    )))
                )
            ).first()
            if active_parent is not None:
                refs = _json.loads(active_parent.secondary_target_refs_json or "{}")
                if isinstance(refs, dict) and refs.get("sast_catalog_version") == SAST_CATALOG_VERSION:
                    response.status_code = status.HTTP_200_OK
                    return DataEnvelope(data=SastAuditDispatchResponse(
                        parent_investigation_id=active_parent.id,
                        analysis_investigation_id=str(refs["analysis_investigation_id"]),
                        report_investigation_id=str(refs["report_investigation_id"]),
                        total_skills=16,
                        total_detectors=14,
                        sast_spec_version=SAST_CATALOG_VERSION,
                        upstream_commit=SAST_UPSTREAM_COMMIT,
                        cost_budget_total_usd=active_parent.cost_budget_usd,
                        child_investigation_ids=list(refs.get("child_investigation_ids", [])),
                        idempotent_reuse=True,
                        enqueue_errors={},
                    ))

            parent_id = str(uuid.uuid4())
            ids = {skill.id: str(uuid.uuid4()) for skill in SAST_SKILLS}
            child_budget_usd = 30.0
            total_budget_usd = child_budget_usd * len(SAST_SKILLS)
            analysis = next(skill for skill in SAST_SKILLS if skill.phase is SastPhase.ANALYSIS)
            parent = VRInvestigationRecord(
                id=parent_id,
                workspace_id=target.workspace_id,
                target_id=target.id,
                title=f"SAST prepared audit · {target.display_name}",
                kind=InvestigationKind.SAST_AUDIT.value,
                status=InvestigationStatus.CREATED.value,
                team_id=target.team_id,
                max_depth=3,
                cost_budget_usd=total_budget_usd,
                initial_question="Architecture analysis, 14 vulnerability detectors, then a consolidated report.",
                secondary_target_refs_json=_json.dumps({
                    "sast_catalog_version": SAST_CATALOG_VERSION,
                    "analysis_investigation_id": ids[analysis.id],
                    "report_investigation_id": ids["sast-report"],
                    "child_investigation_ids": list(ids.values()),
                }),
            )
            uow.session.add(parent)
            for skill in SAST_SKILLS:
                seed = SastSeedBuilder.build(skill)
                uow.session.add(VRInvestigationRecord(
                    id=ids[skill.id],
                    workspace_id=target.workspace_id,
                    target_id=target.id,
                    parent_investigation_id=parent_id,
                    title=f"{skill.title} · {target.display_name}",
                    kind=InvestigationKind.AUDIT.value,
                    status=InvestigationStatus.CREATED.value,
                    team_id=target.team_id,
                    max_depth=3,
                    cost_budget_usd=child_budget_usd,
                    initial_question=seed,
                    secondary_target_refs_json=_json.dumps([{
                        "sast_skill_id": skill.id,
                        "sast_phase": skill.phase.value,
                        "sast_catalog_version": SAST_CATALOG_VERSION,
                    }]),
                ))
                await uow.session.flush()
                uow.session.add(VRInvestigationBranchRecord(
                    investigation_id=ids[skill.id],
                    status=BranchStatus.ACTIVE.value,
                    fork_reason="primary",
                    persona_voice=PersonaVoice.HALVAR.value,
                ))
            await uow.commit()

        enqueue_errors: dict[str, str] = {}
        try:
            await get_task_queue("vr", request).submit(
                track="vr",
                fn=run_vr_investigate,
                kwargs={"investigation_id": ids[analysis.id]},
                user_id=auth.user_id,
                group_id=auth.role,
                team_id=auth.team_id,
                icuhub_grant_id=await _root_icuhub_grant(auth),
            )
        except (HTTPException, OSError, TimeoutError, RuntimeError, ValueError) as exc:
            enqueue_errors[ids[analysis.id]] = str(exc)
        return DataEnvelope(data=SastAuditDispatchResponse(
            parent_investigation_id=parent_id,
            analysis_investigation_id=ids[analysis.id],
            report_investigation_id=ids["sast-report"],
            total_skills=16,
            total_detectors=14,
            sast_spec_version=SAST_CATALOG_VERSION,
            upstream_commit=SAST_UPSTREAM_COMMIT,
            cost_budget_total_usd=total_budget_usd,
            child_investigation_ids=list(ids.values()),
            idempotent_reuse=False,
            enqueue_errors=enqueue_errors,
        ))

    @router.get(
        "/targets/{target_id}/sast-audit-aggregate",
        response_model=DataEnvelope[SastAuditAggregate],
    )
    @limiter.limit("30/minute")
    async def get_sast_audit_aggregate(
        request: Request,
        target_id: str,
        audit_id: str = Query(...),
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[SastAuditAggregate]:
        """Return the selected SAST parent and every skill result."""
        del request
        from .db_models import VRTargetRecord

        async with UnitOfWork() as uow:
            target = (await uow.session.exec(
                _team_filter(
                    select(VRTargetRecord).where(VRTargetRecord.id == target_id),
                    VRTargetRecord, auth,
                ),
            )).first()
            parent = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(VRInvestigationRecord.id == audit_id),
                    VRInvestigationRecord, auth,
                ),
            )).first()
            if target is None or parent is None or parent.target_id != target_id:
                raise HTTPException(status_code=404, detail="SAST audit not found for this target and team")
            if parent.kind != InvestigationKind.SAST_AUDIT.value:
                raise HTTPException(status_code=409, detail="selected investigation is not a SAST audit parent")
        from .sast.aggregate import collect_sast_audit

        try:
            aggregate = await collect_sast_audit(audit_id)
        except ValueError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        return DataEnvelope(data=aggregate)

    from .sast.contracts import SastSourceFile, SastSourceTree
    from .sast.source import SastSourceService

    async def _sast_source_context(
        target_id: str, audit_id: str, auth: AuthContext,
    ) -> tuple[SastAuditAggregate, SastSourceService]:
        """Authorize target/parent before exposing any repository bytes."""
        from aila.platform.mcp.factory import make_bridge

        from .db_models import VRTargetRecord
        from .sast.aggregate import collect_sast_audit

        async with UnitOfWork() as uow:
            target = (await uow.session.exec(
                _team_filter(
                    select(VRTargetRecord).where(VRTargetRecord.id == target_id),
                    VRTargetRecord, auth,
                ),
            )).first()
            parent = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(VRInvestigationRecord.id == audit_id),
                    VRInvestigationRecord, auth,
                ),
            )).first()
            if target is None or parent is None or parent.target_id != target_id:
                raise HTTPException(status_code=404, detail="SAST audit not found for this target and team")
            if parent.kind != InvestigationKind.SAST_AUDIT.value:
                raise HTTPException(status_code=409, detail="selected investigation is not a SAST audit parent")
            try:
                handles = _json.loads(target.mcp_handles_json or "{}")
            except (TypeError, ValueError):
                handles = {}
            if not isinstance(handles, dict):
                handles = {}
            mcp_path = handles.get("mcp_path")
            index_id = handles.get("audit_mcp_index_id")
        aggregate = await collect_sast_audit(audit_id)
        service = SastSourceService(
            mcp_path=mcp_path if isinstance(mcp_path, str) else None,
            index_id=index_id if isinstance(index_id, str) else None,
            bridge=make_bridge("audit_mcp", module_id="vr"),
        )
        return aggregate, service

    @router.get(
        "/targets/{target_id}/sast-audit-files",
        response_model=DataEnvelope[SastSourceTree],
    )
    @limiter.limit("30/minute")
    async def get_sast_audit_files(
        request: Request,
        target_id: str,
        audit_id: str = Query(...),
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[SastSourceTree]:
        del request
        aggregate, service = await _sast_source_context(target_id, audit_id, auth)
        return DataEnvelope(data=service.list_files(aggregate.diagnostics))

    @router.get(
        "/targets/{target_id}/sast-audit-source",
        response_model=DataEnvelope[SastSourceFile],
    )
    @limiter.limit("30/minute")
    async def get_sast_audit_source(
        request: Request,
        target_id: str,
        path: str = Query(...),
        audit_id: str = Query(...),
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[SastSourceFile]:
        del request
        from .sast.source import SourcePathError

        _aggregate, service = await _sast_source_context(target_id, audit_id, auth)
        try:
            source = await service.read_file(path)
        except SourcePathError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except OSError as exc:
            raise HTTPException(status_code=422, detail="source file could not be read") from exc
        return DataEnvelope(data=source)

    # ── Investigations (M3.R-1 schema, D-43, D-49/D-50) ───────────────

    @router.post(
        "/investigations",
        response_model=DataEnvelope[VRInvestigationSummary],
        status_code=status.HTTP_201_CREATED,
        summary="Create a new investigation against a target.",
    )
    @limiter.limit("30/minute")
    async def create_investigation(
        request: Request,
        body: VRInvestigationCreate,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRInvestigationSummary]:
        import json as _json

        from aila.api.deps import get_task_queue

        from .db_models import VRInvestigationBranchRecord, VRInvestigationRecord, VRTargetRecord
        from .workflow.task import run_vr_investigate

        async with UnitOfWork() as uow:
            target = (await uow.session.exec(
                _team_filter(
                    select(VRTargetRecord).where(VRTargetRecord.id == body.target_id),
                    VRTargetRecord, auth,
                )
            )).first()
            if target is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Target {body.target_id} not found or not owned by your team.",
                )

            # Derive strategy_family from kind when caller didn't pick
            # one explicitly. Without this, VARIANT_HUNT investigations
            # silently used discovery_research (the Pydantic default),
            # so the variant-hunt system prompt + dispatcher rules
            # never fired.
            resolved_strategy = (
                body.strategy_family
                or _KIND_DEFAULT_STRATEGY.get(body.kind, "vulnerability_research.discovery_research")
            )
            record = VRInvestigationRecord(
                target_id=body.target_id,
                team_id=auth.team_id,
                parent_investigation_id=body.parent_investigation_id,
                secondary_target_refs_json=_json.dumps(list(body.secondary_target_ids)),
                kind=body.kind.value,
                title=body.title,
                initial_question=body.initial_question,
                status=InvestigationStatus.CREATED.value,
                auto_pilot=body.auto_pilot,
                strategy_family=resolved_strategy,
                cost_budget_usd=body.cost_budget_usd,
            )
            uow.session.add(record)
            await uow.session.flush()

            primary_branch = VRInvestigationBranchRecord(
                investigation_id=record.id,
                status=BranchStatus.ACTIVE.value,
                fork_reason="primary",
                # fix §177/§178 -- primary persona is HALVAR (lead
                # researcher). Auto-deliberation siblings cover the
                # other 5 personas (noor/maddie/yuki/renzo/wei).
                persona_voice=PersonaVoice.HALVAR.value,
            )
            uow.session.add(primary_branch)

            await uow.session.commit()
            await uow.session.refresh(record)

        task_queue = get_task_queue("vr", request)
        await task_queue.submit(
            track="vr",
            fn=run_vr_investigate,
            kwargs={"investigation_id": record.id},
            user_id=auth.user_id,
            group_id=auth.role,
            team_id=auth.team_id,
            icuhub_grant_id=await _root_icuhub_grant(auth),
        )

        return DataEnvelope(
            data=_investigation_summary(record, branch_count=1),
        )

    @router.get(
        "/investigations",
        response_model=DataEnvelope[list[VRInvestigationSummary]],
        summary=(
            "List investigations (filterable by target_id, project_id, "
            "workspace_id, kind, status, q, favorites, has_outcomes, "
            "primary_outcome_polarity, verifier_verdict)."
        ),
    )
    @limiter.limit("60/minute")
    async def list_investigations(
        request: Request,
        auth: AuthContext = Depends(require_auth),
        target_id: str | None = Query(default=None),
        project_id: str | None = Query(default=None),
        workspace_id: str | None = Query(default=None),
        kind: str | None = Query(default=None),
        investigation_status: str | None = Query(default=None, alias="status"),
        q: str | None = Query(default=None, description="Case-insensitive title substring filter."),
        favorites: bool = Query(default=False, description="Restrict to is_favorite=true rows."),
        has_outcomes: bool = Query(
            default=False,
            description="Restrict to investigations with at least one outcome row.",
        ),
        primary_outcome_polarity: str | None = Query(
            default=None,
            description="Filter by persisted primary_outcome_polarity (finding / no_finding / inconclusive).",
        ),
        verifier_verdict: str | None = Query(
            default=None,
            description="Filter by persisted verifier_verdict (confirmed / refuted / inconclusive).",
        ),
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=50, ge=1, le=500),
    ) -> DataEnvelope[list[VRInvestigationSummary]]:
        del request
        from .db_models import VRInvestigationRecord, VRProjectRecord, VRTargetRecord

        async with UnitOfWork() as uow:
            base = _team_filter(select(VRInvestigationRecord), VRInvestigationRecord, auth)
            count_base = _team_filter(
                select(sa_func.count()).select_from(VRInvestigationRecord),
                VRInvestigationRecord, auth,
            )
            if target_id is not None:
                base = base.where(VRInvestigationRecord.target_id == target_id)
                count_base = count_base.where(VRInvestigationRecord.target_id == target_id)
            if project_id is not None:
                base = base.where(VRInvestigationRecord.project_id == project_id)
                count_base = count_base.where(VRInvestigationRecord.project_id == project_id)
            if workspace_id is not None:
                # An investigation belongs to a workspace when its
                # target_id is a vr_targets row scoped to that workspace
                # OR its project_id resolves through vr_projects.target_id
                # to such a target. vr_projects has no direct workspace_id
                # column, so the project side needs the join hop.
                ws_targets = select(VRTargetRecord.id).where(
                    VRTargetRecord.workspace_id == workspace_id,
                )
                ws_projects = (
                    select(VRProjectRecord.id)
                    .join(VRTargetRecord, VRTargetRecord.id == VRProjectRecord.target_id)
                    .where(VRTargetRecord.workspace_id == workspace_id)
                )
                ws_cond = sa_or(
                    VRInvestigationRecord.target_id.in_(ws_targets),
                    VRInvestigationRecord.project_id.in_(ws_projects),
                )
                base = base.where(ws_cond)
                count_base = count_base.where(ws_cond)
            if has_outcomes:
                oc_exists = sa_exists().where(
                    VRInvestigationOutcomeRecord.investigation_id == VRInvestigationRecord.id,
                    VRInvestigationOutcomeRecord.superseded_at.is_(None),
                )
                base = base.where(oc_exists)
                count_base = count_base.where(oc_exists)
            if primary_outcome_polarity is not None:
                base = base.where(
                    VRInvestigationRecord.primary_outcome_polarity == primary_outcome_polarity,
                )
                count_base = count_base.where(
                    VRInvestigationRecord.primary_outcome_polarity == primary_outcome_polarity,
                )
            if verifier_verdict is not None:
                base = base.where(
                    VRInvestigationRecord.verifier_verdict == verifier_verdict,
                )
                count_base = count_base.where(
                    VRInvestigationRecord.verifier_verdict == verifier_verdict,
                )
            if kind is not None:
                base = base.where(VRInvestigationRecord.kind == kind)
                count_base = count_base.where(VRInvestigationRecord.kind == kind)
            if investigation_status is not None:
                base = base.where(VRInvestigationRecord.status == investigation_status)
                count_base = count_base.where(VRInvestigationRecord.status == investigation_status)
            if q is not None and q.strip():
                pattern = f"%{q.strip()}%"
                base = base.where(VRInvestigationRecord.title.ilike(pattern))
                count_base = count_base.where(VRInvestigationRecord.title.ilike(pattern))
            if favorites:
                base = base.where(VRInvestigationRecord.is_favorite.is_(True))
                count_base = count_base.where(VRInvestigationRecord.is_favorite.is_(True))

            total = (await uow.session.exec(count_base)).one()
            rows = (await uow.session.exec(
                base.order_by(VRInvestigationRecord.created_at.desc()).offset(offset).limit(limit)
            )).all()

        # Batch-load counts + primary outcome details so the list page
        # shows real numbers and the canonical verdict per row without
        # an N+1 round-trip to the detail endpoint. Previous behavior
        # passed 0 for every count, so even completed investigations
        # appeared empty on the list -- and there was no way to see at
        # a glance whether an investigation had landed a finding.
        if rows:

            row_ids = [r.id for r in rows]
            primary_ids = {r.id: r.primary_outcome_id for r in rows if r.primary_outcome_id}

            async with UnitOfWork() as uow:
                # Bulk cross-investigation count; mirrors
                # aila.platform.services.branch_cleanup.count_live_branches
                # (status != 'abandoned') but grouped so the list endpoint
                # avoids an N+1. The platform helper is per-investigation.
                br_pairs = (await uow.session.exec(
                    select(
                        VRInvestigationBranchRecord.investigation_id,
                        sa_func.count(),
                    )
                    .where(
                        VRInvestigationBranchRecord.investigation_id.in_(row_ids),
                        VRInvestigationBranchRecord.status != "abandoned",
                    )
                    .group_by(VRInvestigationBranchRecord.investigation_id),
                )).all()
                br_counts = {iid: int(c) for iid, c in br_pairs}
                msg_pairs = (await uow.session.exec(
                    select(
                        VRInvestigationMessageRecord.investigation_id,
                        sa_func.count(),
                    )
                    .where(
                        VRInvestigationMessageRecord.investigation_id.in_(row_ids),
                    )
                    .group_by(VRInvestigationMessageRecord.investigation_id),
                )).all()
                msg_counts = {iid: int(c) for iid, c in msg_pairs}
                oc_pairs = (await uow.session.exec(
                    select(
                        VRInvestigationOutcomeRecord.investigation_id,
                        sa_func.count(),
                    )
                    .where(
                        VRInvestigationOutcomeRecord.investigation_id.in_(row_ids),
                        VRInvestigationOutcomeRecord.superseded_at.is_(None),
                    )
                    .group_by(VRInvestigationOutcomeRecord.investigation_id),
                )).all()
                oc_counts = {iid: int(c) for iid, c in oc_pairs}
                outcome_rows: list[Any] = []
                if primary_ids:
                    outcome_rows = (await uow.session.exec(
                        select(VRInvestigationOutcomeRecord)
                        .where(
                            VRInvestigationOutcomeRecord.id.in_(list(primary_ids.values())),
                            VRInvestigationOutcomeRecord.superseded_at.is_(None),
                        ),
                    )).all()
                primary_by_inv: dict[str, Any] = {}
                for o in outcome_rows:
                    primary_by_inv[o.investigation_id] = o

            items = []
            for r in rows:
                primary = primary_by_inv.get(r.id)
                verdict_head: str | None = None
                verifier_verdict: str | None = None
                verifier_confidence: float | None = None
                primary_outcome_polarity: Literal["finding", "no_finding", "inconclusive"] | None = None
                if primary is not None:
                    try:
                        payload = _json.loads(primary.payload_json or "{}")
                    except (ValueError, TypeError):
                        payload = {}
                    ps = payload.get("panel_summary")
                    if isinstance(ps, dict):
                        verdict_head = ((ps.get("narrative") or "").splitlines() or [""])[0][:140]
                    if not verdict_head:
                        verdict_head = ((payload.get("answer") or "").splitlines() or [""])[0][:140]
                    vr = payload.get("verifier_report")
                    if isinstance(vr, dict):
                        verifier_verdict = str(vr.get("verdict") or "") or None
                        vc = vr.get("confidence")
                        if isinstance(vc, (int, float)):
                            verifier_confidence = float(vc)
                    primary_outcome_polarity = _derive_outcome_polarity(
                        primary.outcome_kind, payload,
                    )
                items.append(_investigation_summary(
                    r,
                    branch_count=br_counts.get(r.id, 0),
                    message_count=msg_counts.get(r.id, 0),
                    outcome_count=oc_counts.get(r.id, 0),
                    primary_outcome_kind=primary.outcome_kind if primary else None,
                    primary_outcome_confidence=primary.confidence if primary else None,
                    primary_outcome_verdict_head=verdict_head or None,
                    primary_outcome_polarity=primary_outcome_polarity,
                    verifier_verdict=verifier_verdict,
                    verifier_confidence=verifier_confidence,
                ))
        else:
            items = []

        return DataEnvelope(
            data=items,
            meta=PaginatedMeta(total=int(total), offset=offset, limit=limit).model_dump(),
        )

    async def _load_investigation(
        investigation_id: str, auth: AuthContext,
    ) -> Any:
        from .db_models import VRInvestigationRecord

        async with UnitOfWork() as uow:
            return (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == investigation_id,
                    ),
                    VRInvestigationRecord, auth,
                )
            )).first()

    @router.get(
        "/investigations/{investigation_id}",
        response_model=DataEnvelope[VRInvestigationSummary],
        summary="Get investigation detail with aggregated counts.",
    )
    @limiter.limit("120/minute")
    async def get_investigation(
        request: Request,
        investigation_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[VRInvestigationSummary]:
        del request
        from .db_models import (
            VRInvestigationBranchRecord,
            VRInvestigationMessageRecord,
            VRInvestigationOutcomeRecord,
            VRInvestigationRecord,
        )

        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == investigation_id,
                    ),
                    VRInvestigationRecord, auth,
                )
            )).first()
            if inv is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Investigation {investigation_id} not found.",
                )
            from aila.platform.services.branch_cleanup import count_live_branches
            branch_count = await count_live_branches(
                uow, investigation_id,
                branch_table="vr_investigation_branches",
            )
            message_count = (await uow.session.exec(
                select(sa_func.count()).select_from(VRInvestigationMessageRecord)
                .where(
                    VRInvestigationMessageRecord.investigation_id == investigation_id,
                )
            )).one()
            outcome_count = (await uow.session.exec(
                select(sa_func.count()).select_from(VRInvestigationOutcomeRecord)
                .where(
                    VRInvestigationOutcomeRecord.investigation_id == investigation_id,
                    VRInvestigationOutcomeRecord.superseded_at.is_(None),
                )
            )).one()

            primary_outcome_kind: str | None = None
            primary_outcome_confidence: str | None = None
            primary_outcome_verdict_head: str | None = None
            primary_outcome_polarity: Literal["finding", "no_finding", "inconclusive"] | None = None
            verifier_verdict: str | None = None
            verifier_confidence: float | None = None
            if inv.primary_outcome_id:
                primary = (await uow.session.exec(
                    select(VRInvestigationOutcomeRecord).where(
                        VRInvestigationOutcomeRecord.id == inv.primary_outcome_id,
                        VRInvestigationOutcomeRecord.superseded_at.is_(None),
                    ),
                )).first()
                if primary is not None:
                    primary_outcome_kind = primary.outcome_kind
                    primary_outcome_confidence = primary.confidence
                    try:
                        payload = _json.loads(primary.payload_json or "{}")
                    except (ValueError, TypeError):
                        payload = {}
                    ps = payload.get("panel_summary")
                    if isinstance(ps, dict):
                        primary_outcome_verdict_head = (
                            (ps.get("narrative") or "").splitlines() or [""]
                        )[0][:140]
                    if not primary_outcome_verdict_head:
                        primary_outcome_verdict_head = (
                            (payload.get("answer") or "").splitlines() or [""]
                        )[0][:140] or None
                    vr = payload.get("verifier_report")
                    if isinstance(vr, dict):
                        verifier_verdict = str(vr.get("verdict") or "") or None
                        vc = vr.get("confidence")
                        if isinstance(vc, (int, float)):
                            verifier_confidence = float(vc)
                    primary_outcome_polarity = _derive_outcome_polarity(
                        primary.outcome_kind, payload,
                    )

            # P7: derive a failure reason from branch closed_reasons so
            # operators see WHY an investigation failed, not just that it
            # did. The finalizer already persists the cause on each
            # branch's closed_reason ("zero_turn_no_progress",
            # "auto_closed_infra", etc.); this surfaces it at the
            # investigation level without a schema migration.
            failure_reason: str | None = None
            if inv.status == "failed":
                branch_reasons = (
                    await uow.session.exec(
                        select(VRInvestigationBranchRecord.closed_reason)
                        .where(
                            VRInvestigationBranchRecord.investigation_id == investigation_id,
                            VRInvestigationBranchRecord.closed_reason != "",
                            VRInvestigationBranchRecord.closed_reason.is_not(None),
                        )
                    )
                ).all()
                distinct = sorted({r for r in branch_reasons if r})
                if distinct:
                    failure_reason = "; ".join(distinct)

        # Live cost -- sum LLMCostRecord by run_id (which the reasoning
        # engine threads as the investigation id). The stored
        # cost_actual_usd IS materialized on write by
        # aila.platform.services.investigation_cost.accrue_investigation_cost
        # (called from platform.llm.cost.persist_cost_record in the same
        # transaction as the LLMCostRecord insert, per #135). This live
        # recompute is the authoritative source of truth returned to the
        # detail endpoint: it back-fills rows created before #135 landed
        # and detects any drift where an accrue was skipped (e.g. cost
        # records whose run_id did not resolve to a concrete investigation
        # table at write time). Cheap: one indexed sum per read.
        async with UnitOfWork() as uow_cost:
            live_cost = await compute_live_investigation_cost(
                uow_cost, investigation_id,
            )
        return DataEnvelope(data=_investigation_summary(
            inv,
            branch_count=int(branch_count),
            message_count=int(message_count),
            outcome_count=int(outcome_count),
            primary_outcome_kind=primary_outcome_kind,
            primary_outcome_confidence=primary_outcome_confidence,
            primary_outcome_verdict_head=primary_outcome_verdict_head,
            primary_outcome_polarity=primary_outcome_polarity,
            verifier_verdict=verifier_verdict,
            verifier_confidence=verifier_confidence,
            live_cost_usd=live_cost,
            failure_reason=failure_reason,
        ))

    @router.patch(
        "/investigations/{investigation_id}/favorite",
        response_model=DataEnvelope[VRInvestigationSummary],
        summary="Toggle or set is_favorite on an investigation.",
    )
    @limiter.limit("60/minute")
    async def toggle_investigation_favorite(
        request: Request,
        investigation_id: str,
        is_favorite: bool = Query(default=None, description="Explicit set; omit to toggle."),
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRInvestigationSummary]:
        del request

        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == investigation_id,
                    ),
                    VRInvestigationRecord, auth,
                )
            )).first()
            if inv is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Investigation {investigation_id} not found.",
                )
            inv.is_favorite = (not inv.is_favorite) if is_favorite is None else bool(is_favorite)
            inv.updated_at = utc_now()
            uow.session.add(inv)
            await uow.commit()
            await uow.session.refresh(inv)

        return DataEnvelope(data=_investigation_summary(inv))

    @router.post(
        "/investigations/{investigation_id}/verify",
        summary=(
            "Manually trigger the claim verifier on this investigation's "
            "canonical outcome. Clears any prior verifier_report and "
            "re-enqueues run_vr_claim_verifier. Useful when prior "
            "verifier runs hit truncation / had stale prompts / etc."
        ),
        openapi_extra={"x-aila-delivery": "task"},
    )
    @limiter.limit("20/minute")
    async def reverify_investigation(
        request: Request,
        investigation_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> dict[str, Any]:
        del request


        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == investigation_id,
                    ),
                    VRInvestigationRecord, auth,
                )
            )).first()
            if inv is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Investigation {investigation_id} not found.",
                )
            oc = (await uow.session.exec(
                select(VRInvestigationOutcomeRecord)
                .where(
                    VRInvestigationOutcomeRecord.investigation_id == investigation_id,
                    VRInvestigationOutcomeRecord.superseded_at.is_(None),
                )
                .order_by(VRInvestigationOutcomeRecord.created_at.asc())
                .limit(1)
            )).first()
            if oc is None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Investigation has no canonical outcome yet -- nothing to verify.",
                )
            try:
                payload = _json.loads(oc.payload_json or "{}")
            except (ValueError, TypeError):
                payload = {}
            had_prior = payload.pop("verifier_report", None) is not None
            oc.payload_json = _json.dumps(payload)
            uow.session.add(oc)
            await uow.commit()
            team_id = inv.team_id

        task_queue = default_task_queue()
        handle = await task_queue.submit(
            track="vr",
            fn=run_vr_claim_verifier,
            kwargs={"investigation_id": investigation_id},
            user_id=auth.user_id,
            group_id="manual_reverify",
            team_id=team_id,
            icuhub_grant_id=await _root_icuhub_grant(auth),
        )
        return {
            "task_id": str(handle),
            "canonical_outcome_id": oc.id,
            "cleared_prior_report": had_prior,
        }

    @router.post(
        "/investigations/{investigation_id}/narrative",
        response_model=DataEnvelope[dict[str, Any]],
        status_code=status.HTTP_202_ACCEPTED,
        summary=(
            "Enqueue the long-form vulnerability-research narrative "
            "writeup for one investigation. Separate artifact from the "
            "structured synthesis -- the narrative is a chronological "
            "story stored under ``payload['investigation_narrative']`` "
            "on the canonical outcome, alongside (not replacing) "
            "``panel_summary``. Idempotent without ``force``; poll "
            "the canonical outcome for "
            "``payload.investigation_narrative.generated_at`` to "
            "detect completion."
        ),
    )
    @limiter.limit("10/minute")
    async def trigger_narrative(
        request: Request,
        investigation_id: str,
        body: VRNarrativeRequest | None = None,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[dict[str, Any]]:
        """Enqueue the long-form narrative writeup for one investigation.

        Body fields map to :class:`NarrativeOptions`. Defaults are
        ``force=False`` + ``tone='blog'`` + ``length='standard'`` --
        the frontend passes ``force=True`` on operator-driven
        regenerate. Returns the queued task id; poll the canonical
        outcome for
        ``payload.investigation_narrative.generated_at`` to detect
        completion.
        """
        del request
        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == investigation_id,
                    ),
                    VRInvestigationRecord, auth,
                ),
            )).first()
            if inv is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Investigation {investigation_id} not found.",
                )
            team_id = inv.team_id

        opts = body or VRNarrativeRequest()
        task_handle = await default_task_queue().submit(
            track="vr",
            fn=run_vr_narrative,
            kwargs={
                "investigation_id": investigation_id,
                "options": opts.model_dump(),
            },
            user_id=auth.user_id,
            group_id="vr_narrative_manual",
            team_id=team_id,
            icuhub_grant_id=await _root_icuhub_grant(auth),
        )
        return DataEnvelope(data={
            "investigation_id": investigation_id,
            "task_id": task_handle.task_id,
            "options": opts.model_dump(),
            "queued_at": utc_now().isoformat(),
        })

    class PromoteOutcomeResponse(BaseModel):
        """Result of promoting an assessment_report -> direct_finding."""

        outcome_id: str
        promoted_to: str
        dispatch_status: str
        dispatch_target: str | None
        reason: str

    @router.post(
        "/investigations/{investigation_id}/outcomes/{outcome_id}/promote-to-finding",
        response_model=DataEnvelope[PromoteOutcomeResponse],
        summary=(
            "Promote an outcome currently bucketed as ASSESSMENT_REPORT "
            "(skipped by the dispatcher because there is no downstream) "
            "to DIRECT_FINDING, then re-dispatch. Creates a vr_findings "
            "row, auto-enqueues run_vr_draft_poc on variant-child "
            "investigations (PoC writer self-gates on verifier verdict), "
            "and stamps payload.promoted_from with the prior kind + "
            "operator note for audit trail."
        ),
    )
    @limiter.limit("10/minute")
    async def promote_outcome_to_finding(
        request: Request,
        investigation_id: str,
        outcome_id: str,
        body: dict | None = None,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[PromoteOutcomeResponse]:
        del request



        reason_note = ""
        if isinstance(body, dict):
            reason_note = str(body.get("reason") or "")[:500]

        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == investigation_id,
                    ),
                    VRInvestigationRecord, auth,
                )
            )).first()
            if inv is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Investigation {investigation_id} not found.",
                )
            oc = (await uow.session.exec(
                select(VRInvestigationOutcomeRecord)
                .where(VRInvestigationOutcomeRecord.id == outcome_id)
                .where(VRInvestigationOutcomeRecord.investigation_id == investigation_id)
            )).first()
            if oc is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=(
                        f"Outcome {outcome_id} not found on investigation "
                        f"{investigation_id}."
                    ),
                )
            if oc.outcome_kind != OutcomeKind.ASSESSMENT_REPORT.value:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"Outcome is {oc.outcome_kind} -- only "
                        f"assessment_report outcomes can be promoted to "
                        f"direct_finding (other kinds already have their "
                        f"own dispatch path)."
                    ),
                )
            try:
                payload = _json.loads(oc.payload_json or "{}")
            except (ValueError, TypeError):
                payload = {}
            payload["promoted_from"] = {
                "kind": OutcomeKind.ASSESSMENT_REPORT.value,
                "at": utc_now().isoformat(),
                "by_user_id": auth.user_id,
                "reason": reason_note,
                "prior_dispatch_status": oc.dispatch_status,
            }
            oc.outcome_kind = OutcomeKind.DIRECT_FINDING.value
            oc.payload_json = _json.dumps(payload)
            # Clear dispatch status so the dispatcher will re-route the
            # outcome through _dispatch_direct_finding from scratch
            # (creates vr_findings row, auto-enqueues PoC writer on
            # variant-child investigations).
            oc.dispatch_status = OutcomeDispatchStatus.PENDING.value
            oc.dispatch_target = None
            uow.session.add(oc)
            await uow.commit()

        dispatcher = OutcomeDispatcher(knowledge=ServiceFactory().knowledge)
        result = await dispatcher.dispatch(outcome_id, user_id=auth.user_id)
        return DataEnvelope(data=PromoteOutcomeResponse(
            outcome_id=outcome_id,
            promoted_to=OutcomeKind.DIRECT_FINDING.value,
            dispatch_status=result.dispatch_status.value,
            dispatch_target=result.dispatch_target,
            reason=result.reason,
        ))


    @router.delete(
        "/investigations/{investigation_id}",
        status_code=status.HTTP_204_NO_CONTENT,
        summary=(
            "Delete an investigation and all of its branches, messages, "
            "outcomes, and target join rows. Patterns referencing this "
            "investigation are de-linked (investigation_id → NULL)."
        ),
    )
    @limiter.limit("10/minute")
    async def delete_investigation(
        request: Request,
        investigation_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> Response:
        del request
        from .db_models import (
            VRInvestigationBranchRecord,
            VRInvestigationMessageRecord,
            VRInvestigationOutcomeRecord,
            VRInvestigationRecord,
            VRInvestigationTargetRecord,
            VRPatternRecord,
        )

        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == investigation_id,
                    ),
                    VRInvestigationRecord, auth,
                ),
            )).first()
            if inv is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Investigation {investigation_id} not found.",
                )

            # De-link patterns (nullable FK).
            patterns = (await uow.session.exec(
                select(VRPatternRecord).where(
                    VRPatternRecord.investigation_id == investigation_id,
                ),
            )).all()
            for p in patterns:
                p.investigation_id = None
                uow.session.add(p)

            # Hard-delete child rows in FK-safe order. Branches have
            # self-FKs (parent_branch_id, merged_into_branch_id) that
            # cause the per-row DELETE to fail with FK violation when
            # PostgreSQL processes the batch in arbitrary order. Null
            # those out FIRST in a separate flush so the subsequent
            # branch DELETEs succeed regardless of ordering.
            branch_rows = (await uow.session.exec(
                select(VRInvestigationBranchRecord).where(
                    VRInvestigationBranchRecord.investigation_id == investigation_id,
                ),
            )).all()
            branch_ids = [branch.id for branch in branch_rows]
            for b in branch_rows:
                if b.parent_branch_id is not None:
                    b.parent_branch_id = None
                if b.merged_into_branch_id is not None:
                    b.merged_into_branch_id = None
                uow.session.add(b)
            await uow.session.flush()

            for model in (
                VRInvestigationMessageRecord,
                VRInvestigationOutcomeRecord,
                VRInvestigationTargetRecord,
                VRInvestigationBranchRecord,
            ):
                rows = (await uow.session.exec(
                    select(model).where(model.investigation_id == investigation_id),
                )).all()
                for r in rows:
                    await uow.session.delete(r)

            # Audit the deletion so an operator can later answer "where did my
            # investigation go" from the audit trail. The row and all children
            # are hard-deleted, so this is the only durable record that the
            # deletion happened, who did it, and what was removed. Written in
            # the same transaction as the deletes (record_audit_event only
            # calls session.add; the commit below persists both atomically).
            from aila.platform.services.audit import record_audit_event

            record_audit_event(
                uow.session,
                run_id=investigation_id,
                stage="vr",
                action="investigation_deleted",
                target=(getattr(inv, "title", "") or "")[:200],
                user_id=getattr(auth, "user_id", "system"),
                team_id=getattr(auth, "team_id", None),
                details={
                    "investigation_id": investigation_id,
                    "title": getattr(inv, "title", None),
                    "kind": getattr(inv, "kind", None),
                    "status": getattr(inv, "status", None),
                    "branches_deleted": len(branch_rows),
                },
            )

            await purge_for_investigation(
                uow.session,
                investigation_id,
                branch_ids=branch_ids,
            )

            # Cache entries are disposable; cost rows retain team totals after
            # their investigation, branch, and run joins are detached.
            cost_predicates = [
                LLMCostRecord.investigation_id == investigation_id,
                LLMCostRecord.run_id == investigation_id,
            ]
            if branch_ids:
                cost_table = cast(Table, getattr(LLMCostRecord, "__table__"))
                cost_predicates.append(cost_table.c.branch_id.in_(branch_ids))
            cost_rows = (await uow.session.exec(
                select(LLMCostRecord).where(sa_or(*cost_predicates)),
            )).all()
            for cost_row in cost_rows:
                cost_row.investigation_id = None
                cost_row.branch_id = None
                cost_row.run_id = "_no_run"
                uow.session.add(cost_row)

            await uow.session.delete(inv)
            await uow.commit()

        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @router.post(
        "/investigations/{investigation_id}/pause",
        response_model=DataEnvelope[VRInvestigationSummary],
        summary="Operator-initiated pause (D-43 GA-21).",
    )
    @limiter.limit("30/minute")
    async def pause_investigation(
        request: Request,
        investigation_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRInvestigationSummary]:
        """Operator-initiated pause via cursor SSOT (Phase B).

        Dispatches the atomic pause_investigation_atomic() task body,
        which performs one transaction:
          - SELECT FOR UPDATE every active branch's cursor
          - flip current_state -> '__paused__' (archive prior state)
          - cancel TaskRecord rows in queued/running
          - flip inv.status -> PAUSED derived projection
        Followed by best-effort ARQ purge after commit.

        Replaces the prior 3-source-of-truth pattern (inv.status +
        TaskRecord.status + arq:in-progress key) per Phase B closing
        §32/§33/§35/§47.
        """
        del request
        from aila.platform.services.audit import AuditActor
        from aila.platform.services.investigation_lifecycle import (
            PauseInvestigationError,
            pause_investigation,
        )

        from .db_models import (
            VRInvestigationBranchRecord,
            VRInvestigationRecord,
        )

        # Team filter: confirm the auth context can see this row before
        # the atomic op runs. The atomic op itself doesn't enforce team
        # filter (it's an internal helper).
        async with UnitOfWork() as uow:
            inv_check = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == investigation_id,
                    ),
                    VRInvestigationRecord, auth,
                )
            )).first()
            if inv_check is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Investigation {investigation_id} not found.",
                )

        try:
            summary = await pause_investigation(
                investigation_id,
                inv_model=VRInvestigationRecord,
                branch_model=VRInvestigationBranchRecord,
                branch_table="vr_investigation_branches",
                track="vr",
                pause_reason=InvestigationPauseReason.OPERATOR.value,
                actor=AuditActor(
                    stage="vr", user_id=auth.user_id, team_id=auth.team_id,
                ),
                user_id=auth.user_id,
            )
        except PauseInvestigationError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=str(exc),
            ) from exc

        _log.info(
            "pause_investigation inv=%s paused_cursors=%d "
            "cancelled_tasks=%d noop=%s",
            investigation_id,
            summary["paused_cursors"],
            summary["cancelled_tasks"],
            summary["noop"],
        )

        # Re-load the inv row for the response envelope.
        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                select(VRInvestigationRecord).where(
                    VRInvestigationRecord.id == investigation_id,
                )
            )).first()
        return DataEnvelope(data=_investigation_summary(inv))

    @router.post(
        "/investigations/{investigation_id}/cancel",
        response_model=DataEnvelope[VRInvestigationSummary],
        summary="Cancel an investigation and abandon its active branches.",
    )
    @limiter.limit("30/minute")
    async def cancel_investigation_route(
        request: Request,
        investigation_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRInvestigationSummary]:
        del request
        from aila.platform.services.audit import AuditActor
        from aila.platform.services.investigation_lifecycle import (
            CancelInvestigationError,
            cancel_investigation,
        )

        async with UnitOfWork() as uow:
            inv_check = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == investigation_id,
                    ),
                    VRInvestigationRecord,
                    auth,
                ),
            )).first()
            if inv_check is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Investigation {investigation_id} not found.",
                )

        try:
            summary = await cancel_investigation(
                investigation_id,
                inv_model=VRInvestigationRecord,
                branch_model=VRInvestigationBranchRecord,
                branch_table="vr_investigation_branches",
                track="vr",
                actor=AuditActor(
                    stage="vr",
                    user_id=auth.user_id,
                    team_id=auth.team_id,
                ),
            )
        except CancelInvestigationError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=str(exc),
            ) from exc

        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                select(VRInvestigationRecord).where(
                    VRInvestigationRecord.id == investigation_id,
                ),
            )).first()
        return DataEnvelope(data=_investigation_summary(inv), meta=dict(summary))

    @router.post(
        "/investigations/{investigation_id}/resume",
        response_model=DataEnvelope[VRInvestigationSummary],
        summary="Operator-initiated resume (D-43 GA-21).",
    )
    @limiter.limit("30/minute")
    async def resume_investigation(
        request: Request,
        investigation_id: str,
        icuhub_grant_id: str | None = Body(default=None, embed=True),
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRInvestigationSummary]:
        """Operator-initiated resume via cursor SSOT (Phase B).

        Dispatches resume_investigation_atomic() which performs one
        transaction:
          - SELECT FOR UPDATE every cursor with current_state='__paused__'
            tied to this investigation's branches
          - restore archived_state -> current_state, clear archive
          - flip inv.status -> RUNNING
        Then fans out one run_vr_investigate ARQ task PER resumed
        cursor so every branch (not just the primary) ticks again.
        Closes §34.
        """
        from aila.api.deps import get_task_queue
        from aila.platform.services.audit import AuditActor
        from aila.platform.services.icuhub import IcuHubPrincipalError
        from aila.platform.services.investigation_lifecycle import (
            ResumeInvestigationError,
            resume_investigation,
        )

        from .db_models import (
            VRInvestigationBranchRecord,
            VRInvestigationRecord,
        )
        from .workflow.task import run_vr_investigate

        # Team filter first.
        async with UnitOfWork() as uow:
            inv_check = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == investigation_id,
                    ),
                    VRInvestigationRecord, auth,
                )
            )).first()
            if inv_check is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Investigation {investigation_id} not found.",
                )

        task_queue = get_task_queue("vr", request)
        try:
            summary = await resume_investigation(
                investigation_id,
                inv_model=VRInvestigationRecord,
                branch_model=VRInvestigationBranchRecord,
                branch_table="vr_investigation_branches",
                track="vr",
                actor=AuditActor(
                    stage="vr", user_id=auth.user_id, team_id=auth.team_id,
                ),
                task_fn=run_vr_investigate,
                task_queue=task_queue,
                user_id=auth.user_id,
                auth_user_id=auth.user_id,
                auth_role=auth.role,
                auth_team_id=auth.team_id,
                icuhub_grant_id=icuhub_grant_id,
            )
        except IcuHubPrincipalError as exc:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=str(exc),
            ) from exc
        except ResumeInvestigationError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=str(exc),
            ) from exc

        _log.info(
            "resume_investigation inv=%s resumed_cursors=%d submitted_tasks=%d "
            "action=%s",
            investigation_id,
            summary["resumed_cursors"],
            summary["submitted_tasks"],
            summary.get("action"),
        )

        # Re-load the inv row for response envelope. Surface the action
        # the lifecycle actually took (resumed | reenqueued |
        # noop_failed) so the frontend renders truthfully instead of
        # assuming RUNNING (RFC-07 reconcile wave, L2.1).
        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                select(VRInvestigationRecord).where(
                    VRInvestigationRecord.id == investigation_id,
                )
            )).first()
        return DataEnvelope(
            data=_investigation_summary(inv).model_copy(
                update={"resume_action": summary.get("action")},
            ),
        )

    @router.post(
        "/investigations/{investigation_id}/reopen",
        response_model=DataEnvelope[VRInvestigationSummary],
        summary=(
            "Reopen a terminal investigation and push it back through "
            "the workflow. Accepts COMPLETED / FAILED / ABANDONED. "
            "Non-destructive: existing branches + messages + outcomes "
            "are preserved as a historical record. Spawns ONE fresh "
            "primary branch with closed_reason='operator_reopen' "
            "tagging on the prior primaries, flips investigation back "
            "to RUNNING, and enqueues run_vr_investigate for the new "
            "branch. Use when an audit closed prematurely (auto-synth "
            "no_finding, rejected outcome, all branches abandoned via "
            "stale-detector during an LLM outage) and the operator "
            "wants another pass."
        ),
    )
    @limiter.limit("10/minute")
    async def reopen_investigation(
        request: Request,
        investigation_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRInvestigationSummary]:


        _reopenable = (
            InvestigationStatus.COMPLETED.value,
            InvestigationStatus.FAILED.value,
            InvestigationStatus.ABANDONED.value,
        )
        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == investigation_id,
                    ),
                    VRInvestigationRecord, auth,
                ),
            )).first()
            if inv is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Investigation {investigation_id} not found.",
                )
            if inv.status not in _reopenable:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        f"Cannot reopen investigation in status {inv.status!r}; "
                        f"reopen accepts: {', '.join(_reopenable)}. Use "
                        f"POST /investigations/{{id}}/resume for paused, or "
                        f"/cancel + new dispatch to restart from scratch."
                    ),
                )

            now = utc_now()
            inv.status = InvestigationStatus.RUNNING.value
            inv.pause_reason = None
            inv.stopped_at = None
            inv.updated_at = now
            # Clear primary_outcome_id so investigation_emit treats the
            # next branch's terminal_submit as a fresh outcome to land,
            # not as a redundant re-close of the already-approved one.
            # The old outcome row stays in vr_investigation_outcomes
            # so the audit trail captures it (and contributes to the eventual
            # multi-outcome synthesis) but the investigation no longer
            # points to it as the canonical answer. Without this, the
            # operator-reopen task's first emit pass sees a complete
            # primary outcome, resolves to COMPLETED with no active
            # siblings (turn_count > 0 excludes the brand-new branch
            # itself), and immediately re-closes the investigation --
            # observed live on one investigation, 3 seconds between
            # /reopen API call and inv.status flipping back to
            # COMPLETED. Operator reopens are explicit intent to
            # discard the prior verdict; the old outcome row stays as
            # history but the inv pointer is reset.
            prior_outcome_id = inv.primary_outcome_id
            inv.primary_outcome_id = None
            # Clear the denormalized filter columns too so a reopened
            # investigation drops out of primary_outcome_polarity /
            # verifier_verdict scoped queries until the next primary
            # outcome lands.
            inv.primary_outcome_polarity = None
            inv.verifier_verdict = None
            uow.session.add(inv)

            # Abandon any prior halvar branches still in a non-terminal
            # state (active or paused) before spawning the new one.
            # BranchStatus values: ACTIVE / PAUSED / MERGED / PROMOTED
            # / ABANDONED / COMPLETED -- only ACTIVE and PAUSED are
            # "live" for our purposes. Without this, repeated reopen /
            # re-enqueue cycles accumulate multiple halvar branches on
            # the same investigation -- each cycle (operator pause →
            # reopen, or crashed-then-reenqueued) leaves the prior
            # halvar alive, and downstream consumers (parent_reconciler
            # branch priority, sibling-consensus quorum, BranchTreePage)
            # double-count. Branches in already-terminal states
            # (abandoned, completed, merged, promoted) stay untouched --
            # those are real history.
            # Platform-owned purge: remove all abandoned branches from
            # prior stall/reopen cycles so they don't stack.
            from aila.platform.services.branch_cleanup import purge_abandoned_branches
            await purge_abandoned_branches(
                uow, inv.id,
                branch_table="vr_investigation_branches",
                message_table="vr_investigation_messages",
            )

            from aila.modules.vr.contracts.branch import BranchStatus as _BS
            _live_halvars = (await uow.session.exec(
                select(VRInvestigationBranchRecord).where(
                    VRInvestigationBranchRecord.investigation_id == inv.id,
                    VRInvestigationBranchRecord.persona_voice == PersonaVoice.HALVAR.value,
                    VRInvestigationBranchRecord.status.in_((  # type: ignore[attr-defined]
                        _BS.ACTIVE.value, _BS.PAUSED.value,
                    )),
                ),
            )).all()
            new_branch = VRInvestigationBranchRecord(
                investigation_id=inv.id,
                status=BranchStatus.ACTIVE.value,
                fork_reason=f"operator_reopen:{auth.user_id}",
                # fix §177/§178 -- reopen creates a fresh primary that
                # carries the lead-researcher persona; without this,
                # the reopened investigation's frontend shows "Unnamed
                # branch" until auto-deliberation populates siblings.
                persona_voice=PersonaVoice.HALVAR.value,
            )
            uow.session.add(new_branch)
            await uow.session.flush()
            for _prior in _live_halvars:
                _prior.status = _BS.ABANDONED.value
                _prior.closed_reason = f"superseded_by_reopen:{new_branch.id}"
                _prior.closed_at = now
                _prior.updated_at = now
                uow.session.add(_prior)
            await uow.session.commit()
            await uow.session.refresh(inv)
            await uow.session.refresh(new_branch)

            _log.info(
                "reopen_investigation inv=%s by=%s new_branch=%s "
                "prior_outcome_id=%s (cleared primary pointer; row "
                "preserved for audit)",
                inv.id, auth.user_id, new_branch.id,
                prior_outcome_id or "none",
            )

        # Submit fresh task for the new branch -- same code path as
        # dispatcher / resume. Goes through the regular vr ARQ queue
        # and picks up the existing investigation state (case_state
        # on existing branches stays put; the new branch starts at
        # turn 0 with no carried state).
        task_queue = get_task_queue("vr", request)
        await task_queue.submit(
            track="vr",
            fn=run_vr_investigate,
            kwargs={
                "investigation_id": investigation_id,
                "branch_id": new_branch.id,
            },
            user_id=auth.user_id,
            group_id=auth.role,
            team_id=auth.team_id,
            icuhub_grant_id=await _root_icuhub_grant(auth),
        )

        return DataEnvelope(data=_investigation_summary(inv))

    @router.post(
        "/investigations/{investigation_id}/reset",
        response_model=DataEnvelope[VRInvestigationSummary],
        summary=(
            "Hard-reset an investigation to its initial state. Deletes "
            "all messages + outcomes + non-root branches, resets the "
            "root branch(es) to turn 0 with empty case state, flips "
            "investigation back to CREATED. Operator can then "
            "re-enqueue to start over with the same target + strategy "
            "but a fresh reasoning history. DESTRUCTIVE -- no soft-undo."
        ),
    )
    @limiter.limit("5/minute")
    async def reset_investigation(
        request: Request,
        investigation_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRInvestigationSummary]:
        del request


        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == investigation_id,
                    ),
                    VRInvestigationRecord, auth,
                ),
            )).first()
            if inv is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Investigation {investigation_id} not found.",
                )

            # Stop any in-flight or queued worker tasks and purge
            # cursors so the investigation resets cleanly even if it was
            # previously running or stalled with orphan tasks.
            from aila.platform.llm.cancellation import (
                cancel_for_investigation,
                clear_for_investigation,
            )
            from aila.platform.services.investigation_lifecycle import (
                cancel_investigation_tasks,
                purge_arq_jobs_for_investigation,
                purge_investigation_cursors,
            )

            _now = utc_now()

            await cancel_investigation_tasks(
                uow.session,
                investigation_id,
                marker="operator_reset\n",
                now=_now,
            )
            await purge_investigation_cursors(uow.session, investigation_id, only_crashed=False)
            try:
                cancel_for_investigation(investigation_id)
            except (OSError, RuntimeError, ValueError, TypeError):
                pass

            branches = (await uow.session.exec(
                select(VRInvestigationBranchRecord).where(
                    VRInvestigationBranchRecord.investigation_id == investigation_id,
                ),
            )).all()
            branch_ids = [b.id for b in branches]

            # 1) Soft-supersede every message on every branch. The full
            # reasoning transcript stays on disk for display + audit;
            # agent-context reads filter superseded_at IS NULL to see a
            # fresh slate. Only stamp rows currently active so a re-reset
            # does not re-stamp already-archived history.
            for bid in branch_ids:
                msgs = (await uow.session.exec(
                    select(VRInvestigationMessageRecord).where(
                        VRInvestigationMessageRecord.branch_id == bid,
                        VRInvestigationMessageRecord.superseded_at.is_(None),
                    ),
                )).all()
                for m in msgs:
                    m.superseded_at = _now
                    uow.session.add(m)

            # 2) Archive every outcome for this investigation. The prior
            # run's ratified outcomes survive on disk for display + audit
            # (the evidence graph and outcome endpoints still render them);
            # agent-context reads filter superseded_at IS NULL to see a
            # fresh slate. Only stamp rows currently active so a re-reset
            # does not re-stamp already-archived history.
            outcomes = (await uow.session.exec(
                select(VRInvestigationOutcomeRecord).where(
                    VRInvestigationOutcomeRecord.investigation_id == investigation_id,
                    VRInvestigationOutcomeRecord.superseded_at.is_(None),
                ),
            )).all()
            for o in outcomes:
                o.superseded_at = _now
                uow.session.add(o)

            # 3) Drop forked branches; reset root branches to turn 0. A root
            # branch is one whose parent_branch_id was NULL in the original
            # data -- that's the only invariant. `fork_reason` is free-form
            # ('primary', 'auto_deliberation:maddie', etc.) and unsafe to
            # match by string. Capture root-ness BEFORE we null self-FKs.
            root_branch_ids = {b.id for b in branches if b.parent_branch_id is None}

            # Null self-FKs on every branch first (forks point at root via
            # parent_branch_id; merged_into_branch_id may also be set).
            # PostgreSQL processes bulk delete rows in arbitrary order so
            # any unbroken self-FK can trip a ForeignKeyViolation. Same
            # pattern as the delete fix in 3df57b4.
            for b in branches:
                if b.parent_branch_id is not None:
                    b.parent_branch_id = None
                if b.merged_into_branch_id is not None:
                    b.merged_into_branch_id = None
                uow.session.add(b)
            await uow.session.flush()

            reset_count = 0
            for b in branches:
                if b.id in root_branch_ids:
                    b.turn_count = 0
                    b.case_state_json = "{}"
                    b.branch_cost_usd = 0.0
                    # closed_reason is NOT NULL with server_default="";
                    # passing None tripped NotNullViolationError in PG.
                    b.closed_reason = ""
                    b.closed_at = None
                    b.promoted = False
                    b.status = "active"
                    b.updated_at = utc_now()
                    uow.session.add(b)
                    reset_count += 1
                else:
                    # A forked branch that still has (now-superseded)
                    # messages CANNOT be hard-deleted -- the FK to
                    # vr_investigation_messages would fire. Keep the
                    # branch, mark it terminal so it drops off the live
                    # branch list, and let its superseded transcript
                    # remain readable. Only zero-message forks are safe
                    # to delete outright (self-FKs already nulled above).
                    msg_count = (await uow.session.exec(
                        select(sa_func.count()).select_from(VRInvestigationMessageRecord)
                        .where(VRInvestigationMessageRecord.branch_id == b.id)
                    )).one()
                    if int(msg_count) > 0:
                        b.status = "abandoned"
                        b.closed_reason = "investigation_reset"
                        b.closed_at = utc_now()
                        b.updated_at = utc_now()
                        uow.session.add(b)
                    else:
                        await uow.session.delete(b)

            # 4) Reset investigation row itself. message_count + outcome_count
            # are projections derived at summary time (count from the message /
            # outcome tables), not stored columns -- they update implicitly once
            # the deletes above commit.
            inv.status = InvestigationStatus.CREATED.value
            inv.pause_reason = None
            # Null the wall-clock origin: reset is "start fresh" -- any
            # hours the prior run burned (including stall gaps) should not
            # carry into the fresh 6h budget. The dispatch-hub setup
            # re-stamps ``started_at = now`` on the next worker pick-up.
            inv.started_at = None
            # Keep the investigation linked to the findings its archived
            # run produced: the findings rows are preserved intact and the
            # archived outcomes (superseded above) still carry the
            # dispatch_target back-pointers, so relinking here means simply
            # not clearing the back-pointer. A fresh run appends new
            # findings to the same list (outcome_dispatcher). Nothing is
            # orphaned.
            inv.updated_at = utc_now()
            uow.session.add(inv)

            await uow.session.commit()
            await uow.session.refresh(inv)

        try:
            await purge_arq_jobs_for_investigation(investigation_id, track="vr")
        except (OSError, RuntimeError, ValueError, TypeError):
            pass
        try:
            clear_for_investigation(investigation_id)
        except (OSError, RuntimeError, ValueError, TypeError):
            pass

        return DataEnvelope(data=_investigation_summary(inv))


    @router.post(
        "/investigations/{investigation_id}/re-enqueue",
        response_model=DataEnvelope[VRInvestigationSummary],
        summary=(
            "Re-enqueue the run_vr_investigate ARQ task for this "
            "investigation. Useful when a prior run dead-lettered and "
            "the row needs to start fresh without creating a new "
            "investigation. Resets status to CREATED before submission."
        ),
    )
    @limiter.limit("10/minute")
    async def reenqueue_investigation(
        request: Request,
        investigation_id: str,
        body: _ReenqueueBody | None = None,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRInvestigationSummary]:
        from aila.api.deps import get_task_queue
        from aila.platform.services.icuhub import (
            IcuHubPrincipalError,
            resolve_icuhub_principal,
        )
        from aila.platform.services.investigation_lifecycle import (
            PreparedSubmit,
            reenqueue_investigation,
        )

        from .db_models import VRInvestigationRecord
        from .workflow.task import run_vr_investigate

        # Auth visibility check: confirm the caller can see this row
        # before mutating it. The platform reenqueue service owns the
        # atomic reset (status to CREATED, stale-task cancel, crashed
        # cursor wipe, commit before submit) across the four sources of
        # truth; the handler keeps the team filter and the summary.
        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == investigation_id,
                    ),
                    VRInvestigationRecord, auth,
                ),
            )).first()
            if inv is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Investigation {investigation_id} not found.",
                )

        icuhub_grant_id = body.icuhub_grant_id if body else None

        if icuhub_grant_id:
            try:
                await resolve_icuhub_principal(
                    auth.user_id,
                    team_id=auth.team_id,
                    grant_id=icuhub_grant_id,
                )
            except IcuHubPrincipalError as exc:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=str(exc),
                ) from exc

        # Resolve the kind change + its strategy default here (the
        # kind-to-strategy map is VR policy); the service applies them.
        new_kind: str | None = None
        new_strategy: str | None = None
        if body and body.kind is not None:
            new_kind = body.kind.value
            new_strategy = _KIND_DEFAULT_STRATEGY[body.kind]

        task_queue = get_task_queue("vr", request)

        async def _prepare_submit(
            inv_id: str, branch_id: str | None,
        ) -> PreparedSubmit:
            # Built before the reset commits; the returned closure only sends.
            del branch_id  # VR submits once; setup owns branch spawn

            async def _send() -> None:
                await task_queue.submit(
                    track="vr",
                    fn=run_vr_investigate,
                    kwargs={"investigation_id": inv_id},
                    user_id=auth.user_id,
                    group_id=auth.role,
                    team_id=auth.team_id,
                    icuhub_grant_id=icuhub_grant_id,
                )

            return _send

        try:
            await reenqueue_investigation(
                investigation_id,
                inv_model=VRInvestigationRecord,
                fn_path_pattern="%run_vr_investigate%",
                prepare_submit=_prepare_submit,
                new_kind=new_kind,
                new_strategy=new_strategy,
            )
        except IcuHubPrincipalError as exc:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=str(exc),
            ) from exc

        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                select(VRInvestigationRecord).where(
                    VRInvestigationRecord.id == investigation_id,
                ),
            )).first()
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )
        return DataEnvelope(data=_investigation_summary(inv))

    @router.post(
        "/investigations/{investigation_id}/messages",
        response_model=DataEnvelope[VRMessageSummary],
        status_code=status.HTTP_201_CREATED,
        summary="Operator sends a message (D-43 conversational UX).",
    )
    @limiter.limit("60/minute")
    async def post_investigation_message(
        request: Request,
        investigation_id: str,
        body: VRMessageCreate,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRMessageSummary]:
        del request
        import json as _json

        from aila.platform.agents.intent_classifier import classify_intent

        from .db_models import (
            VRInvestigationBranchRecord,
            VRInvestigationMessageRecord,
            VRInvestigationRecord,
        )

        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == investigation_id,
                    ),
                    VRInvestigationRecord, auth,
                )
            )).first()
            if inv is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Investigation {investigation_id} not found.",
                )

            branch_id = body.branch_id
            if branch_id is None:
                primary_branch = (await uow.session.exec(
                    select(VRInvestigationBranchRecord).where(
                        VRInvestigationBranchRecord.investigation_id == investigation_id,
                        VRInvestigationBranchRecord.parent_branch_id.is_(None),
                    ).limit(1)
                )).first()
                if primary_branch is None:
                    raise HTTPException(
                        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                        detail="Investigation has no primary branch -- DB inconsistency.",
                    )
                branch_id = primary_branch.id

            msg = VRInvestigationMessageRecord(
                investigation_id=investigation_id,
                branch_id=branch_id,
                sender_kind=SenderKind.OPERATOR.value,
                sender_id=auth.user_id,
                payload_kind=PayloadKind.TEXT.value,
                payload_json=_json.dumps({"text": body.text}),
                operator_intent=(
                    body.explicit_intent.value if body.explicit_intent
                    else classify_intent(body.text).value
                ),
            )
            uow.session.add(msg)
            await uow.session.commit()
            await uow.session.refresh(msg)

        return DataEnvelope(data=_message_summary(msg))

    @router.get(
        "/investigations/{investigation_id}/messages",
        response_model=DataEnvelope[list[VRMessageSummary]],
        summary="List messages for an investigation (paginated, branch-filterable).",
    )
    @limiter.limit("120/minute")
    async def list_investigation_messages(
        request: Request,
        investigation_id: str,
        auth: AuthContext = Depends(require_auth),
        branch_id: str | None = Query(default=None),
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=10000, ge=1, le=50000),
    ) -> DataEnvelope[list[VRMessageSummary]]:
        del request
        inv = await _load_investigation(investigation_id, auth)
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )
        from .db_models import VRInvestigationMessageRecord

        async with UnitOfWork() as uow:
            stmt = select(VRInvestigationMessageRecord).where(
                VRInvestigationMessageRecord.investigation_id == investigation_id,
            )
            count_stmt = select(sa_func.count()).select_from(
                VRInvestigationMessageRecord
            ).where(VRInvestigationMessageRecord.investigation_id == investigation_id)
            if branch_id is not None:
                stmt = stmt.where(VRInvestigationMessageRecord.branch_id == branch_id)
                count_stmt = count_stmt.where(
                    VRInvestigationMessageRecord.branch_id == branch_id,
                )
            total = (await uow.session.exec(count_stmt)).one()
            rows = (await uow.session.exec(
                stmt.order_by(VRInvestigationMessageRecord.created_at.asc())
                .offset(offset).limit(limit)
            )).all()

            # Resolve the owning branch's persona per message. The
            # branch list endpoint filters abandoned branches, but
            # completed investigations leave their branches abandoned --
            # without this map every message would display as ENGINE.
            branch_ids = {r.branch_id for r in rows if r.branch_id}
            persona_by_branch: dict[str, str | None] = {}
            if branch_ids:
                from .db_models import VRInvestigationBranchRecord

                branch_rows = (await uow.session.exec(
                    select(VRInvestigationBranchRecord.id, VRInvestigationBranchRecord.persona_voice)
                    .where(VRInvestigationBranchRecord.id.in_(branch_ids))
                )).all()
                for br in branch_rows:
                    bid = br[0] if hasattr(br, "__getitem__") else br.id
                    voice = br[1] if hasattr(br, "__getitem__") else br.persona_voice
                    persona_by_branch[str(bid)] = voice or None

        items = [
            _message_summary(r, persona_voice=persona_by_branch.get(r.branch_id))
            for r in rows
        ]
        return DataEnvelope(
            data=items,
            meta=PaginatedMeta(total=int(total), offset=offset, limit=limit).model_dump(),
        )

    @router.post(
        "/investigations/{investigation_id}/report.pdf",
        response_model=TaskActionResponse,
        status_code=status.HTTP_202_ACCEPTED,
        summary=(
            "Queue the PDF report for an investigation. Returns 202 with "
            "a task id. The reporting worker calls the writer agent for "
            "prose synthesis and renders via ReportLab. Fetch "
            "GET /tasks/{task_id}/result for the filename and artifact id, "
            "then GET /tasks/{task_id}/artifact for the PDF."
        ),
    )
    @limiter.limit("10/minute")
    async def request_investigation_report(
        request: Request,
        investigation_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> TaskActionResponse:
        from aila.modules.vr.reporting.tasks import run_vr_investigation_report

        inv = await _load_investigation(investigation_id, auth)
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )
        task_queue = get_task_queue("vr", request)
        handle = await task_queue.submit(
            track="reporting",
            fn=run_vr_investigation_report,
            kwargs={"investigation_id": investigation_id},
            user_id=auth.user_id,
            group_id=auth.role,
            team_id=auth.team_id,
            icuhub_grant_id=await _root_icuhub_grant(auth),
            bypass_dedup=True,
        )
        return TaskActionResponse(task_id=handle.task_id, status="queued")

    @router.post(
        "/findings/{finding_id}/draft-poc",
        response_model=DataEnvelope[dict],
        summary=(
            "Trigger PocWriter to draft an exploit / PoC for this "
            "finding. Runs asynchronously via the VR worker; result "
            "lands on VRFindingRecord.poc_code when complete. Safe "
            "to call multiple times -- each call overwrites the "
            "previous draft."
        ),
        openapi_extra={"x-aila-delivery": "task"},
    )
    @limiter.limit("5/minute")
    async def trigger_poc_draft(
        request: Request,
        finding_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[dict]:
        del request

        from aila.modules.vr._task_queue import default_task_queue
        from aila.modules.vr.db_models import VRFindingRecord
        from aila.modules.vr.workflow.task import run_vr_draft_poc

        async with UnitOfWork() as uow:
            finding = (await uow.session.exec(
                _team_filter(
                    select(VRFindingRecord).where(VRFindingRecord.id == finding_id),
                    VRFindingRecord, auth,
                ),
            )).first()
        if finding is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Finding {finding_id} not found.",
            )
        task_queue = default_task_queue()
        handle = await task_queue.submit(
            track="vr",
            fn=run_vr_draft_poc,
            kwargs={
                "finding_id": finding_id,
                "investigation_id": finding.investigation_id_source or "",
            },
            user_id=auth.user_id,
            group_id="vr_poc_writer",
            team_id=auth.team_id,
            icuhub_grant_id=await _root_icuhub_grant(auth),
        )
        return DataEnvelope(data={
            "finding_id": finding_id,
            "task_id": str(getattr(handle, "task_id", "")),
            "status": "queued",
        })

    @router.get(
        "/investigations/{investigation_id}/messages/stream",
        summary="SSE stream of new investigation messages (live tail).",
        response_class=StreamingResponse,
        responses={
            200: {
                "description": "SSE event stream of new messages as they land.",
                "content": {"text/event-stream": {"schema": {"type": "string"}}},
            },
        },
    )
    @limiter.limit("30/minute")
    async def stream_investigation_messages(
        request: Request,
        investigation_id: str,
        branch_id: str | None = Query(default=None),
        since_iso: str | None = Query(
            default=None,
            description="ISO-8601 timestamp; only messages newer than this are streamed.",
        ),
        auth: AuthContext = Depends(require_auth),
    ) -> StreamingResponse:
        """SSE stream of new investigation messages.

        Polls the message table every ``_SSE_POLL_INTERVAL_S`` seconds for
        rows with ``created_at > cursor`` and emits each as a single
        ``data: <json>`` SSE event. Heartbeat every ``_SSE_HEARTBEAT_S``
        seconds. Terminates when the investigation reaches a terminal
        status or when the connection drops.
        """
        from aila.api.sse_gate import enforce_sse_cap

        # #60 global SSE ceiling: refuse new streams when ACTIVE_SSE is
        # at or above the configured cap.
        enforce_sse_cap()
        from .db_models import VRInvestigationMessageRecord, VRInvestigationRecord

        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == investigation_id,
                    ),
                    VRInvestigationRecord, auth,
                )
            )).first()
            if inv is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Investigation {investigation_id} not found.",
                )

        cursor = resolve_stream_cursor(since_iso, request.headers.get("last-event-id"))

        async def _generator() -> AsyncGenerator[str, None]:
            import json as _json

            # #60 global SSE ceiling: count this stream against ACTIVE_SSE
            # so enforce_sse_cap sees every live SSE connection.
            from aila.api.metrics import ACTIVE_SSE

            ACTIVE_SSE.inc()
            try:
              last_heartbeat = utc_now()
              local_cursor = cursor
              terminal = {
                  InvestigationStatus.COMPLETED.value,
                  InvestigationStatus.FAILED.value,
                  InvestigationStatus.ABANDONED.value,
              }

              yield 'event: open\ndata: {"connected":true}\n\n'

              while True:
                async with UnitOfWork() as poll_uow:
                    stmt = select(VRInvestigationMessageRecord).where(
                        VRInvestigationMessageRecord.investigation_id == investigation_id,
                        local_cursor.sql_after(
                            VRInvestigationMessageRecord.created_at,
                            VRInvestigationMessageRecord.id,
                        ),
                    )
                    if branch_id:
                        stmt = stmt.where(
                            VRInvestigationMessageRecord.branch_id == branch_id,
                        )
                    stmt = stmt.order_by(
                        VRInvestigationMessageRecord.created_at.asc(),
                        VRInvestigationMessageRecord.id.collate("C").asc(),
                    ).limit(_SSE_BATCH_LIMIT)
                    rows = (await poll_uow.session.exec(stmt)).all()

                    status_row = (await poll_uow.session.exec(
                        select(VRInvestigationRecord.status).where(
                            VRInvestigationRecord.id == investigation_id,
                        ),
                    )).first()

                    # Resolve the owning branch's persona per message so
                    # the live tail shows the agent name even for
                    # abandoned branches (completed investigations).
                    if rows:
                        from .db_models import VRInvestigationBranchRecord

                        _poll_branch_ids = {r.branch_id for r in rows if r.branch_id}
                        _persona_by_branch: dict[str, str | None] = {}
                        if _poll_branch_ids:
                            _poll_branch_rows = (await poll_uow.session.exec(
                                select(
                                    VRInvestigationBranchRecord.id,
                                    VRInvestigationBranchRecord.persona_voice,
                                ).where(
                                    VRInvestigationBranchRecord.id.in_(_poll_branch_ids),
                                )
                            )).all()
                            for _br in _poll_branch_rows:
                                _bid = _br[0] if hasattr(_br, "__getitem__") else _br.id
                                _voice = _br[1] if hasattr(_br, "__getitem__") else _br.persona_voice
                                _persona_by_branch[str(_bid)] = _voice or None
                    else:
                        _persona_by_branch = {}

                for row in rows:
                    # A single row that fails to project or serialize MUST
                    # NOT kill the generator -- otherwise one bad message
                    # closes the stream and the investigation stops live-
                    # refreshing entirely. Build the event defensively; on
                    # failure log (ASCII-only, cp1252-safe) and skip the row.
                    event_data: str | None = None
                    try:
                        summary = _message_summary(
                            row,
                            persona_voice=_persona_by_branch.get(row.branch_id),
                        )
                        # Discriminate operator-steering messages from agent
                        # turns so the consumer can branch on the typed event
                        # name without parsing the payload (08_FRONTEND_UX.md).
                        is_operator = row.sender_kind == SenderKind.OPERATOR.value
                        event_type = (
                            VREventType.OPERATOR_STEERING
                            if is_operator
                            else VREventType.MESSAGE_CREATED
                        )
                        envelope = VREventEnvelope(
                            type=event_type,
                            ts=(
                                row.created_at.isoformat()
                                if row.created_at else utc_now().isoformat()
                            ),
                            investigation_id=investigation_id,
                            branch_id=row.branch_id,
                            payload=summary.model_dump(mode="json"),
                        )
                        event_data = (
                            f"id: {format_event_id(row.created_at, row.id)}\n"
                            f"event: {event_type.value}\n"
                            f"data: {_json.dumps(envelope.model_dump(mode='json'))}\n\n"
                        )
                    except (ValidationError, ValueError, TypeError, KeyError, AttributeError):
                        _log.warning(
                            "vr.sse: skipping unserializable message row id=%s "
                            "inv=%s -- live tail continues",
                            getattr(row, "id", "?"), investigation_id,
                        )
                    if event_data is not None:
                        yield event_data
                    # Advance the cursor past this row whether or not it
                    # serialized, so a bad row is skipped for good instead of
                    # re-crashing / re-logging on every poll.
                    local_cursor = local_cursor.advanced_to(row.created_at, row.id)

                now = utc_now()
                if (now - last_heartbeat).total_seconds() >= _SSE_HEARTBEAT_S:
                    heartbeat_env = VREventEnvelope(
                        type=VREventType.HEARTBEAT,
                        ts=now.isoformat(),
                        investigation_id=investigation_id,
                    )
                    yield (
                        "event: heartbeat\n"
                        f"data: {_json.dumps(heartbeat_env.model_dump(mode='json'))}\n\n"
                    )
                    last_heartbeat = now

                if status_row in terminal and not rows:
                    done_env = VREventEnvelope(
                        type=VREventType.DONE,
                        ts=now.isoformat(),
                        investigation_id=investigation_id,
                        payload={"status": status_row},
                    )
                    yield (
                        "event: done\n"
                        f"data: {_json.dumps(done_env.model_dump(mode='json'))}\n\n"
                    )
                    return

                await asyncio.sleep(_SSE_POLL_INTERVAL_S)
            finally:
                ACTIVE_SSE.dec()

        return StreamingResponse(
            _generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "X-Accel-Buffering": "no",
            },
        )
    @router.get(
        "/investigations/{investigation_id}/branches",
        response_model=DataEnvelope[list[VRBranchSummary]],
        summary="List branches for an investigation.",
    )
    @limiter.limit("120/minute")
    async def list_investigation_branches(
        request: Request,
        investigation_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[list[VRBranchSummary]]:
        del request
        inv = await _load_investigation(investigation_id, auth)
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )

        from .db_models import VRInvestigationBranchRecord

        async with UnitOfWork() as uow:
            # status != 'abandoned' mirrors the platform helper
            # aila.platform.services.branch_cleanup.count_live_branches;
            # this endpoint needs the full rows, not just a count, so it
            # inlines the same predicate rather than calling the helper.
            rows = (await uow.session.exec(
                select(VRInvestigationBranchRecord)
                .where(
                    VRInvestigationBranchRecord.investigation_id == investigation_id,
                    VRInvestigationBranchRecord.status != "abandoned",
                )
                .order_by(VRInvestigationBranchRecord.created_at.asc())
            )).all()
            branch_ids = [r.id for r in rows]
            cursors_by_run: dict[str, tuple[str | None, str | None]] = {}
            if branch_ids:
                cursor_rows = (await uow.session.exec(
                    select(
                        WorkflowStateCursor.run_id,
                        WorkflowStateCursor.current_state,
                        WorkflowStateCursor.archived_state,
                    ).where(WorkflowStateCursor.run_id.in_(branch_ids))
                )).all()
                for cr in cursor_rows:
                    run_id = cr[0] if hasattr(cr, "__getitem__") else cr.run_id
                    cur = cr[1] if hasattr(cr, "__getitem__") else cr.current_state
                    arc = cr[2] if hasattr(cr, "__getitem__") else cr.archived_state
                    cursors_by_run[str(run_id)] = (cur, arc)

        return DataEnvelope(data=[
            _branch_summary(
                r,
                cursor_state=cursors_by_run.get(r.id, (None, None))[0],
                cursor_archived_state=cursors_by_run.get(r.id, (None, None))[1],
            )
            for r in rows
        ])

    @router.get(
        "/investigations/{investigation_id}/dispatch",
        response_model=DataEnvelope[dict],
        summary=(
            "Dispatch-hub state for the X-Ray page: ordered phase catalog "
            "plus visited/current/last aggregated across the "
            "investigation's live branches."
        ),
    )
    @limiter.limit("120/minute")
    async def get_investigation_dispatch(
        request: Request,
        investigation_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[dict]:
        del request
        # Deferred import: workflow.definitions_hub pulls the VR loop /
        # setup state graph which in turn imports back into the module's
        # task registry. Top-level import here would tighten the module
        # startup cycle; the neighbouring investigation routes take the
        # same deferred posture for the same reason.
        from .workflow.definitions_hub import VR_HUB_PHASES

        phase_names = {p.name for p in VR_HUB_PHASES}
        phases_payload = [
            {"id": p.name, "capability": p.capability, "trust": p.trust}
            for p in VR_HUB_PHASES
        ]

        inv = await _load_investigation(investigation_id, auth)
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )

        # WorkflowStateCursor.run_id is the ARQ task uuid, NOT branch.id
        # (RFC-02 cursor keying fix noted on the model). The denormalised
        # ``investigation_id`` column is the correct join key here; it
        # covers every cursor belonging to this investigation, including
        # the pre-branch setup cursor that has no branch_id yet.
        async with UnitOfWork() as uow:
            cursor_rows = list((await uow.session.exec(
                select(WorkflowStateCursor).where(
                    WorkflowStateCursor.investigation_id == investigation_id,
                )
            )).all())

        visited_set: set[str] = set()
        current_set: set[str] = set()
        last: str | None = None
        reason: str | None = None
        phase_trust: str | None = None
        replan_relax = False
        budget_exhausted = False
        newest_ts = None

        for cur in cursor_rows:
            state_input = cur.state_input if isinstance(cur.state_input, dict) else {}
            visited_val = state_input.get("_dispatch_visited")
            if isinstance(visited_val, list):
                for v in visited_val:
                    if isinstance(v, str):
                        visited_set.add(v)
            if isinstance(cur.current_state, str) and cur.current_state in phase_names:
                current_set.add(cur.current_state)
            ts = cur.updated_at
            if ts is not None and (newest_ts is None or ts > newest_ts):
                newest_ts = ts
                last_val = state_input.get("_dispatch_last")
                last = last_val if isinstance(last_val, str) else None
                reason_val = state_input.get("_dispatch_reason")
                reason = reason_val if isinstance(reason_val, str) else None
                trust_val = state_input.get("_dispatch_phase_trust")
                phase_trust = trust_val if isinstance(trust_val, str) else None
                replan_relax = bool(state_input.get("_dispatch_replan_relax", False))
                budget_exhausted = bool(state_input.get("_budget_exhausted", False))

        return DataEnvelope(data={
            "phases": phases_payload,
            "visited": sorted(visited_set),
            "current": sorted(current_set),
            "last": last,
            "reason": reason,
            "phase_trust": phase_trust,
            "replan_relax": replan_relax,
            "budget_exhausted": budget_exhausted,
        })

    @router.get(
        "/investigations/{investigation_id}/ledger",
        response_model=DataEnvelope[list[dict]],
        summary=(
            "Investigation ledger (oldest-first): discoveries, requests, "
            "decisions, notes, and objectives with a human-readable text "
            "field for the X-Ray timeline."
        ),
    )
    @limiter.limit("120/minute")
    async def get_investigation_ledger(
        request: Request,
        investigation_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[list[dict]]:
        del request
        from aila.platform.services.ledger import LedgerService

        inv = await _load_investigation(investigation_id, auth)
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )

        rows = await LedgerService().read_general(investigation_id, limit=10_000)

        # F2 latent-by-design: two shapes surfaced by this endpoint are
        # currently zero across the production corpus and expected to
        # stay that way until later phases wire their producers.
        #   1. ``objective_key`` is threaded through on every row but no
        #      state transition emits ledger rows keyed by objective
        #      today; the column is reserved so the shared LedgerService
        #      row shape does not have to break when objective-scoped
        #      notes start landing. Ledger rows without an objective
        #      correctly report ``objective_key: null``.
        #   2. Supersede chains on ledger entries (a superseded row
        #      pointing at its replacement) are not modeled here. Outcome
        #      supersede is tracked on ``VRInvestigationOutcomeRecord``
        #      via ``superseded_at`` (dispatcher path); ledger rows are
        #      append-only and never rewritten, so a chain field would
        #      always be null. If/when a supersede producer is wired for
        #      ledger notes, add the pointer column then; do NOT emit a
        #      speculative empty ``superseded_by`` on every row.
        items: list[dict[str, Any]] = []
        _text_keys = ("note", "summary", "rationale", "claim", "directive")
        for row in rows:
            payload = row.get("payload")
            if not isinstance(payload, dict):
                payload = {}
            intent = payload.get("intent")
            target_capability = payload.get("target_capability")
            text: str = ""
            for key in _text_keys:
                val = payload.get(key)
                if isinstance(val, str) and val.strip():
                    text = val
                    break
            if not text:
                try:
                    text = _json.dumps(payload, separators=(",", ":"), sort_keys=True)
                except (TypeError, ValueError):
                    text = ""
            created_at = row.get("created_at")
            # Decision rows name the request they vote on; the X-Ray oracle
            # panel folds these into a per-request ratified/rejected state.
            is_decision = row.get("kind") == "decision"
            decision_target = payload.get("target") if is_decision else None
            decision_approved = payload.get("approved") if is_decision else None
            items.append({
                "id": row.get("id"),
                "kind": row.get("kind"),
                "intent": intent if isinstance(intent, str) else None,
                "decision_target": (
                    decision_target if isinstance(decision_target, int) else None
                ),
                "decision_approved": (
                    decision_approved if isinstance(decision_approved, bool) else None
                ),
                "objective_key": row.get("objective_key"),
                "author_branch_id": row.get("author_branch_id"),
                "owner_branch_id": row.get("owner_branch_id"),
                "status": row.get("status"),
                "target_capability": (
                    target_capability if isinstance(target_capability, str) else None
                ),
                "text": text,
                "created_at": created_at.isoformat() if created_at is not None
                              and hasattr(created_at, "isoformat") else created_at,
            })

        return DataEnvelope(data=items)

    @router.post(
        "/investigations/{investigation_id}/ledger/requests/{request_id}/decision",
        response_model=DataEnvelope[dict],
        status_code=status.HTTP_201_CREATED,
        summary=(
            "Record an operator vote on a ledger request as one of the "
            "investigation's branches. The dispatch hub applies the "
            "request's effect on its next visit once it is ratified."
        ),
    )
    @limiter.limit("30/minute")
    async def decide_ledger_request(
        request: Request,
        investigation_id: str,
        request_id: int,
        body: _LedgerDecisionBody,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[dict]:
        del request
        from aila.platform.services.audit import record_audit_event
        from aila.platform.services.ledger import LedgerPermissionError
        from aila.platform.services.oracle import Oracle, OracleError

        inv = await _load_investigation(investigation_id, auth)
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )
        oracle = Oracle()
        async with UnitOfWork() as uow:
            branch = (await uow.session.exec(
                select(VRInvestigationBranchRecord)
                .where(VRInvestigationBranchRecord.id == body.approver_branch_id)
                .where(
                    VRInvestigationBranchRecord.investigation_id
                    == investigation_id,
                ),
            )).first()
            if branch is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=(
                        f"Branch {body.approver_branch_id} not found on "
                        f"investigation {investigation_id}."
                    ),
                )
            try:
                decision_id = await oracle.record_decision(
                    investigation_id,
                    request_id,
                    body.approver_branch_id,
                    approve=body.approve,
                    session=uow.session,
                )
            except OracleError as exc:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND, detail=str(exc),
                ) from exc
            except LedgerPermissionError as exc:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT, detail=str(exc),
                ) from exc
            record_audit_event(
                uow.session,
                run_id=investigation_id,
                stage="vr",
                action=(
                    "ledger_request_approved" if body.approve
                    else "ledger_request_rejected"
                ),
                target=f"ledger_request:{request_id}",
                user_id=auth.user_id,
                team_id=auth.team_id,
                details={
                    "investigation_id": investigation_id,
                    "request_id": request_id,
                    "decision_id": decision_id,
                    "approver_branch_id": body.approver_branch_id,
                    "approved": body.approve,
                    "reason": body.reason,
                },
            )
            await uow.session.commit()
            ratified = await oracle.is_ratified(
                investigation_id, request_id, session=uow.session,
            )

        return DataEnvelope(data={
            "decision_id": decision_id,
            "request_id": request_id,
            "approver_branch_id": body.approver_branch_id,
            "approved": body.approve,
            "ratified": ratified,
        })

    @router.get(
        "/investigations/{investigation_id}/mcp-calls",
        response_model=DataEnvelope[list[dict]],
        summary=(
            "Per-investigation MCP call log (oldest-first, capped at 500) "
            "including branch/turn join-keys for the X-Ray timing view."
        ),
    )
    @limiter.limit("120/minute")
    async def get_investigation_mcp_calls(
        request: Request,
        investigation_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[list[dict]]:
        del request
        from aila.platform.mcp.call_log_record import McpCallLogRecord

        inv = await _load_investigation(investigation_id, auth)
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )

        async with UnitOfWork() as uow:
            rows = (await uow.session.exec(
                select(McpCallLogRecord)
                .where(McpCallLogRecord.module_scope == "vr")
                .where(McpCallLogRecord.investigation_id == investigation_id)
                .order_by(McpCallLogRecord.called_at.asc())  # type: ignore[union-attr]
                .limit(500)
            )).all()

        items = [
            {
                "id": r.id,
                "server_id": r.server_id,
                "action": r.action,
                "status": r.status,
                "http_status": r.http_status,
                "latency_ms": r.latency_ms,
                "error_excerpt": r.error_excerpt,
                "args": r.args,
                "result_bytes": r.result_bytes,
                "error_kind": r.error_kind,
                "cached": r.cached,
                "branch_id": r.branch_id,
                "turn_number": r.turn_number,
                "called_at": r.called_at.isoformat() if r.called_at else None,
            }
            for r in rows
        ]
        return DataEnvelope(data=items)

    @router.get(
        "/investigations/{investigation_id}/outcomes",
        response_model=DataEnvelope[list[VROutcomeSummary]],
        summary="List outcomes for an investigation.",
    )
    @limiter.limit("120/minute")
    async def list_investigation_outcomes(
        request: Request,
        investigation_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[list[VROutcomeSummary]]:
        del request
        inv = await _load_investigation(investigation_id, auth)
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )
        from .db_models import VRInvestigationOutcomeRecord
        from .services.discovery_outcomes import project_discovery_outcomes

        async with UnitOfWork() as uow:
            created = await project_discovery_outcomes(
                investigation_id, session=uow.session,
            )
            if created:
                await uow.session.commit()
            rows = (await uow.session.exec(
                select(VRInvestigationOutcomeRecord)
                .where(VRInvestigationOutcomeRecord.investigation_id == investigation_id)
                .order_by(VRInvestigationOutcomeRecord.created_at.asc())
            )).all()
            vote_counts, quorum_k = await _outcome_vote_counts(
                uow.session,
                investigation_id=investigation_id,
                outcome_ids=[r.id for r in rows],
            )

        return DataEnvelope(data=[
            _outcome_summary(
                r,
                approve_count=vote_counts.get(r.id, {}).get("approve", 0),
                reject_count=vote_counts.get(r.id, {}).get("reject", 0),
                request_edit_count=vote_counts.get(r.id, {}).get("request_edit", 0),
                abstain_count=vote_counts.get(r.id, {}).get("abstain", 0),
                quorum_k=quorum_k,
            )
            for r in rows
        ])

    @router.post(
        "/investigations/{investigation_id}/outcomes/{outcome_id}/reviews",
        response_model=DataEnvelope[VROutcomeReviewSummary],
        status_code=status.HTTP_201_CREATED,
        summary=(
            "Submit a sibling review on a draft outcome. Quorum is "
            "evaluated after the upsert; when state flips to APPROVED "
            "the dispatcher is fired automatically and remaining active "
            "sibling branches are halted."
        ),
    )
    @limiter.limit("60/minute")
    async def create_outcome_review(
        request: Request,
        investigation_id: str,
        outcome_id: str,
        body: VROutcomeReviewCreate,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VROutcomeReviewSummary]:
        del request
        inv = await _load_investigation(investigation_id, auth)
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )
        # #57: cross-check that the outcome actually belongs to this
        # investigation. Without this the URL's investigation_id would
        # only prove the caller owns some investigation while the
        # outcome_id could point at another team's outcome, letting a
        # caller cast a vote on a cross-team draft. Mirror the shape
        # used by promote_outcome_to_finding above.
        async with UnitOfWork() as uow:
            oc = (await uow.session.exec(
                select(VRInvestigationOutcomeRecord)
                .where(VRInvestigationOutcomeRecord.id == outcome_id)
                .where(
                    VRInvestigationOutcomeRecord.investigation_id
                    == investigation_id,
                ),
            )).first()
        if oc is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=(
                    f"Outcome {outcome_id} not found on investigation "
                    f"{investigation_id}."
                ),
            )
        review_principal = None
        if body.icuhub_grant_id is not None:
            if auth.auth_type != "user":
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="API-key reviews cannot carry a personal ICUHUB grant.",
                )
            from aila.platform.services.icuhub import (
                IcuHubPrincipalError,
                resolve_icuhub_principal,
            )

            try:
                review_principal = await resolve_icuhub_principal(
                    auth.user_id,
                    team_id=auth.team_id,
                    grant_id=body.icuhub_grant_id,
                )
            except IcuHubPrincipalError as exc:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=str(exc),
                ) from exc

        from .services.outcome_review import (
            OUTCOME_STATE_APPROVED,
            evaluate_quorum,
            upsert_review,
        )

        try:
            row = await upsert_review(
                outcome_id=outcome_id,
                reviewer_branch_id=body.reviewer_branch_id,
                vote=body.vote,
                comment=body.comment,
                suggested_edits=body.suggested_edits,
            )
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(exc),
            ) from exc

        # Evaluate quorum after every review insert. When the state
        # flips to APPROVED, fire the dispatcher inline so the outcome
        # ships immediately rather than waiting for the next worker
        # poll. Best-effort: dispatch errors are logged but don't
        # roll back the review.
        try:
            quorum = await evaluate_quorum(outcome_id)
        except (OSError, TimeoutError, RuntimeError, ValueError):
            quorum = None

        if quorum is not None and quorum.new_state == OUTCOME_STATE_APPROVED:
            try:
                from aila.platform.services.factory import ServiceFactory
                from aila.platform.services.icuhub import bind_icuhub_principal

                from .agents.outcome_dispatcher import OutcomeDispatcher
                dispatcher = OutcomeDispatcher(
                    knowledge=ServiceFactory().knowledge,
                )
                async with bind_icuhub_principal(review_principal):
                    await dispatcher.dispatch(
                        outcome_id,
                        user_id=auth.user_id,
                        icuhub_grant_id=body.icuhub_grant_id,
                    )
            except (OSError, TimeoutError, RuntimeError, ValueError):
                pass  # logged inside dispatcher

        import json as _json
        return DataEnvelope(data=VROutcomeReviewSummary(
            id=row.id,
            outcome_id=row.outcome_id,
            reviewer_branch_id=row.reviewer_branch_id,
            reviewer_persona=row.reviewer_persona,
            vote=row.vote,
            comment=row.comment,
            suggested_edits=_json.loads(row.suggested_edits_json or "{}"),
            created_at=row.created_at,
        ))

    @router.get(
        "/investigations/{investigation_id}/outcomes/{outcome_id}/reviews",
        response_model=DataEnvelope[list[VROutcomeReviewSummary]],
        summary=(
            "List sibling reviews for one outcome (most recent first). "
            "Vote counts are surfaced via the outcome summary itself; "
            "this endpoint returns the per-review detail including "
            "comments and suggested edits."
        ),
    )
    @limiter.limit("120/minute")
    async def list_outcome_reviews(
        request: Request,
        investigation_id: str,
        outcome_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[list[VROutcomeReviewSummary]]:
        del request
        inv = await _load_investigation(investigation_id, auth)
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )
        import json as _json

        from .db_models import VRInvestigationOutcomeReviewRecord

        async with UnitOfWork() as uow:
            # #57: cross-check the outcome-to-investigation link before
            # returning reviews. Without this a caller who owns any
            # investigation could probe reviews on any team's outcome
            # by supplying a foreign outcome_id in the URL.
            oc = (await uow.session.exec(
                select(VRInvestigationOutcomeRecord)
                .where(VRInvestigationOutcomeRecord.id == outcome_id)
                .where(
                    VRInvestigationOutcomeRecord.investigation_id
                    == investigation_id,
                ),
            )).first()
            if oc is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=(
                        f"Outcome {outcome_id} not found on investigation "
                        f"{investigation_id}."
                    ),
                )
            rows = (await uow.session.exec(
                select(VRInvestigationOutcomeReviewRecord)
                .where(
                    VRInvestigationOutcomeReviewRecord.outcome_id == outcome_id,
                )
                .order_by(VRInvestigationOutcomeReviewRecord.created_at.desc())
            )).all()

        return DataEnvelope(data=[
            VROutcomeReviewSummary(
                id=r.id,
                outcome_id=r.outcome_id,
                reviewer_branch_id=r.reviewer_branch_id,
                reviewer_persona=r.reviewer_persona,
                vote=r.vote,
                comment=r.comment,
                suggested_edits=_json.loads(r.suggested_edits_json or "{}"),
                created_at=r.created_at,
            )
            for r in rows
        ])

    @router.get(
        "/investigations/{investigation_id}/hypotheses",
        response_model=DataEnvelope[list[HypothesisProjection]],
        summary=(
            "Aggregate live + rejected hypotheses across the "
            "investigation's branches (08_FRONTEND_UX.md §2.3)."
        ),
    )
    @limiter.limit("60/minute")
    async def list_investigation_hypotheses(
        request: Request,
        investigation_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[list[HypothesisProjection]]:
        del request
        import json as _json

        inv = await _load_investigation(investigation_id, auth)
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )
        from .db_models import VRInvestigationBranchRecord

        async with UnitOfWork() as uow:
            rows = (await uow.session.exec(
                select(VRInvestigationBranchRecord).where(
                    VRInvestigationBranchRecord.investigation_id
                    == investigation_id,
                )
            )).all()

        # hyp id → projection (built up as we walk branches)
        live_branches: dict[str, list[str]] = {}
        rejected_branches: dict[str, list[str]] = {}
        resolved_branches: dict[str, list[str]] = {}
        claims: dict[str, dict[str, str]] = {}
        rejection_reasons: dict[str, str] = {}
        resolution_notes: dict[str, str] = {}

        for b in rows:
            try:
                state = _json.loads(b.case_state_json or "{}")
            except (ValueError, TypeError):
                continue
            for h in state.get("hypotheses", []) or []:
                hid = h.get("id")
                if not hid:
                    continue
                live_branches.setdefault(hid, []).append(b.id)
                claims.setdefault(hid, {
                    "claim": h.get("claim", ""),
                    "why_plausible": h.get("why_plausible", ""),
                    "kill_criterion": h.get("kill_criterion", ""),
                    "confirmed_by": h.get("confirmed_by", "") or "",
                })
                # A later branch may carry the confirmation even when the
                # first branch that hosted the id did not: fill it in on
                # any pass that has a non-empty provenance.
                if h.get("confirmed_by") and not claims[hid].get("confirmed_by"):
                    claims[hid]["confirmed_by"] = h["confirmed_by"]
            for h in state.get("rejected", []) or []:
                hid = h.get("id")
                if not hid:
                    continue
                rejected_branches.setdefault(hid, []).append(b.id)
                claims.setdefault(hid, {
                    "claim": h.get("claim", ""),
                    "why_plausible": "",
                    "kill_criterion": "",
                })
                if h.get("reason"):
                    rejection_reasons.setdefault(hid, h["reason"])
            for h in state.get("resolved", []) or []:
                hid = h.get("id")
                if not hid:
                    continue
                resolved_branches.setdefault(hid, []).append(b.id)
                claims.setdefault(hid, {
                    "claim": h.get("claim", ""),
                    "why_plausible": "",
                    "kill_criterion": "",
                })
                if h.get("note"):
                    resolution_notes.setdefault(hid, h["note"])

        all_ids = set(live_branches) | set(rejected_branches) | set(resolved_branches)
        items: list[HypothesisProjection] = []
        for hid in sorted(all_ids):
            live = live_branches.get(hid, [])
            rejected = rejected_branches.get(hid, [])
            resolved = resolved_branches.get(hid, [])
            # State precedence:
            #   live + (rejected or resolved on other branch) → MIXED
            #   any rejected and nothing else → REJECTED
            #   any resolved and nothing else → RESOLVED
            #   live only → LIVE
            #   rejected + resolved (no live) → REJECTED (more specific)
            distinct_states = (
                (1 if live else 0)
                + (1 if rejected else 0)
                + (1 if resolved else 0)
            )
            if distinct_states >= 2:
                hstate = HypothesisState.MIXED
            elif rejected:
                hstate = HypothesisState.REJECTED
            elif resolved:
                hstate = HypothesisState.RESOLVED
            else:
                hstate = HypothesisState.LIVE
            c = claims.get(hid, {})
            items.append(HypothesisProjection(
                id=hid,
                claim=c.get("claim", ""),
                why_plausible=c.get("why_plausible", ""),
                kill_criterion=c.get("kill_criterion", ""),
                confirmed_by=c.get("confirmed_by", ""),
                state=hstate,
                rejection_reason=rejection_reasons.get(hid),
                resolution_note=resolution_notes.get(hid),
                live_in_branches=live,
                rejected_in_branches=rejected,
                resolved_in_branches=resolved,
            ))

        return DataEnvelope(data=items)

    @router.get(
        "/investigations/{investigation_id}/evidence-graph",
        response_model=DataEnvelope[EvidenceGraphSnapshot],
        summary=(
            "Server-side computed evidence graph for one investigation "
            "with deterministic layout (08_FRONTEND_UX.md §1.9)."
        ),
    )
    @limiter.limit("60/minute")
    async def get_evidence_graph(
        request: Request,
        investigation_id: str,
        layout: str = Query(default="concentric", pattern="^(concentric|grid|radial)$"),
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[EvidenceGraphSnapshot]:
        del request
        from .db_models import (
            VRInvestigationBranchRecord,
            VRInvestigationOutcomeRecord,
        )
        from .services.evidence_graph import build_evidence_graph_snapshot

        inv = await _load_investigation(investigation_id, auth)
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )

        async with UnitOfWork() as uow:
            branches = (await uow.session.exec(
                select(VRInvestigationBranchRecord).where(
                    VRInvestigationBranchRecord.investigation_id
                    == investigation_id,
                )
            )).all()
            outcomes = (await uow.session.exec(
                select(VRInvestigationOutcomeRecord).where(
                    VRInvestigationOutcomeRecord.investigation_id
                    == investigation_id,
                )
            )).all()

        snapshot = build_evidence_graph_snapshot(
            investigation_id=investigation_id,
            inv_status=inv.status,
            inv_linked_finding_ids_json=inv.linked_finding_ids_json,
            branches=list(branches),
            outcomes=list(outcomes),
            layout=layout,
        )
        return DataEnvelope(data=snapshot)

    @router.get(
        "/investigations/{investigation_id}/observable",
        response_model=DataEnvelope[dict[str, Any]],
        summary=(
            "Full, untruncated value of one case-state observable "
            "(MCP tool reading) by key. Backs the evidence-graph "
            "fetch-on-click so the snapshot never carries a preview."
        ),
    )
    @limiter.limit("60/minute")
    async def get_observable(
        request: Request,
        investigation_id: str,
        key: str = Query(
            ...,
            description=(
                "Observable key from an evidence node, e.g. "
                "audit_mcp.read_function.source.<fn>."
            ),
        ),
        branch_id: str | None = Query(default=None),
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[dict[str, Any]]:
        del request
        import json as _json

        from .db_models import VRInvestigationBranchRecord

        inv = await _load_investigation(investigation_id, auth)
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )
        async with UnitOfWork() as uow:
            stmt = select(VRInvestigationBranchRecord).where(
                VRInvestigationBranchRecord.investigation_id == investigation_id,
            )
            if branch_id:
                stmt = stmt.where(VRInvestigationBranchRecord.id == branch_id)
            branches = (await uow.session.exec(stmt)).all()

        found = False
        value: Any = None
        source_branch: str | None = None
        for b in branches:
            try:
                parsed = _json.loads(b.case_state_json or "{}")
            except (_json.JSONDecodeError, TypeError):
                parsed = {}
            obs = parsed.get("observables") if isinstance(parsed, dict) else None
            if isinstance(obs, dict) and key in obs:
                value = obs[key]
                source_branch = b.id
                found = True
                break
        if not found:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=(
                    f"Observable {key!r} not found for investigation "
                    f"{investigation_id}."
                ),
            )
        return DataEnvelope(
            data={"key": key, "branch_id": source_branch, "value": value},
        )



    # ── Branch operations (M3.R-5, D-41) ──────────────────────────────

    async def _load_branch_or_404(
        investigation_id: str, branch_id: str, auth: AuthContext,
    ) -> tuple[Any, Any]:
        from .db_models import VRInvestigationBranchRecord, VRInvestigationRecord

        async with UnitOfWork() as uow:
            inv = (await uow.session.exec(
                _team_filter(
                    select(VRInvestigationRecord).where(
                        VRInvestigationRecord.id == investigation_id,
                    ),
                    VRInvestigationRecord, auth,
                )
            )).first()
            if inv is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Investigation {investigation_id} not found.",
                )
            branch = (await uow.session.exec(
                select(VRInvestigationBranchRecord).where(
                    VRInvestigationBranchRecord.id == branch_id,
                    VRInvestigationBranchRecord.investigation_id == investigation_id,
                )
            )).first()
            if branch is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Branch {branch_id} not found in investigation {investigation_id}.",
                )
            return inv, branch


    async def _wrap_branch_op_call(
        coro: Any, op_name: str,
    ) -> DataEnvelope[dict]:
        from aila.modules.vr.agents.branch_manager import BranchManagerError

        try:
            result = await coro
        except BranchManagerError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"{op_name}: {exc}",
            ) from exc
        return DataEnvelope(data={
            "op": result.op.value,
            "investigation_id": result.investigation_id,
            "primary_branch_id": result.primary_branch_id,
            "new_branch_id": result.new_branch_id,
            "affected_branch_ids": result.affected_branch_ids or [],
            "reason": result.reason,
        })

    @router.post(
        "/investigations/{investigation_id}/branches/{branch_id}/fork",
        response_model=DataEnvelope[dict],
        status_code=status.HTTP_201_CREATED,
        summary="Fork an ACTIVE branch into a new child branch.",
    )
    @limiter.limit("30/minute")
    async def fork_branch(
        request: Request,
        investigation_id: str,
        branch_id: str,
        body: _ForkBody,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[dict]:
        del request
        from aila.modules.vr.agents.branch_manager import BranchManager

        await _load_branch_or_404(investigation_id, branch_id, auth)
        mgr = BranchManager(investigation_id=investigation_id)
        return await _wrap_branch_op_call(
            mgr.fork(
                parent_branch_id=branch_id,
                persona_voice=body.persona_voice.value if body.persona_voice else None,
                fork_reason=body.reason,
                at_turn=body.at_turn,
            ),
            "fork",
        )

    @router.post(
        "/investigations/{investigation_id}/branches/{branch_id}/merge",
        response_model=DataEnvelope[dict],
        summary="Merge two ACTIVE branches into a new branch.",
    )
    @limiter.limit("30/minute")
    async def merge_branches(
        request: Request,
        investigation_id: str,
        branch_id: str,
        body: _MergeBody,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[dict]:
        del request
        from aila.modules.vr.agents.branch_manager import BranchManager

        await _load_branch_or_404(investigation_id, branch_id, auth)
        await _load_branch_or_404(investigation_id, body.other_branch_id, auth)
        mgr = BranchManager(investigation_id=investigation_id)
        return await _wrap_branch_op_call(
            mgr.merge(
                branch_a_id=branch_id,
                branch_b_id=body.other_branch_id,
                merge_reason=body.reason,
            ),
            "merge",
        )

    @router.post(
        "/investigations/{investigation_id}/branches/{branch_id}/promote",
        response_model=DataEnvelope[dict],
        summary="Promote branch to authoritative; sibling ACTIVE branches → ABANDONED.",
    )
    @limiter.limit("30/minute")
    async def promote_branch(
        request: Request,
        investigation_id: str,
        branch_id: str,
        body: _BranchOpBody,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[dict]:
        del request
        from aila.modules.vr.agents.branch_manager import BranchManager

        await _load_branch_or_404(investigation_id, branch_id, auth)
        mgr = BranchManager(investigation_id=investigation_id)
        return await _wrap_branch_op_call(
            mgr.promote(branch_id=branch_id, reason=body.reason),
            "promote",
        )

    @router.post(
        "/investigations/{investigation_id}/branches/{branch_id}/abandon",
        response_model=DataEnvelope[dict],
        summary="Close a branch without promotion.",
    )
    @limiter.limit("30/minute")
    async def abandon_branch(
        request: Request,
        investigation_id: str,
        branch_id: str,
        body: _BranchOpBody,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[dict]:
        del request
        from aila.modules.vr.agents.branch_manager import BranchManager

        await _load_branch_or_404(investigation_id, branch_id, auth)
        mgr = BranchManager(investigation_id=investigation_id)
        return await _wrap_branch_op_call(
            mgr.abandon(branch_id=branch_id, reason=body.reason),
            "abandon",
        )

    @router.post(
        "/investigations/{investigation_id}/branches/{branch_id}/pause",
        response_model=DataEnvelope[dict],
        summary="Pause a branch (status ACTIVE → PAUSED).",
    )
    @limiter.limit("30/minute")
    async def pause_branch(
        request: Request,
        investigation_id: str,
        branch_id: str,
        body: _BranchOpBody,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[dict]:
        del request
        from aila.modules.vr.agents.branch_manager import BranchManager
        from aila.platform.services.audit import AuditActor

        await _load_branch_or_404(investigation_id, branch_id, auth)
        mgr = BranchManager(investigation_id=investigation_id)
        return await _wrap_branch_op_call(
            mgr.pause(
                branch_id=branch_id,
                actor=AuditActor(
                    stage="vr", user_id=auth.user_id, team_id=auth.team_id,
                ),
                reason=body.reason,
            ),
            "pause",
        )

    @router.post(
        "/investigations/{investigation_id}/branches/{branch_id}/resume",
        response_model=DataEnvelope[dict],
        summary="Resume a PAUSED branch (status PAUSED → ACTIVE).",
    )
    @limiter.limit("30/minute")
    async def resume_branch(
        request: Request,
        investigation_id: str,
        branch_id: str,
        body: _BranchOpBody,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[dict]:
        del request
        from aila.modules.vr.agents.branch_manager import BranchManager
        from aila.platform.services.audit import AuditActor

        await _load_branch_or_404(investigation_id, branch_id, auth)
        mgr = BranchManager(investigation_id=investigation_id)
        return await _wrap_branch_op_call(
            mgr.resume(
                branch_id=branch_id,
                actor=AuditActor(
                    stage="vr", user_id=auth.user_id, team_id=auth.team_id,
                ),
                reason=body.reason,
            ),
            "resume",
        )

    # ── Pattern catalog (Knowledge Transfer plan GA-41 / GA-44) ────────

    @router.post(
        "/patterns",
        response_model=DataEnvelope[VRPatternSummary],
        status_code=status.HTTP_201_CREATED,
        summary="Create a pattern (operator-manual entry path).",
    )
    @limiter.limit("30/minute")
    async def create_pattern(
        request: Request,
        body: VRPatternCreate,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRPatternSummary]:
        del request
        from aila.modules.vr.services import PatternStore
        from aila.platform.services.knowledge import KnowledgeService

        store = PatternStore(knowledge=KnowledgeService())
        try:
            summary = await store.create(body, team_id=auth.team_id)
        except (OSError, RuntimeError, ValueError) as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Failed to create pattern: {exc}",
            ) from exc
        return DataEnvelope(data=summary)

    @router.get(
        "/patterns",
        response_model=DataEnvelope[list[VRPatternSummary]],
        summary="List patterns (filterable by workspace/kind/status/scope).",
    )
    @limiter.limit("60/minute")
    async def list_patterns(
        request: Request,
        workspace_id: str | None = Query(default=None),
        kind: PatternKind | None = Query(default=None),
        pattern_status: PatternStatus | None = Query(
            default=None,
            alias="status",
            description="Pattern lifecycle status (draft/active/archived).",
        ),
        scope: PatternScope | None = Query(default=None),
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=50, ge=1, le=200),
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[list[VRPatternSummary]]:
        del request
        from aila.modules.vr.services import PatternStore
        from aila.platform.services.knowledge import KnowledgeService

        store = PatternStore(knowledge=KnowledgeService())
        items, total = await store.list(
            workspace_id=workspace_id,
            kind=kind,
            status=pattern_status,
            scope=scope,
            offset=offset,
            limit=limit,
            team_id=auth.team_id,
        )
        return DataEnvelope(
            data=items,
            meta=PaginatedMeta(
                total=int(total), offset=offset, limit=limit,
            ).model_dump(),
        )

    @router.get(
        "/patterns/applicable",
        response_model=DataEnvelope[list[dict]],
        summary="Retrieve patterns applicable to a target + question (semantic + structured).",
    )
    @limiter.limit("60/minute")
    async def applicable_patterns(
        request: Request,
        workspace_id: str = Query(min_length=1),
        query: str = Query(min_length=1),
        target_kind: str | None = Query(default=None),
        primary_language: str | None = Query(default=None),
        k: int = Query(default=5, ge=1, le=20),
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[list[dict]]:
        del request
        from aila.modules.vr.services import PatternStore
        from aila.platform.services.knowledge import KnowledgeService

        store = PatternStore(knowledge=KnowledgeService())
        results = await store.applicable(
            workspace_id=workspace_id,
            team_id=auth.team_id,
            query=query,
            target_kind=target_kind,
            primary_language=primary_language,
            k=k,
        )
        return DataEnvelope(
            data=[
                {
                    "pattern": r.pattern.model_dump(mode="json"),
                    "score": r.score,
                    "matched_by": r.matched_by,
                }
                for r in results
            ],
        )

    @router.get(
        "/patterns/{pattern_id}",
        response_model=DataEnvelope[VRPatternSummary],
        summary="Get one pattern by id.",
    )
    @limiter.limit("120/minute")
    async def get_pattern(
        request: Request,
        pattern_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[VRPatternSummary]:
        del request
        from aila.modules.vr.services import PatternStore
        from aila.platform.services.knowledge import KnowledgeService

        store = PatternStore(knowledge=KnowledgeService())
        summary = await store.get(pattern_id, team_id=auth.team_id)
        if summary is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Pattern {pattern_id} not found.",
            )
        return DataEnvelope(data=summary)

    @router.patch(
        "/patterns/{pattern_id}",
        response_model=DataEnvelope[VRPatternSummary],
        summary="Operator review + scope promotion. Scope demotion forbidden.",
    )
    @limiter.limit("30/minute")
    async def patch_pattern(
        request: Request,
        pattern_id: str,
        body: VRPatternPatch,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRPatternSummary]:
        del request
        from aila.modules.vr.services import PatternStore, PatternStoreError
        from aila.platform.services.knowledge import KnowledgeService

        store = PatternStore(knowledge=KnowledgeService())
        try:
            summary = await store.patch(pattern_id, body, team_id=auth.team_id)
        except PatternStoreError as exc:
            msg = str(exc)
            if "not found" in msg:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND, detail=msg,
                ) from exc
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT, detail=msg,
            ) from exc
        return DataEnvelope(data=summary)

    @router.delete(
        "/patterns/{pattern_id}",
        status_code=status.HTTP_204_NO_CONTENT,
        summary="Delete a pattern. No cascade -- patterns are leaf rows.",
    )
    @limiter.limit("10/minute")
    async def delete_pattern(
        request: Request,
        pattern_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> Response:
        del request
        from .db_models import VRPatternRecord

        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRPatternRecord).where(VRPatternRecord.id == pattern_id),
                    VRPatternRecord, auth,
                ),
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Pattern {pattern_id} not found.",
                )
            await uow.session.delete(row)
            await uow.session.commit()

        return Response(status_code=status.HTTP_204_NO_CONTENT)

    # ── Disclosure submissions (Disclosure Lifecycle plan) ─────────────

    @router.get(
        "/disclosure-tracks",
        response_model=DataEnvelope[list[DisclosureTrackInfo]],
        summary="List all available disclosure tracks (built-in + registered).",
    )
    @limiter.limit("120/minute")
    async def list_disclosure_tracks(
        request: Request,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[list[DisclosureTrackInfo]]:
        del request
        from aila.modules.vr.disclosure import track_info_list

        return DataEnvelope(data=track_info_list())

    @router.post(
        "/disclosures",
        response_model=DataEnvelope[VRDisclosureSubmissionSummary],
        status_code=status.HTTP_201_CREATED,
        summary="Create a disclosure submission for a finding via one track.",
    )
    @limiter.limit("30/minute")
    async def create_disclosure(
        request: Request,
        body: VRDisclosureSubmissionCreate,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRDisclosureSubmissionSummary]:
        del request
        from aila.modules.vr.disclosure import (
            DisclosureService,
            DisclosureServiceError,
        )

        svc = DisclosureService()
        try:
            summary = await svc.create(body, team_id=auth.team_id)
        except DisclosureServiceError as exc:
            msg = str(exc)
            if "not found" in msg or "unknown track" in msg:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND, detail=msg,
                ) from exc
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail=msg,
            ) from exc
        return DataEnvelope(data=summary)

    @router.get(
        "/disclosures",
        response_model=DataEnvelope[list[VRDisclosureSubmissionSummary]],
        summary="List disclosure submissions (filterable).",
    )
    @limiter.limit("60/minute")
    async def list_disclosures(
        request: Request,
        finding_id: str | None = Query(default=None),
        workspace_id: str | None = Query(default=None),
        track_id: str | None = Query(default=None),
        submission_status: DisclosureSubmissionStatus | None = Query(
            default=None,
            alias="status",
        ),
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=50, ge=1, le=200),
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[list[VRDisclosureSubmissionSummary]]:
        del request
        from aila.modules.vr.disclosure import DisclosureService

        svc = DisclosureService()
        items, total = await svc.list(
            finding_id=finding_id,
            workspace_id=workspace_id,
            track_id=track_id,
            status=submission_status,
            offset=offset,
            team_id=auth.team_id,
            limit=limit,
        )
        return DataEnvelope(
            data=items,
            meta=PaginatedMeta(
                total=int(total), offset=offset, limit=limit,
            ).model_dump(),
        )

    @router.get(
        "/disclosures/{submission_id}",
        response_model=DataEnvelope[VRDisclosureSubmissionSummary],
        summary="Get one disclosure submission by id.",
    )
    @limiter.limit("120/minute")
    async def get_disclosure(
        request: Request,
        submission_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[VRDisclosureSubmissionSummary]:
        del request
        from aila.modules.vr.disclosure import DisclosureService

        from .db_models import VRDisclosureSubmissionRecord

        await _team_owned_or_404(
            submission_id, VRDisclosureSubmissionRecord, auth,
            f"Disclosure submission {submission_id} not found.",
        )
        svc = DisclosureService()
        summary = await svc.get(submission_id)
        if summary is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Disclosure submission {submission_id} not found.",
            )
        return DataEnvelope(data=summary)

    @router.patch(
        "/disclosures/{submission_id}",
        response_model=DataEnvelope[VRDisclosureSubmissionSummary],
        summary="State transition + field updates for a disclosure submission.",
    )
    @limiter.limit("30/minute")
    async def patch_disclosure(
        request: Request,
        submission_id: str,
        body: VRDisclosureSubmissionPatch,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRDisclosureSubmissionSummary]:
        del request
        from aila.modules.vr.disclosure import (
            DisclosureService,
            DisclosureServiceError,
        )

        from .db_models import VRDisclosureSubmissionRecord

        await _team_owned_or_404(
            submission_id, VRDisclosureSubmissionRecord, auth,
            f"Disclosure submission {submission_id} not found.",
        )

        svc = DisclosureService()
        try:
            summary = await svc.patch(submission_id, body)
        except DisclosureServiceError as exc:
            msg = str(exc)
            if "not found" in msg:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND, detail=msg,
                ) from exc
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT, detail=msg,
            ) from exc
        return DataEnvelope(data=summary)

    @router.delete(
        "/disclosures/{submission_id}",
        status_code=status.HTTP_204_NO_CONTENT,
        summary=(
            "Delete a disclosure submission record. The finding it was for "
            "is left untouched."
        ),
    )
    @limiter.limit("10/minute")
    async def delete_disclosure(
        request: Request,
        submission_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> Response:
        del request
        from .db_models import VRDisclosureSubmissionRecord

        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRDisclosureSubmissionRecord).where(
                        VRDisclosureSubmissionRecord.id == submission_id,
                    ),
                    VRDisclosureSubmissionRecord, auth,
                ),
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Disclosure submission {submission_id} not found.",
                )
            await uow.session.delete(row)
            await uow.session.commit()

        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @router.post(
        "/disclosures/{submission_id}/render",
        response_model=DataEnvelope[RenderedSubmission],
        summary="Re-render the submission body (idempotent).",
    )
    @limiter.limit("60/minute")
    async def render_disclosure(
        request: Request,
        submission_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[RenderedSubmission]:
        del request
        from aila.modules.vr.disclosure import (
            DisclosureService,
            DisclosureServiceError,
        )

        from .db_models import VRDisclosureSubmissionRecord

        await _team_owned_or_404(
            submission_id, VRDisclosureSubmissionRecord, auth,
            f"Disclosure submission {submission_id} not found.",
        )
        svc = DisclosureService()
        try:
            rendered = await svc.render(submission_id)
        except DisclosureServiceError as exc:
            msg = str(exc)
            if "not found" in msg or "disappeared" in msg:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND, detail=msg,
                ) from exc
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail=msg,
            ) from exc
        return DataEnvelope(data=rendered)


    @router.patch(
        "/disclosures/{submission_id}/sections",
        response_model=DataEnvelope[VRDisclosureSubmissionSummary],
        summary=(
            "Replace the structured advisory sections "
            "(summary / technical_details / reproduction / patches / "
            "references). The body is rendered from these sections on "
            "the next POST /disclosures/:id/render."
        ),
    )
    @limiter.limit("30/minute")
    async def patch_disclosure_sections(
        request: Request,
        submission_id: str,
        body: _DisclosureSectionsPatch,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRDisclosureSubmissionSummary]:
        del request
        import json as _json

        from .db_models import VRDisclosureSubmissionRecord
        from .disclosure import DisclosureService

        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRDisclosureSubmissionRecord).where(
                        VRDisclosureSubmissionRecord.id == submission_id,
                    ),
                    VRDisclosureSubmissionRecord, auth,
                ),
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Disclosure submission {submission_id} not found.",
                )
            row.sections_json = _json.dumps(body.sections)
            row.updated_at = utc_now()
            await uow.session.commit()
            await uow.session.refresh(row)

        svc = DisclosureService()
        summary = await svc.get(submission_id)
        if summary is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Disclosure submission {submission_id} not found.",
            )
        return DataEnvelope(data=summary)

    @router.post(
        "/disclosures/{submission_id}/regenerate",
        response_model=DataEnvelope[VRDisclosureSubmissionSummary],
        summary=(
            "Regenerate the structured sections from the underlying "
            "finding (advisory + PoC). Replaces any operator edits -- "
            "frontend prompts before invoking (08_FRONTEND_UX.md §1.8)."
        ),
    )
    @limiter.limit("10/minute")
    async def regenerate_disclosure_sections(
        request: Request,
        submission_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRDisclosureSubmissionSummary]:
        del request
        import json as _json

        from .db_models import (
            VRDisclosureSubmissionRecord,
            VRFindingRecord,
        )
        from .disclosure import DisclosureService

        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRDisclosureSubmissionRecord).where(
                        VRDisclosureSubmissionRecord.id == submission_id,
                    ),
                    VRDisclosureSubmissionRecord, auth,
                ),
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Disclosure submission {submission_id} not found.",
                )
            finding = (await uow.session.exec(
                select(VRFindingRecord).where(
                    VRFindingRecord.id == row.finding_id,
                ),
            )).first()
            if finding is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=(
                        f"Finding {row.finding_id} backing this submission "
                        f"is missing -- cannot regenerate."
                    ),
                )
            now = utc_now()
            sections = {
                "summary": finding.root_cause or "",
                "technical_details": (finding.crash_type or "")
                + ("\n\n" + (finding.asan_report or "") if finding.asan_report else ""),
                "reproduction": finding.poc_code or "",
                "patches": (
                    f"Patch version: {finding.patch_version}"
                    if finding.patch_version else ""
                ),
                "references": (
                    finding.assigned_cve_id
                    or finding.vendor_contact
                    or ""
                ),
            }
            row.sections_json = _json.dumps(sections)
            row.regenerated_from_finding_at = now
            row.updated_at = now
            await uow.session.commit()
            await uow.session.refresh(row)

        svc = DisclosureService()
        summary = await svc.get(submission_id)
        if summary is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Disclosure submission {submission_id} not found.",
            )
        return DataEnvelope(data=summary)


    # ── Fuzzing campaigns + crashes (Fuzzing plan) ─────────────────────

    @router.post(
        "/fuzz/campaigns",
        response_model=DataEnvelope[VRFuzzCampaignSummary],
        status_code=status.HTTP_201_CREATED,
        summary="Create a fuzzing campaign for a target.",
    )
    @limiter.limit("30/minute")
    async def create_fuzz_campaign(
        request: Request,
        body: VRFuzzCampaignCreate,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRFuzzCampaignSummary]:
        del request
        from aila.modules.vr.services import FuzzCampaignService, FuzzServiceError

        svc = FuzzCampaignService()
        try:
            summary = await svc.create_campaign(body, team_id=auth.team_id)
        except FuzzServiceError as exc:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail=str(exc),
            ) from exc
        return DataEnvelope(data=summary)

    @router.get(
        "/fuzz/campaigns",
        response_model=DataEnvelope[list[VRFuzzCampaignSummary]],
        summary="List fuzzing campaigns (filterable).",
    )
    @limiter.limit("60/minute")
    async def list_fuzz_campaigns(
        request: Request,
        target_id: str | None = Query(default=None),
        workspace_id: str | None = Query(default=None),
        campaign_status: CampaignStatus | None = Query(
            default=None, alias="status",
        ),
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=50, ge=1, le=200),
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[list[VRFuzzCampaignSummary]]:
        del request
        from aila.modules.vr.services import FuzzCampaignService

        svc = FuzzCampaignService()
        items, total = await svc.list_campaigns(
            target_id=target_id,
            workspace_id=workspace_id,
            status=campaign_status,
            offset=offset,
            limit=limit,
            team_id=auth.team_id,
        )
        return DataEnvelope(
            data=items,
            meta=PaginatedMeta(
                total=int(total), offset=offset, limit=limit,
            ).model_dump(),
        )

    @router.get(
        "/fuzz/campaigns/{campaign_id}",
        response_model=DataEnvelope[VRFuzzCampaignSummary],
        summary="Get one fuzzing campaign by id.",
    )
    @limiter.limit("120/minute")
    async def get_fuzz_campaign(
        request: Request,
        campaign_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[VRFuzzCampaignSummary]:
        del request
        from aila.modules.vr.services import FuzzCampaignService

        from .db_models import VRFuzzCampaignRecord

        await _team_owned_or_404(
            campaign_id, VRFuzzCampaignRecord, auth,
            f"Fuzz campaign {campaign_id} not found.",
        )
        svc = FuzzCampaignService()
        summary = await svc.get_campaign(campaign_id)
        if summary is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Fuzz campaign {campaign_id} not found.",
            )
        return DataEnvelope(data=summary)

    @router.patch(
        "/fuzz/campaigns/{campaign_id}",
        response_model=DataEnvelope[VRFuzzCampaignSummary],
        summary="Update campaign status + progress metrics.",
    )
    @limiter.limit("60/minute")  # progress updates can be frequent
    async def patch_fuzz_campaign(
        request: Request,
        campaign_id: str,
        body: VRFuzzCampaignPatch,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRFuzzCampaignSummary]:
        del request
        from aila.modules.vr.services import FuzzCampaignService, FuzzServiceError

        from .db_models import VRFuzzCampaignRecord

        await _team_owned_or_404(
            campaign_id, VRFuzzCampaignRecord, auth,
            f"Fuzz campaign {campaign_id} not found.",
        )
        svc = FuzzCampaignService()
        try:
            summary = await svc.patch_campaign(campaign_id, body)
        except FuzzServiceError as exc:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail=str(exc),
            ) from exc
        return DataEnvelope(data=summary)


    @router.post(
        "/fuzz/campaigns/{campaign_id}/launch",
        response_model=DataEnvelope[_LaunchResponse],
        summary=(
            "Enqueue a launcher task that SSHes to the campaign's "
            "analysis_system_id, starts the fuzzer per its engine_id, "
            "and records the remote PID + corpus/crashes dirs. "
            "Idempotent -- returns the existing PID when the campaign "
            "is already running."
        ),
    )
    @limiter.limit("10/minute")
    async def launch_fuzz_campaign(
        request: Request,
        campaign_id: str,
        synchronous: bool = Query(
            default=False,
            description=(
                "If true, runs the launcher in-process (blocking up to "
                "the SSH timeouts) and returns the resolved remote PID. "
                "If false (default) enqueues an ARQ task and returns "
                "a task_id; the campaign row is updated when the task "
                "completes."
            ),
        ),
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[_LaunchResponse]:
        from aila.api.deps import get_task_queue
        from aila.modules.vr.services import FuzzCampaignService, FuzzServiceError
        from aila.modules.vr.workflow.task import run_fuzz_campaign_launch

        # Ownership / team-scoping check.
        from .db_models import VRFuzzCampaignRecord
        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRFuzzCampaignRecord).where(
                        VRFuzzCampaignRecord.id == campaign_id,
                    ),
                    VRFuzzCampaignRecord, auth,
                ),
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Fuzz campaign {campaign_id} not found.",
                )

        if synchronous:
            svc = FuzzCampaignService()
            try:
                result = await svc.launch_campaign(campaign_id)
            except FuzzServiceError as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=str(exc),
                ) from exc
            return DataEnvelope(data=_LaunchResponse(**result))

        task_queue = get_task_queue("vr", request)
        handle = await task_queue.submit(
            track="vr",
            fn=run_fuzz_campaign_launch,
            kwargs={"campaign_id": campaign_id},
            user_id=auth.user_id,
            group_id=auth.role,
            team_id=auth.team_id,
            icuhub_grant_id=await _root_icuhub_grant(auth),
        )
        return DataEnvelope(
            data=_LaunchResponse(
                campaign_id=campaign_id,
                status="queued",
                task_id=handle.task_id,
            ),
        )

    @router.post(
        "/fuzz/campaigns/{campaign_id}/stop",
        response_model=DataEnvelope[VRFuzzCampaignSummary],
        summary=(
            "Stop a running or paused fuzz campaign: signal the recorded "
            "remote fuzzer PID on the analysis workstation, then mark the "
            "campaign aborted. The status is left unchanged if the fuzzer "
            "cannot be confirmed stopped."
        ),
    )
    @limiter.limit("10/minute")
    async def stop_fuzz_campaign(
        request: Request,
        campaign_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRFuzzCampaignSummary]:
        from aila.modules.vr.services import FuzzCampaignService, FuzzServiceError

        from .db_models import VRFuzzCampaignRecord
        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRFuzzCampaignRecord).where(
                        VRFuzzCampaignRecord.id == campaign_id,
                    ),
                    VRFuzzCampaignRecord, auth,
                ),
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Fuzz campaign {campaign_id} not found.",
                )

        svc = FuzzCampaignService()
        try:
            summary = await svc.stop_campaign(campaign_id)
        except FuzzServiceError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(exc),
            ) from exc
        return DataEnvelope(data=summary)

    @router.delete(
        "/fuzz/campaigns/{campaign_id}",
        status_code=status.HTTP_204_NO_CONTENT,
        summary=(
            "Delete a fuzz campaign and all of its crash records. The "
            "underlying target is left untouched. Crashes that were "
            "promoted to findings keep the finding row -- the back-link "
            "goes stale."
        ),
    )
    @limiter.limit("10/minute")
    async def delete_fuzz_campaign(
        request: Request,
        campaign_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> Response:
        del request
        from .db_models import VRFuzzCampaignRecord, VRFuzzCrashRecord

        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRFuzzCampaignRecord).where(
                        VRFuzzCampaignRecord.id == campaign_id,
                    ),
                    VRFuzzCampaignRecord, auth,
                ),
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Fuzz campaign {campaign_id} not found.",
                )
            crashes = (await uow.session.exec(
                select(VRFuzzCrashRecord).where(VRFuzzCrashRecord.campaign_id == campaign_id),
            )).all()
            for c in crashes:
                await uow.session.delete(c)
            await uow.session.delete(row)
            await uow.session.commit()

        return Response(status_code=status.HTTP_204_NO_CONTENT)

    # ── Fuzz campaign proposals (operator-in-the-loop) ─────────────

    @router.get(
        "/fuzz/proposals",
        response_model=DataEnvelope[list[VRFuzzCampaignProposalSummary]],
        summary=(
            "List fuzz campaign proposals emitted by reasoning agents. "
            "Filterable by investigation_id, target_id, or status."
        ),
    )
    @limiter.limit("120/minute")
    async def list_fuzz_proposals(
        request: Request,
        investigation_id: str | None = Query(default=None),
        target_id: str | None = Query(default=None),
        status_filter: FuzzProposalStatus | None = Query(
            default=None, alias="status",
        ),
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=50, ge=1, le=200),
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[list[VRFuzzCampaignProposalSummary]]:
        del request
        from .db_models import VRFuzzCampaignProposalRecord

        async with UnitOfWork() as uow:
            stmt = _team_filter(
                select(VRFuzzCampaignProposalRecord),
                VRFuzzCampaignProposalRecord, auth,
            )
            count_stmt = _team_filter(
                select(sa_func.count()).select_from(
                    VRFuzzCampaignProposalRecord,
                ),
                VRFuzzCampaignProposalRecord, auth,
            )
            if investigation_id:
                stmt = stmt.where(
                    VRFuzzCampaignProposalRecord.investigation_id
                    == investigation_id,
                )
                count_stmt = count_stmt.where(
                    VRFuzzCampaignProposalRecord.investigation_id
                    == investigation_id,
                )
            if target_id:
                stmt = stmt.where(
                    VRFuzzCampaignProposalRecord.target_id == target_id,
                )
                count_stmt = count_stmt.where(
                    VRFuzzCampaignProposalRecord.target_id == target_id,
                )
            if status_filter is not None:
                stmt = stmt.where(
                    VRFuzzCampaignProposalRecord.status
                    == status_filter.value,
                )
                count_stmt = count_stmt.where(
                    VRFuzzCampaignProposalRecord.status
                    == status_filter.value,
                )
            total = (await uow.session.exec(count_stmt)).one()
            rows = (await uow.session.exec(
                stmt.order_by(VRFuzzCampaignProposalRecord.created_at.desc())
                .offset(offset).limit(limit)
            )).all()

        items = [_fuzz_proposal_summary(r) for r in rows]
        return DataEnvelope(
            data=items,
            meta=PaginatedMeta(
                total=int(total), offset=offset, limit=limit,
            ).model_dump(),
        )

    @router.get(
        "/fuzz/proposals/{proposal_id}",
        response_model=DataEnvelope[VRFuzzCampaignProposalSummary],
        summary="Get one fuzz campaign proposal by id.",
    )
    @limiter.limit("120/minute")
    async def get_fuzz_proposal(
        request: Request,
        proposal_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[VRFuzzCampaignProposalSummary]:
        del request
        from .db_models import VRFuzzCampaignProposalRecord

        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _team_filter(
                    select(VRFuzzCampaignProposalRecord).where(
                        VRFuzzCampaignProposalRecord.id == proposal_id,
                    ),
                    VRFuzzCampaignProposalRecord, auth,
                ),
            )).first()
            if row is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Fuzz proposal {proposal_id} not found.",
                )
        return DataEnvelope(data=_fuzz_proposal_summary(row))


    @router.post(
        "/fuzz/proposals/{proposal_id}/accept",
        response_model=DataEnvelope[_ProposalAcceptResponse],
        summary=(
            "Accept a pending fuzz proposal. ProposalPreparer SSHes "
            "the workstation, writes the harness + seeds + dict, runs "
            "the build, creates a campaign row, and (default) auto-"
            "launches the fuzzer. The operator can override any of "
            "the resolved defaults in the body."
        ),
    )
    @limiter.limit("10/minute")
    async def accept_fuzz_proposal(
        request: Request,
        proposal_id: str,
        body: FuzzProposalDecideAccept,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[_ProposalAcceptResponse]:
        del request
        from aila.modules.vr.services.proposal_preparer import (
            ProposalPrepareError,
            ProposalPreparer,
        )

        preparer = ProposalPreparer()
        try:
            result = await preparer.accept(
                proposal_id, body,
                team_id=auth.team_id, user_id=auth.user_id,
            )
        except ProposalPrepareError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(exc),
            ) from exc
        return DataEnvelope(data=_ProposalAcceptResponse(
            proposal_id=result.proposal_id,
            campaign_id=result.campaign_id,
            workdir=result.workdir,
            harness_path=result.harness_path,
            seeds_written=result.seeds_written,
            dictionary_written=result.dictionary_written,
            auto_launched=result.auto_launched,
            build_log=result.build_log,
        ))

    @router.post(
        "/fuzz/proposals/{proposal_id}/reject",
        response_model=DataEnvelope[VRFuzzCampaignProposalSummary],
        summary="Reject a pending fuzz proposal -- reason recorded.",
    )
    @limiter.limit("30/minute")
    async def reject_fuzz_proposal(
        request: Request,
        proposal_id: str,
        body: FuzzProposalDecideReject,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRFuzzCampaignProposalSummary]:
        del request
        from aila.modules.vr.services.proposal_preparer import (
            ProposalPrepareError,
            ProposalPreparer,
        )

        preparer = ProposalPreparer()
        try:
            row = await preparer.reject(
                proposal_id,
                body.decision_reason,
                team_id=auth.team_id,
                user_id=auth.user_id,
            )
        except ProposalPrepareError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(exc),
            ) from exc
        return DataEnvelope(data=_fuzz_proposal_summary(row))


    @router.post(
        "/fuzz/crashes",
        response_model=DataEnvelope[VRFuzzCrashSummary],
        status_code=status.HTTP_201_CREATED,
        summary=(
            "Register a crash. Auto-dedup by stack hash + auto-triage by "
            "crash_type pattern matching."
        ),
    )
    @limiter.limit("120/minute")  # workers may post crashes frequently
    async def register_fuzz_crash(
        request: Request,
        body: VRFuzzCrashCreate,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRFuzzCrashSummary]:
        del request
        from aila.modules.vr.services import FuzzCampaignService, FuzzServiceError

        svc = FuzzCampaignService()
        try:
            summary = await svc.register_crash(body, team_id=auth.team_id)
        except FuzzServiceError as exc:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail=str(exc),
            ) from exc
        return DataEnvelope(data=summary)

    @router.get(
        "/fuzz/crashes",
        response_model=DataEnvelope[list[VRFuzzCrashSummary]],
        summary="List fuzz crashes (filterable by campaign/verdict/severity).",
    )
    @limiter.limit("60/minute")
    async def list_fuzz_crashes(
        request: Request,
        campaign_id: str | None = Query(default=None),
        verdict: CrashTriageVerdict | None = Query(default=None),
        severity: CrashSeverity | None = Query(default=None),
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=50, ge=1, le=200),
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[list[VRFuzzCrashSummary]]:
        del request
        from aila.modules.vr.services import FuzzCampaignService

        svc = FuzzCampaignService()
        items, total = await svc.list_crashes(
            campaign_id=campaign_id,
            verdict=verdict,
            severity=severity,
            offset=offset,
            limit=limit,
            team_id=auth.team_id,
        )
        return DataEnvelope(
            data=items,
            meta=PaginatedMeta(
                total=int(total), offset=offset, limit=limit,
            ).model_dump(),
        )

    @router.get(
        "/fuzz/crashes/{crash_id}",
        response_model=DataEnvelope[VRFuzzCrashSummary],
        summary="Get one fuzz crash by id.",
    )
    @limiter.limit("120/minute")
    async def get_fuzz_crash(
        request: Request,
        crash_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[VRFuzzCrashSummary]:
        del request
        from aila.modules.vr.services import FuzzCampaignService

        from .db_models import VRFuzzCrashRecord

        await _team_owned_or_404(
            crash_id, VRFuzzCrashRecord, auth,
            f"Fuzz crash {crash_id} not found.",
        )
        svc = FuzzCampaignService()
        summary = await svc.get_crash(crash_id)
        if summary is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Fuzz crash {crash_id} not found.",
            )
        return DataEnvelope(data=summary)

    @router.post(
        "/fuzz/crashes/{crash_id}/triage",
        response_model=DataEnvelope[VRFuzzCrashSummary],
        summary=(
            "Append a triage event to a crash's chain "
            "(08_FRONTEND_UX.md §1.6)."
        ),
    )
    @limiter.limit("30/minute")
    async def append_crash_triage(
        request: Request,
        crash_id: str,
        body: CrashTriageEvent,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRFuzzCrashSummary]:
        del request
        import json as _json

        from .db_models import VRFuzzCrashRecord

        async with UnitOfWork() as uow:
            crash = (await uow.session.exec(
                _team_filter(
                    select(VRFuzzCrashRecord).where(
                        VRFuzzCrashRecord.id == crash_id,
                    ),
                    VRFuzzCrashRecord, auth,
                ),
            )).first()
            if crash is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Fuzz crash {crash_id} not found.",
                )
            chain: list[Any] = []
            try:
                chain = _json.loads(crash.triage_chain_json or "[]")
                if not isinstance(chain, list):
                    chain = []
            except (ValueError, TypeError):
                chain = []
            chain.append(body.model_dump(mode="json"))
            crash.triage_chain_json = _json.dumps(chain)
            # The latest event drives the current verdict + reason.
            crash.triage_verdict = body.verdict.value
            if body.reason:
                crash.triage_reason = body.reason
            crash.updated_at = utc_now()
            await uow.session.commit()
            await uow.session.refresh(crash)

        from aila.modules.vr.services.fuzz_service import _crash_record_to_summary
        return DataEnvelope(data=_crash_record_to_summary(crash))

    @router.get(
        "/fuzz/campaigns/{campaign_id}/telemetry",
        response_model=DataEnvelope[list[FuzzTelemetryPoint]],
        summary=(
            "Time-series telemetry for one fuzz campaign "
            "(08_FRONTEND_UX.md §1.5)."
        ),
    )
    @limiter.limit("120/minute")
    async def list_campaign_telemetry(
        request: Request,
        campaign_id: str,
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=10000, ge=1, le=50000),
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[list[FuzzTelemetryPoint]]:
        del request
        from .db_models import VRFuzzCampaignRecord, VRFuzzTelemetryRecord


        await _team_owned_or_404(
            campaign_id, VRFuzzCampaignRecord, auth,
            f"Fuzz campaign {campaign_id} not found.",
        )
        async with UnitOfWork() as uow:
            count_stmt = (
                select(sa_func.count())
                .select_from(VRFuzzTelemetryRecord)
                .where(VRFuzzTelemetryRecord.campaign_id == campaign_id)
            )
            total = (await uow.session.exec(count_stmt)).one()
            rows = (await uow.session.exec(
                select(VRFuzzTelemetryRecord)
                .where(VRFuzzTelemetryRecord.campaign_id == campaign_id)
                .order_by(VRFuzzTelemetryRecord.measured_at.asc())
                .offset(offset)
                .limit(limit),
            )).all()

        items = [
            FuzzTelemetryPoint(
                id=r.id,
                campaign_id=r.campaign_id,
                measured_at=r.measured_at,
                execs_per_sec=r.execs_per_sec,
                total_execs=r.total_execs,
                corpus_size=r.corpus_size,
                coverage_pct=r.coverage_pct,
                crashes_found=r.crashes_found,
            )
            for r in rows
        ]
        return DataEnvelope(
            data=items,
            meta=PaginatedMeta(
                total=int(total), offset=offset, limit=limit,
            ).model_dump(),
        )

    @router.post(
        "/fuzz/campaigns/{campaign_id}/telemetry",
        response_model=DataEnvelope[FuzzTelemetryPoint],
        status_code=status.HTTP_201_CREATED,
        summary=(
            "Record a telemetry sample for one fuzz campaign. Also "
            "updates the campaign's last_progress_at + roll-up columns "
            "(08_FRONTEND_UX.md §1.5)."
        ),
    )
    @limiter.limit("60/minute")
    async def record_campaign_telemetry(
        request: Request,
        campaign_id: str,
        body: FuzzTelemetryCreate,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[FuzzTelemetryPoint]:
        del request
        from uuid import uuid4 as _uuid4

        from .db_models import VRFuzzCampaignRecord, VRFuzzTelemetryRecord

        async with UnitOfWork() as uow:
            campaign = (await uow.session.exec(
                _team_filter(
                    select(VRFuzzCampaignRecord).where(
                        VRFuzzCampaignRecord.id == campaign_id,
                    ),
                    VRFuzzCampaignRecord, auth,
                ),
            )).first()
            if campaign is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"Fuzz campaign {campaign_id} not found.",
                )
            now = utc_now()
            row = VRFuzzTelemetryRecord(
                id=str(_uuid4()),
                campaign_id=campaign_id,
                measured_at=now,
                execs_per_sec=body.execs_per_sec,
                total_execs=body.total_execs,
                corpus_size=body.corpus_size,
                coverage_pct=body.coverage_pct,
                crashes_found=body.crashes_found,
            )
            uow.session.add(row)
            # Roll the latest sample onto the campaign row so the
            # campaigns list page renders fresh numbers without
            # joining the telemetry table.
            campaign.last_progress_at = now
            if body.execs_per_sec is not None:
                campaign.execs_per_sec = body.execs_per_sec
            if body.total_execs is not None:
                campaign.total_execs = body.total_execs
            if body.corpus_size is not None:
                campaign.corpus_size = body.corpus_size
            if body.coverage_pct is not None:
                campaign.coverage_pct = body.coverage_pct
            if body.crashes_found is not None:
                campaign.crashes_found = body.crashes_found
            campaign.updated_at = now
            await uow.session.commit()
            await uow.session.refresh(row)

        return DataEnvelope(data=FuzzTelemetryPoint(
            id=row.id,
            campaign_id=row.campaign_id,
            measured_at=row.measured_at,
            execs_per_sec=row.execs_per_sec,
            total_execs=row.total_execs,
            corpus_size=row.corpus_size,
            coverage_pct=row.coverage_pct,
            crashes_found=row.crashes_found,
        ))


    # ── Multi-target investigation attachments (v0.4 GA-49) ────────────

    @router.post(
        "/investigations/{investigation_id}/targets",
        response_model=DataEnvelope[VRInvestigationTargetSummary],
        status_code=status.HTTP_201_CREATED,
        summary="Attach a secondary target to an investigation.",
    )
    @limiter.limit("30/minute")
    async def attach_investigation_target(
        request: Request,
        investigation_id: str,
        body: VRInvestigationTargetAttach,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[VRInvestigationTargetSummary]:
        del request
        from aila.modules.vr.services import (
            MultiTargetService,
            MultiTargetServiceError,
        )

        svc = MultiTargetService()
        try:
            summary = await svc.attach(
                investigation_id=investigation_id,
                target_id=body.target_id,
                role=body.role,
                rationale=body.rationale,
                team_id=auth.team_id,
            )
        except MultiTargetServiceError as exc:
            msg = str(exc)
            if "not found" in msg:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND, detail=msg,
                ) from exc
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT, detail=msg,
            ) from exc
        return DataEnvelope(data=summary)

    @router.get(
        "/investigations/{investigation_id}/targets",
        response_model=DataEnvelope[list[VRInvestigationTargetSummary]],
        summary="List secondary targets attached to an investigation.",
    )
    @limiter.limit("120/minute")
    async def list_investigation_targets(
        request: Request,
        investigation_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[list[VRInvestigationTargetSummary]]:
        del request
        from aila.modules.vr.services import MultiTargetService

        inv = await _load_investigation(investigation_id, auth)
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )
        svc = MultiTargetService()
        items = await svc.list_for_investigation(investigation_id)
        return DataEnvelope(data=items)

    @router.delete(
        "/investigations/{investigation_id}/targets/{target_id}",
        status_code=status.HTTP_204_NO_CONTENT,
        summary="Detach a secondary target (primary cannot be detached).",
    )
    @limiter.limit("30/minute")
    async def detach_investigation_target(
        request: Request,
        investigation_id: str,
        target_id: str,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> Response:
        del request
        from aila.modules.vr.services import (
            MultiTargetService,
            MultiTargetServiceError,
        )

        inv = await _load_investigation(investigation_id, auth)
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )
        svc = MultiTargetService()
        try:
            removed = await svc.detach(investigation_id, target_id)
        except MultiTargetServiceError as exc:
            msg = str(exc)
            if "not found" in msg:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND, detail=msg,
                ) from exc
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT, detail=msg,
            ) from exc
        if not removed:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=(
                    f"target {target_id} is not attached to "
                    f"investigation {investigation_id}"
                ),
            )
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    # ── Multi-strategy parallel branches (v0.4 GA-50) ──────────────────

    @router.post(
        "/investigations/{investigation_id}/strategy-branches",
        response_model=DataEnvelope[dict],
        status_code=status.HTTP_201_CREATED,
        summary="Spawn a new branch tagged with a strategy_family.",
    )
    @limiter.limit("30/minute")
    async def spawn_strategy_branch(
        request: Request,
        investigation_id: str,
        body: StrategyBranchSpawn,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[dict]:
        del request
        from aila.modules.vr.agents.branch_manager import (
            BranchManager,
            BranchManagerError,
        )

        inv = await _load_investigation(investigation_id, auth)
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )
        mgr = BranchManager(investigation_id=investigation_id)
        try:
            result = await mgr.spawn_strategy(
                strategy_family=body.strategy_family,
                persona_voice=body.persona_voice.value if body.persona_voice else None,
                rationale=body.rationale,
                parent_branch_id=body.parent_branch_id,
            )
        except BranchManagerError as exc:
            msg = str(exc)
            code = (
                status.HTTP_404_NOT_FOUND
                if "not found" in msg
                else status.HTTP_409_CONFLICT
            )
            raise HTTPException(status_code=code, detail=msg) from exc
        return DataEnvelope(
            data={
                "op": result.op.value,
                "investigation_id": result.investigation_id,
                "new_branch_id": result.new_branch_id,
                "parent_branch_id": (
                    result.affected_branch_ids[0]
                    if result.affected_branch_ids
                    else None
                ),
                "strategy_family": body.strategy_family,
                "reason": result.reason,
            },
        )

    @router.get(
        "/investigations/{investigation_id}/strategy-branches",
        response_model=DataEnvelope[dict],
        summary="Active branches grouped by strategy_family.",
    )
    @limiter.limit("120/minute")
    async def list_strategy_branches(
        request: Request,
        investigation_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[dict]:
        del request
        from aila.modules.vr.agents.branch_manager import BranchManager

        inv = await _load_investigation(investigation_id, auth)
        if inv is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Investigation {investigation_id} not found.",
            )
        mgr = BranchManager(investigation_id=investigation_id)
        groups = await mgr.list_active_by_strategy()
        return DataEnvelope(
            data={
                "investigation_id": investigation_id,
                "strategy_groups": groups,
                "total_active_branches": sum(len(v) for v in groups.values()),
            },
        )

    # ── CVE feed (v0.4 GA-51) ──────────────────────────────────────────

    @router.post(
        "/cves",
        response_model=DataEnvelope[dict],
        status_code=status.HTTP_201_CREATED,
        summary=(
            "Ingest a CVE record. Idempotent on cve_id; scans audit memos "
            "for similarity matches on first insert."
        ),
    )
    @limiter.limit("60/minute")
    async def ingest_cve(
        request: Request,
        body: VRCVERecordCreate,
        auth: AuthContext = Depends(require_role(ROLE_OPERATOR)),
    ) -> DataEnvelope[dict]:
        del request
        from aila.modules.vr.services import CVEService
        from aila.platform.services.knowledge import KnowledgeService

        svc = CVEService(knowledge=KnowledgeService())
        result = await svc.ingest_cve(body)
        return DataEnvelope(
            data={
                "cve": result.cve.model_dump(mode="json"),
                "inserted": result.inserted,
                "invalidation_events": [
                    e.model_dump(mode="json") for e in result.invalidation_events
                ],
            },
        )

    @router.get(
        "/cves",
        response_model=DataEnvelope[list[CVERecordSummary]],
        summary="List ingested CVE records.",
    )
    @limiter.limit("60/minute")
    async def list_cves(
        request: Request,
        source: CVEFeedSource | None = Query(default=None),
        min_cvss: float | None = Query(default=None, ge=0, le=10),
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=50, ge=1, le=200),
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[list[CVERecordSummary]]:
        del request
        from aila.modules.vr.services import CVEService
        from aila.platform.services.knowledge import KnowledgeService

        svc = CVEService(knowledge=KnowledgeService())
        items, total = await svc.list_cves(
            source=source, min_cvss=min_cvss, offset=offset, limit=limit,
        )
        return DataEnvelope(
            data=items,
            meta=PaginatedMeta(
                total=int(total), offset=offset, limit=limit,
            ).model_dump(),
        )

    @router.get(
        "/cves/{cve_id}",
        response_model=DataEnvelope[CVERecordSummary],
        summary="Get one CVE record by cve_id (e.g. CVE-2026-1234).",
    )
    @limiter.limit("120/minute")
    async def get_cve(
        request: Request,
        cve_id: str,
        auth: AuthContext = Depends(require_auth),
    ) -> DataEnvelope[CVERecordSummary]:
        del request
        from aila.modules.vr.services import CVEService
        from aila.platform.services.knowledge import KnowledgeService

        svc = CVEService(knowledge=KnowledgeService())
        summary = await svc.get(cve_id)
        if summary is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"CVE {cve_id} not found.",
            )
        return DataEnvelope(data=summary)

    return router
