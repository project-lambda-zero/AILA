"""Forensics module entrypoint.

Implements ModuleProtocol. This file is the only file the platform imports
directly -- all wiring happens here.
"""
from __future__ import annotations

import logging
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING, Any, TypedDict

if TYPE_CHECKING:
    from aila.storage.registry import SchemaRegistry

from aila.config import Settings
from aila.platform.contracts import JsonObject
from aila.platform.contracts.reasoning import (
    ReasoningDomainProfile,
    ReasoningStrategyDeclaration,
)
from aila.platform.modules import (
    ModuleCapabilityProfile,
    ModuleContext,
    ModuleProtocol,
    ModuleRouteSpec,
    ModuleRuntime,
    action_id_for,
)
from aila.platform.runtime import ToolRegistry
from aila.platform.services.branch_reaper import sweep_orphan_active_branches
from aila.platform.tasks.sweeps import (
    SweepPriority,
    all_periodic_sweeps,
    register_periodic_sweep,
)

from .capabilities import CAPABILITY_DESCRIPTION, CAPABILITY_EXAMPLES
from .contracts import (
    ForensicsAnalysisPayload,
    ForensicsInvestigationPayload,
    ForensicsOptions,
)
from .db_models import ForensicsInvestigationBranchRecord, InvestigationRunRecord
from .services.investigation_reconciler import sweep_investigations_reconcile
from .services.stuck_healer import sweep_stuck_investigations
from .workflow.panel.finalize import sweep_finalizable_panel_investigations

__all__ = ["ForensicsModule", "create_module"]


class ForensicsSummary(TypedDict, total=False):
    forensics_projects: int
    forensics_active: int
from .runtime import ForensicsRuntime
from .tool_catalog import iter_tool_specs
from .tool_keys import all_tool_keys

_log = logging.getLogger(__name__)

MODULE_ID = Path(__file__).parent.name
ANALYZE_ACTION_ID = action_id_for(MODULE_ID, "analyze_evidence")
INVESTIGATE_ACTION_ID = action_id_for(MODULE_ID, "investigate")
SHARED_TOOL_KEYS = ("registry.systems", "ssh.command")
SEED_VERSION = "1.0"
REPORT_ROW_FILTER_KEYS = (
    "artifact_family",
    "artifact_type",
    "source_tool",
    "project_id",
)


class ForensicsModule(ModuleProtocol):
    """ModuleProtocol implementation for forensic investigation.

    Owns the lifecycle of forensic evidence analysis: tool registration,
    runtime construction, report row filtering, and initial data seeding.
    """

    module_id = MODULE_ID
    worker_tracks = ("forensics", "forensics_readiness")
    analyze_action_id = ANALYZE_ACTION_ID
    investigate_action_id = INVESTIGATE_ACTION_ID

    def reasoning_strategies(self) -> list[ReasoningStrategyDeclaration]:
        """Reasoning strategy families this module owns (RFC-05 d)."""
        return [
            ReasoningStrategyDeclaration(
                family="filesystem_triage",
                task_type="filesystem_triage",
                description="Filesystem timeline and artifact triage.",
                match_priority=80,
                match_keywords=[
                    "filesystem",
                    "archive",
                    ".zip",
                    ".7z",
                    ".rar",
                    ".tar",
                ],
                match_project_kinds=["raw_directory"],
            ),
            ReasoningStrategyDeclaration(
                family="persistence_hunt",
                task_type="persistence_hunt",
                description="Persistence-mechanism hunting.",
                match_priority=50,
                match_keywords=[
                    "run key",
                    "autorun",
                    "scheduled task",
                    "service persistence",
                    "launchagent",
                    "startup folder",
                    "registry",
                ],
            ),
            ReasoningStrategyDeclaration(
                family="memory_forensics",
                task_type="memory_forensics",
                description="Volatile-memory forensic analysis.",
                match_priority=40,
                match_keywords=[
                    "memory",
                    "volatility",
                    "lsass",
                    "dll injection",
                    "process tree",
                    "memdump",
                ],
            ),
            ReasoningStrategyDeclaration(
                family="network_forensics",
                task_type="network_forensics",
                description="Network-capture and flow forensic analysis.",
                match_priority=30,
                match_keywords=[
                    "pcap",
                    "dns",
                    "http",
                    "tls",
                    "sni",
                    "beacon",
                    "network traffic",
                ],
            ),
            ReasoningStrategyDeclaration(
                family="malware_static",
                task_type="malware_static",
                description="Static malware examination.",
                match_priority=70,
                match_keywords=[
                    "malware",
                    "dropper",
                    "loader",
                    "payload",
                    "packed",
                    "shellcode",
                ],
            ),
        ]

    def reasoning_domain_profiles(self) -> list[ReasoningDomainProfile]:
        """Reasoning domain profiles this module owns (RFC-05 d)."""
        return [
            ReasoningDomainProfile(
                domain_id="forensics",
                task_type="forensics_freeflow",
                description="Evidence-driven static forensic investigation.",
                allowed_strategies=[
                    "filesystem_triage",
                    "persistence_hunt",
                    "memory_forensics",
                    "network_forensics",
                    "malware_static",
                    "generic",
                ],
                default_strategy="filesystem_triage",
            ),
        ]

    def capability_profiles(self) -> list[ModuleCapabilityProfile]:
        """Return capability profiles advertising this module to the routing agent."""
        return [
            ModuleCapabilityProfile(
                module_id=self.module_id,
                action_id=self.analyze_action_id,
                description=CAPABILITY_DESCRIPTION,
                tools=["registry.systems", "ssh.command", *all_tool_keys()],
                examples=list(CAPABILITY_EXAMPLES[:3]),
                payload_model=ForensicsAnalysisPayload,
                options_model=None,
                risk="sensitive",
                required_role="operator",
            ),
            ModuleCapabilityProfile(
                module_id=self.module_id,
                action_id=self.investigate_action_id,
                description=(
                    "Run a bounded free-flow investigation on forensic evidence. "
                    "Agent generates and executes Python scripts on the analyzer "
                    "machine to answer specific questions (max 10 attempts)."
                ),
                tools=["ssh.command", *all_tool_keys()],
                examples=list(CAPABILITY_EXAMPLES[3:]),
                payload_model=ForensicsInvestigationPayload,
                options_model=ForensicsOptions,
                risk="sensitive",
                required_role="operator",
            ),
        ]

    def required_tools(self) -> list[str]:
        """Return tool keys this module needs before handle() is called."""
        return [*SHARED_TOOL_KEYS, *all_tool_keys()]

    def report_filter_keys(self) -> list[str]:
        """Return field names valid for report row filtering."""
        return ["artifact_family", "artifact_type", "source_tool", "project_id"]

    def workflow_definitions(self) -> dict[str, dict]:
        """Return module-owned finding-workflow state extensions.

        Forensics adds three domain-prefixed terminal-ish states that
        model DFIR containment / eradication / recovery. The base
        ``new / investigating / mitigated / verified / closed`` states
        live on the platform and are NOT redeclared here.
        """
        return {
            "finding": {
                "states": [
                    "forensics.contained",
                    "forensics.eradicated",
                    "forensics.recovered",
                ],
                "transitions": {
                    "investigating": ["forensics.contained"],
                    "forensics.contained": ["forensics.eradicated", "investigating"],
                    "forensics.eradicated": ["forensics.recovered", "forensics.contained"],
                    "forensics.recovered": ["closed", "forensics.eradicated"],
                },
            },
        }

    async def finding_exists(self, finding_id: str, session: Any) -> bool:
        """Return True when the project findings list has recorded ``finding_id``.

        Forensics findings are derived from artifacts at read time and have
        no table of their own. The findings list persists the initial
        workflow row for each finding's fingerprint, stamped with the
        project's team, so that row is the finding's persisted identity; the
        session's team scope hides other teams' rows.
        """
        from sqlmodel import select

        from aila.storage.db_models import FindingWorkflowRecord

        row = (await session.exec(
            select(FindingWorkflowRecord.id)
            .where(FindingWorkflowRecord.module_id == self.module_id)
            .where(FindingWorkflowRecord.finding_id == finding_id)
            .limit(1),
        )).first()
        return row is not None

    async def register_tools(
        self,
        tool_registry: ToolRegistry,
        settings: Settings,
        registry=None,
        schema_registry: SchemaRegistry | None = None,
    ) -> None:
        """Register all forensics module tools and DB models.

        Pushes DB models into schema_registry, registers config schema, and
        discovers + registers all tool specs from the tools/ subpackage.
        """
        if schema_registry is not None:
            from aila.modules.forensics.db_models import (
                AgentStepRecord,
                AnswerCandidateRecord,
                ArtifactRecord,
                ForensicsPatternRecord,
                ForensicsProjectRecord,
                InvestigationRunRecord,
                LeadRecord,
                ProjectEvidenceRecord,
                WriteUpRecord,
            )
            schema_registry.push(
                ForensicsProjectRecord,
                ProjectEvidenceRecord,
                ForensicsPatternRecord,
                ArtifactRecord,
                LeadRecord,
                InvestigationRunRecord,
                AgentStepRecord,
                WriteUpRecord,
                AnswerCandidateRecord,
            )

        if registry is not None:
            from aila.modules.forensics.config_schema import ForensicsConfigSchema
            await registry.register(self.module_id, ForensicsConfigSchema)

            # Forensics agents pick their model through the platform per
            # task type keys (``platform.llm_model_forensics_freeflow``,
            # ``_resolver``, ``_writeup``, falling back to
            # ``platform.llm_default_model``), resolved env > DB > default
            # with cross-process invalidation. The module namespace has no
            # model key, and registration never writes model ids into
            # ``os.environ`` (#131: that shadowed later config writes).

        for spec in iter_tool_specs():
            tool_registry.register(spec.key(), spec.factory(settings))

    def build_runtime(self, context: ModuleContext) -> ModuleRuntime:
        """Construct and return a fully-wired ForensicsRuntime."""
        from aila.platform.tools.ssh import SSHCommandTool

        ssh_tool = context.tool_registry.require("ssh.command", SSHCommandTool)

        return ForensicsRuntime(
            module_id=self.module_id,
            analyze_action_id=self.analyze_action_id,
            investigate_action_id=self.investigate_action_id,
            capability_profiles=self.capability_profiles(),
            ssh_tool=ssh_tool,
            workflow_model=context.runtime_model,
        )

    def filter_report_rows(
        self,
        rows: list[JsonObject],
        filters: JsonObject | None = None,
    ) -> list[JsonObject]:
        """Filter report rows by exact key/value match on allowed keys."""
        if not isinstance(filters, dict) or not filters:
            return list(rows)
        allowed = {k.strip().lower() for k in REPORT_ROW_FILTER_KEYS if k.strip()}
        normalized = {
            str(k).strip().lower(): str(v).strip().lower()
            for k, v in filters.items()
            if str(k).strip() and str(v).strip() and str(k).strip().lower() in allowed
        }
        if not normalized:
            return list(rows)
        result: list[JsonObject] = []
        for row in rows:
            row_norm = {str(k).strip().lower(): str(v).strip().lower() for k, v in row.items() if str(k).strip()}
            if all(row_norm.get(k, "") == v for k, v in normalized.items()):
                result.append(row)
        return result

    async def seed_data(self, session: Any) -> None:
        """Seed initial data for the forensics module (idempotent)."""
        from sqlmodel import select

        from aila.storage.db_models import SeedVersionRecord

        existing = (await session.exec(
            select(SeedVersionRecord).where(SeedVersionRecord.module_id == self.module_id)
        )).first()
        if existing is not None and existing.seed_version == SEED_VERSION:
            return

        if existing is None:
            session.add(SeedVersionRecord(module_id=self.module_id, seed_version=SEED_VERSION))
        else:
            existing.seed_version = SEED_VERSION
            from aila.platform.contracts import utc_now
            existing.seeded_at = utc_now()
            session.add(existing)
        await session.commit()

    def route_specs(self) -> list[ModuleRouteSpec]:
        """Declare the forensics module HTTP route surface."""
        from aila.modules.forensics.api_router import create_forensics_router

        return [
            ModuleRouteSpec(
                prefix="/forensics",
                router_factory=create_forensics_router,
                tool_keys=tuple(all_tool_keys()),
                config_namespace="forensics",
            ),
        ]

    async def system_summary(self, system_id: int, session: Any) -> ForensicsSummary:
        """Return forensics project counts for a system."""
        try:
            from sqlmodel import select

            from aila.modules.forensics.db_models import ForensicsProjectRecord

            if session is None:
                return {}
            stmt = select(ForensicsProjectRecord).where(
                ForensicsProjectRecord.system_id == system_id
            )
            rows = (await session.exec(stmt)).all()
            if not rows:
                return {}
            return {
                "forensics_projects": len(rows),
                "forensics_active": sum(1 for r in rows if r.status in ("created", "ready", "analyzing")),
            }
        except (OSError, RuntimeError, ValueError):
            _log.debug("system_summary failed for system_id=%s", system_id, exc_info=True)
            return {}

    async def report_count(
        self,
        _run_id: str,
        _session: Any,
        *,
        team_id: str | None = None,
    ) -> dict[str, int]:
        """Return empty dict -- forensics does not own workflow run reports.

        Accepts ``team_id`` (#192) even though the implementation returns
        {} unconditionally, so the dashboard aggregator's ``team_id=`` call
        does not raise ``TypeError`` and log-skip on every load.
        """
        del team_id
        return {}

    async def seed_prompts(self) -> int:
        """RFC-09 activation: seed the forensics free-flow and panel prompts
        into the version store and set production aliases where none exist.

        Discovered by :func:`aila.platform.prompts.bootstrap.seed_module_prompts`
        at app startup. Delegates to
        :func:`aila.modules.forensics.agents.investigator.seed_prompt_versions`
        and :func:`aila.modules.forensics.agents.panel_prompts.seed_prompt_versions`
        so each prompt inventory lives with the agent that consumes it --
        same shape vr and malware use.
        """
        from .agents import investigator, panel_prompts

        return await investigator.seed_prompt_versions() + await panel_prompts.seed_prompt_versions()

    def health_checks(self) -> dict[str, object]:
        """Return SSH reachability probe callable for the platform health router.

        The platform inspects the callable: if it is a coroutine function it
        awaits it directly in the main event loop; if sync it wraps it in
        asyncio.to_thread.  This probe is async so it runs in the main loop
        and can safely share the asyncpg connection pool.
        """

        async def _ssh_reachability() -> dict[str, object]:
            try:
                from sqlmodel import select

                from aila.config import get_settings
                from aila.modules.forensics.db_models import ForensicsProjectRecord
                from aila.modules.forensics.tools._ssh_helper import get_ssh_service
                from aila.platform.uow import UnitOfWork
                from aila.storage.db_models import ManagedSystemRecord

                # Only probe systems that are actually used by forensics projects.
                async with UnitOfWork() as uow:
                    session = uow.session
                    system_ids = [
                        row for row in (await session.exec(
                            select(ForensicsProjectRecord.system_id).distinct()
                        )).all()
                        if row is not None
                    ]
                    if not system_ids:
                        return {
                            "status": "up",
                            "detail": "No forensics projects configured -- skipping SSH probe",
                        }
                    systems = (await session.exec(
                        select(ManagedSystemRecord).where(
                            ManagedSystemRecord.id.in_(system_ids)
                        )
                    )).all()

                if not systems:
                    return {
                        "status": "up",
                        "detail": "No analyzer systems found -- skipping SSH probe",
                    }

                ssh = await get_ssh_service(get_settings())
                last_error = ""
                for system in systems:
                    integration = {
                        "name": system.name,
                        "host": system.host,
                        "username": system.username,
                        "port": system.port,
                        "private_key_path": system.private_key_path,
                        "password_secret_id": system.password_secret_id,
                        "known_hosts_path": system.known_hosts_path,
                        "host_key_fingerprint": system.host_key_fingerprint,
                    }
                    try:
                        output = await ssh.run_command(
                            integration,
                            "echo aila-health-probe",
                            timeout_seconds=3.0,
                            connect_timeout=3.0,
                        )
                        if "aila-health-probe" in output:
                            return {"status": "up", "detail": f"SSH reachable: {system.name} ({system.host})"}
                        last_error = f"unexpected output: {output.strip()[:80]}"
                    except (OSError, TimeoutError, ConnectionError, RuntimeError, ValueError) as exc:
                        last_error = f"{type(exc).__name__}: {exc}"
                        _log.debug("forensics.ssh_reachability: %s (%s) -- %s", system.name, system.host, last_error)

                _log.warning("forensics.ssh_reachability: all forensics systems unreachable. Last: %s", last_error)
                return {
                    "status": "degraded",
                    "detail": f"SSH probe failed on all {len(systems)} forensics system(s). Last: {last_error}",
                }

            except (OSError, TimeoutError, ConnectionError, RuntimeError, ValueError) as exc:
                detail = f"Health probe error: {type(exc).__name__}: {exc}"
                _log.warning("forensics.ssh_reachability outer: %s", detail)
                return {"status": "degraded", "detail": detail}

        return {"forensics.ssh_reachability": _ssh_reachability}


def _register_forensics_periodic_sweeps() -> None:
    """Register forensics's per-tick maintenance sweeps with the platform reaper.

    Called from :func:`create_module` so registration is a side-effect
    of module instantiation -- the same lifecycle hook every module
    uses. Idempotent: probe the registry for the well-known sentinel
    name; if the sentinel is already registered, every forensics sweep
    is registered too and re-registration would raise. Probing the
    registry rather than a module-level flag means tests that clear
    the registry in an autouse fixture automatically re-register on
    the next ``create_module()`` call.
    """
    if "forensics.finalize" in all_periodic_sweeps():
        return

    # Close branches left active after their investigation became terminal.
    # The shared reaper binds module models only; it contains no module logic.
    register_periodic_sweep(
        "forensics.branch_reaper",
        partial(
            sweep_orphan_active_branches,
            branch_model=ForensicsInvestigationBranchRecord,
            investigation_model=InvestigationRunRecord,
        ),
        order=SweepPriority.ORPHAN_BRANCH_REAPER,
    )

    # Settle a panel after its last branch closes, including when the worker
    # stopped between branch closure and the emit state's finalize call.
    register_periodic_sweep(
        "forensics.finalize",
        sweep_finalizable_panel_investigations,
        order=SweepPriority.NO_FINDING_SYNTHESIS,
    )

    # forensics.stuck_healer -- RFC-07 #31 criterion 6. Detects
    # investigations stuck at ``running`` with no live task and no
    # resumable cursor and drives the four-source-of-truth reset +
    # fresh submit via ``reenqueue_investigation``. Emits a durable
    # ``kind='recovery'`` ledger event per heal so the RFC-07 audit
    # trail carries every automated re-enqueue.
    register_periodic_sweep(
        "forensics.stuck_healer",
        sweep_stuck_investigations,
        order=SweepPriority.STUCK_HEALER,
    )

    # forensics.investigation_reconciler -- RFC-07 reconcile wave (L3.4):
    # the investigation-scoped reconciler authority pass. Runs after
    # stall recovery (500) and stuck healing (600) as the last-resort step: it
    # reconciles every task + cursor of each non-terminal, non-paused
    # investigation and drives recovery (same-job-id resume or full
    # re-enqueue) when the row is RUNNING/CREATED-but-dead, so no path
    # can leave an investigation RUNNING-with-nothing-enqueued even when
    # every earlier sweep's eligibility window missed it. Gated by the
    # platform config key
    # ``investigation_reconciler_periodic_enabled`` (default True).
    register_periodic_sweep(
        "forensics.investigation_reconciler",
        sweep_investigations_reconcile,
        order=SweepPriority.RECONCILE,
    )


def create_module() -> ModuleProtocol:
    """Return a new ForensicsModule instance for the platform module loader."""
    _register_forensics_periodic_sweeps()
    return ForensicsModule()
