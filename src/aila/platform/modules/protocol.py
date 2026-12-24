from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Literal, Protocol, runtime_checkable

from pydantic import BaseModel

from ..config import ApplicationSettings
from ..contracts._common import ActionId, JsonObject
from ..contracts.platform import ProgressUpdate
from ..contracts.runtime import PlatformResponse, RunState
from ..runtime.tools import ToolAccess, ToolRegistry

if TYPE_CHECKING:
    from sqlmodel import Session

    from ...storage.memory import PermanentMemoryStore
    from ...storage.registry import ConfigRegistry, SchemaRegistry
    from ...storage.report_store import ReportArtifactStore
    from ..agents.persona_router import PersonaRouter
    from ..automation.registry import AutomationAction
    from ..contracts.reasoning import (
        ReasoningDomainProfile,
        ReasoningStrategyDeclaration,
    )
    from ..events import EventEmitter
    from ..llm import AilaLLMClient
    from ..mcp.icuhub_gateway import IcuHubMcpGateway
    from ..services.knowledge import KnowledgeService
    from ..services.report import ReportService
    from ..services.storage import StorageService
    from ..services.system import SystemService
    from ..tasks.queue import TaskQueue


def action_id_for(module_id: str, action_name: str) -> ActionId:
    """Build the canonical dot-separated action identifier for a module action.

    All routing, dispatch, and capability profile lookups use this format.
    Using this function instead of f-strings ensures consistency across module
    implementations.
    """
    return f"{module_id}.{action_name}"


@dataclass
class ModuleDataContext:
    """Typed service access replacing context.session for module workflow states.

    Per D-07: modules call context.data.reports.upsert_finding() instead of
    context.session.exec().

    Services are injected by the platform at workflow start.
    """

    storage: StorageService | None = None
    systems: SystemService | None = None
    reports: ReportService | None = None
    knowledge: KnowledgeService | None = None


@dataclass(frozen=True, slots=True)
class ModuleRouteSpec:
    """Declares the HTTP surface a module contributes to the platform API.

    Platform calls router_factory() at startup and mounts the returned
    APIRouter under the declared prefix. Modules must NOT embed the prefix
    in the router -- the platform applies it here via include_router(prefix=...).

    These routes are the frontend/API contract for the module. Keep them
    explicit and stable: typed request bodies, response_model on every route,
    router-boundary field mapping from internal names to public names, and no
    hidden read-side effects such as implicit scans or rescoring.

    Attributes:
        prefix: URL prefix for all routes in this spec (e.g. "/vulnerability").
        router_factory: Zero-argument callable that returns a FastAPI APIRouter.
        tool_keys: Tool keys this module registers; surfaced via GET /tools.
            Use a tuple (not list) because ModuleRouteSpec is frozen.
        config_namespace: Config namespace this module owns; surfaced via
            GET/PUT /config. None if the module has no config.
        payload_type: Name of the discriminated-union payload type (optional).
        idempotency_exempt_post_paths: POST route templates relative to ``prefix``
            whose responses must never be replayed from the Idempotency-Key cache.
            ``{name}`` matches exactly one path segment.
    """

    prefix: str
    router_factory: Callable[[], Any]  # () -> APIRouter
    tool_keys: tuple[str, ...] = field(default_factory=tuple)
    config_namespace: str | None = None
    payload_type: str | None = None
    auth_required: bool = True  # When False, skip global require_user_or_api_key dependency
    idempotency_exempt_post_paths: tuple[str, ...] = field(default_factory=tuple)


UNROUTABLE_ACTION_ID: ActionId = action_id_for("platform", "unknown_request")


ModuleKind = Literal["reasoning", "pipeline"]
"""Machine-readable classifier for a module's execution mode (RFC #208 P2).

A module declares which of two execution modes it implements so cross-module
capability routing can enumerate every registered module without concluding
that an empty ``reasoning_strategies()`` return is a configuration defect.

- ``"reasoning"`` -- drives the platform ``CyberReasoningEngine`` with a
  hypothesis-based investigation loop. Publishes non-empty
  ``reasoning_strategies()`` and ``reasoning_domain_profiles()``. Today:
  ``vr``, ``forensics``, ``malware``.
- ``"pipeline"`` -- runs a deterministic scoring / aggregation pipeline over
  live data feeds and never enters the reasoning engine; declares no
  reasoning strategies. Today: ``vulnerability``.
"""


@dataclass(frozen=True, slots=True)
class ModuleHealthResult:
    """Return type for module health check callables (protocol layer).

    Distinct from schemas.health.HealthCheckResult (the Pydantic API response
    model). This dataclass is the lightweight contract between module
    implementations and the health router.

    Attributes:
        status: One of 'up', 'degraded', or 'down'.
        latency_ms: Optional round-trip latency in milliseconds.
        message: Optional human-readable status detail.
    """

    status: str  # "up" | "degraded" | "down"
    latency_ms: float | None = None
    message: str | None = None


@dataclass(frozen=True, slots=True)
class TaskControlResult:
    """External handling decision returned by a module task-control policy.

    A result tells the platform not to apply its generic task action and gives
    the operator the module-owned action to use instead.
    """

    detail: str


@dataclass(frozen=True, slots=True)
class TaskControlContext:
    """Generic task identity and decoded kwargs supplied to module policies."""

    task_id: str
    fn_path: str
    fn_module: str
    track: str
    kwargs: JsonObject


@dataclass(frozen=True, slots=True)
class TaskControlPolicy:
    """Module-owned decisions for generic platform task actions.

    ``resolve_cancellation`` receives the generic task context. A result means
    cancellation is externally handled; ``None`` retains the platform's default
    cancellation behavior.
    """

    resolve_cancellation: Callable[[TaskControlContext], TaskControlResult | None]


@dataclass(frozen=True, slots=True)
class SearchEntity:
    """One module-owned hit returned by ``ModuleProtocol.search_entities``.

    The lightweight contract between a module and the global search router
    (``GET /search``). Distinct from ``SearchResult`` (the Pydantic API response
    model): the router maps each hit onto ``SearchResult`` and stamps
    ``module_id`` from the registered module that produced it, so a module
    never labels its own hits.

    Attributes:
        entity_type: Noun naming what was matched (e.g. ``"target"``,
            ``"investigation"``). The UI routes a hit by ``(module_id,
            entity_type)``, and ``GET /search?entity_types=`` filters on it.
        entity_id: Primary key of the matched row, the id the UI opens.
        title: Display text of the hit (the matched name or title).
        snippet: Short one-line context shown beside the title.
    """

    entity_type: str
    entity_id: str
    title: str
    snippet: str = ""


ModuleCapabilityRisk = Literal["read", "write", "destructive", "external", "sensitive"]
ModuleCapabilityDelivery = Literal["json", "task", "upload", "stream", "download", "ui"]


@dataclass(frozen=True, slots=True)
class ModuleCapabilityProfile:
    """Describe one independently executable module action.

    Besides guiding the routing model, this is the module-owned contract used
    to build generic chat operations. ``payload_model`` and ``options_model``
    expose the same Pydantic models validated by the runtime, so discovery does
    not invent a second input schema. Chat inclusion defaults on for conforming
    modules; a validation-only or otherwise non-executable action must opt out
    and supply an auditable reason.
    """

    module_id: str
    action_id: str
    description: str
    tools: list[str]
    examples: list[str]
    payload_model: type[BaseModel] | None = None
    options_model: type[BaseModel] | None = None
    risk: ModuleCapabilityRisk = "write"
    delivery: ModuleCapabilityDelivery = "json"
    required_role: str | None = None
    include_in_chat: bool = True
    chat_exclusion_reason: str | None = None


@dataclass(frozen=True, slots=True)
class ModuleContext:
    """Build-time dependencies passed to ModuleProtocol.build_runtime().

    Carries everything a module needs to construct its runtime: settings,
    a tool scope restricted to declared required_tools(), the shared LLM
    model instance, and optional config/schema registries.
    """

    settings: ApplicationSettings
    tool_registry: ToolAccess
    runtime_model: AilaLLMClient
    config_registry: ConfigRegistry | None = None
    resolved_config: dict[str, dict[str, object]] | None = None


@dataclass(frozen=True, slots=True)
class ModuleExecutionContext:
    """Per-request runtime context passed to every module handle() call.

    Created once per AILAPlatform.handle() call and passed through
    ModuleRequest. Carries the memory store, report artifact store, and
    event emitter -- all request-scoped. The emitter is wired at the
    orchestrator level with audit_db, run_history, and progress destinations.

    task_queue is the platform TaskQueue instance bound to the calling module.
    Modules call context.task_queue.submit() to enqueue background work.
    None in environments where the task queue is not configured (MOD-06/D-23).

    icuhub_gateway is present only when this exact request or task has an
    active personal ICUHUB principal. The gateway still revalidates that
    principal on every discovery/call. Tests, system work, API keys, and
    unlinked users retain the safe None default.
    """

    memory_store: PermanentMemoryStore
    report_artifact_store: ReportArtifactStore
    progress_callback: Callable[[ProgressUpdate], None] | None = None
    emitter: EventEmitter | None = field(default=None)
    task_queue: TaskQueue | None = field(default=None)
    icuhub_gateway: IcuHubMcpGateway | None = field(default=None)


@dataclass(frozen=True, slots=True)
class ModuleRequest:
    """All inputs required to execute one module action.

    Assembled by the platform orchestrator and passed unchanged to
    ModuleRuntime.handle(). The session is the active SQLModel session for
    the current request; modules must not create new sessions inside handle().
    """

    session: Session
    run_id: str
    action_id: str
    run_state: RunState
    execution_context: ModuleExecutionContext
    payload: JsonObject = field(default_factory=dict)
    options: JsonObject = field(default_factory=dict)


@runtime_checkable
class ModuleRuntime(Protocol):
    """The execution interface for an instantiated module.

    Built by ModuleProtocol.build_runtime() after all tools and settings are
    resolved. handle() is the single dispatch point for every action the
    module supports.
    """

    module_id: str

    async def handle(self, request: ModuleRequest) -> PlatformResponse:
        """Execute the action identified by request.action_id and return the platform response."""
        ...


@runtime_checkable
class ModuleProtocol(Protocol):
    """The contract every feature module must satisfy to be registered with the platform.

    Modules declare their capabilities, required tools, and report filter keys
    at class level. The platform calls register_tools() once at startup and
    build_runtime() once per platform instance construction. handle() is never
    called directly on the protocol -- it lives on the ModuleRuntime returned
    by build_runtime().
    """

    module_id: str
    worker_tracks: tuple[str, ...] = ()
    """ARQ tracks owned by this module and expected to have live workers."""

    def capability_profiles(self) -> list[ModuleCapabilityProfile]:
        """Return all action capability profiles this module can handle.

        Each profile describes one action and is embedded in the routing prompt.
        Must return at least one profile; ModuleRegistry validates this at
        registration time.
        """
        ...

    def required_tools(self) -> list[str]:
        """Return the tool keys this module needs in its runtime tool scope.

        The platform merges these with PLATFORM_TOOL_KEYS when building runtimes,
        so only module-specific tools need to be declared here.
        Default implementation returns ["module_status"] -- every module has access
        to at least the platform-wide module_status tool without overriding.
        """
        return ["module_status"]

    def report_filter_keys(self) -> list[str]:
        """Return the filter field names this module supports for report row queries.

        Used by the platform to validate filter payloads before passing them to
        filter_report_rows(). Return an empty list if the module has no filterable reports.
        Default implementation returns [] -- modules without filterable reports need not
        override this.
        """
        return []

    async def register_tools(
        self,
        tool_registry: ToolRegistry,
        settings: ApplicationSettings,
        registry: ConfigRegistry | None = None,
        schema_registry: SchemaRegistry | None = None,
    ) -> None:
        """Register module-owned tools into the global tool registry at startup.

        Called once during platform initialization. Module tools are registered
        under module-specific keys that are not in PLATFORM_TOOL_KEYS. The
        platform's own tools (ssh.command, reports.query, etc.) are registered
        separately by build_platform_runtime().
        """
        ...

    def build_runtime(self, context: ModuleContext) -> ModuleRuntime:
        """Construct and return the module's runtime instance.

        Called once per platform construction with a tool scope restricted to
        required_tools() merged with PLATFORM_TOOL_KEYS. The returned runtime
        handles all subsequent handle() calls for this module's lifetime.
        """
        ...

    def filter_report_rows(
        self,
        rows: list[JsonObject],
        filters: JsonObject | None = None,
    ) -> list[JsonObject]:
        """Apply module-specific filters to a list of raw report rows.

        Called by module workflow stages when a query includes filter parameters.
        Platform enforces that only keys declared in report_filter_keys() are
        accepted; modules own the actual filtering semantics.
        Default implementation returns all rows unchanged -- modules without
        filterable reports need not override this.
        """
        if not rows:
            return []
        if filters is None:
            return rows.copy()
        return rows.copy()

    async def seed_data(self, session: Any) -> None:
        """Seed initial data for this module. Called once after create_all().

        Implementations MUST be idempotent: check SeedVersionRecord before
        inserting. If seed_version matches the installed version, return early.
        The AsyncSession is already open; do not create a new session_scope inside.
        Default implementation is a no-op -- modules without seed data need not
        override this.
        """
        return

    def evidence_validators(
        self, settings: Any,
    ) -> list[Any]:
        """Return EvidenceValidator instances this module contributes.

        Called by the platform runtime builder during pipeline assembly
        (see ``aila.platform.runtime.builder``). The platform then
        registers the validate step with the union of all module
        validators -- platform code never imports a specific module's
        validator class.

        Default returns an empty list. Modules that ship a validator
        (today: vulnerability) override this to return one instance.
        """
        del settings
        return []

    async def health_summary(
        self, *, session: Any, team_id: str | None,
    ) -> Any:
        """Return a ModuleHealthSummary for this module (optional).

        Called by the platform health probe at
        ``aila.platform.services.health_probes.probe_modules``. When a
        module does not override this, the probe falls back to a
        generic ``WorkflowRunRecord`` query keyed on the module's id.

        Override to expose richer health signal (e.g. fuzz campaigns
        active, advisory queue depth) without coupling the platform
        to module-specific tables.
        """
        del session, team_id
        raise NotImplementedError

    def task_control_policy(self) -> TaskControlPolicy | None:
        """Return the policy that governs generic platform actions on this module's tasks.

        The task API resolves a task's owning module through the registry by
        ``TaskRecord.fn_module`` (never by track) and passes the policy a
        ``TaskControlContext`` carrying the task identity and kwargs. A
        ``TaskControlResult`` from the policy refuses the generic cancel with
        that operator detail; ``None`` keeps the platform default. Modules
        whose tasks are cancelled only through their own surface override
        this; the default is no policy.
        """
        return None

    def route_specs(self) -> list[ModuleRouteSpec]:
        """Declare HTTP routes this module handles.

        Platform auto-generates FastAPI routes from these specs. If a module
        exposes a browser-consumed HTTP surface, keep the router factory in
        `api_router.py` and treat its routes as a stable public contract.
        Return an empty list if the module has no direct HTTP routes.
        Default implementation returns [].
        """
        return []

    def automation_actions(self) -> tuple[AutomationAction, ...]:
        """Declare schedulable actions and their module-owned validators."""
        return ()

    async def system_summary(self, system_id: int, session: Any) -> dict[str, Any]:
        """Return module-contributed dashboard data for a system (optional).

        Called by GET /systems/{id} to enrich system detail with module-specific
        data. Platform merges all non-empty module summaries into the response.
        Default implementation returns an empty dict -- modules override as needed.

        Args:
            system_id: Primary key of the ManagedSystemRecord to summarize.
            session: Active AsyncSession.

        Returns:
            Dict of module-specific data (e.g. {"critical": 5, "kev_count": 2}).
        """
        return {}

    async def system_findings(
        self, system_id: int, system_name: str, session: Any,
        page: int = 1, page_size: int = 50,
    ) -> dict[str, Any]:
        """Return paginated findings for a system owned by this module (optional).

        Called by GET /systems/{id}/findings. The platform delegates to each
        registered module so platform routers never import module-internal models.
        Default returns empty result set.

        Args:
            system_id: ManagedSystemRecord primary key.
            system_name: ManagedSystemRecord.name (modules often key on name, not id).
            session: Active AsyncSession.
            page: 1-based page number.
            page_size: Items per page.

        Returns:
            Dict with 'items' (list of finding dicts), 'total' (int).
        """
        return {"items": [], "total": 0}

    async def report_count(
        self,
        run_id: str,
        session: Any,
        *,
        team_id: str | None = None,
    ) -> dict[str, Any]:
        """Return semantic count breakdown for a report owned by this module (optional).

        Called by GET /reports/{run_id}/count and by the platform
        dashboard aggregator. The vulnerability module returns severity
        breakdown + kev_count. Modules that do not own this run_id
        should return {} without raising.

        Args:
            run_id: WorkflowRunRecord primary key. Dashboard aggregator
                passes an empty string when it wants a module-wide
                summary (each module decides what that means).
            session: Active AsyncSession.
            team_id: Caller's team id (#36). When provided, implementations
                MUST scope aggregate queries to that team so a per-team
                dashboard cannot leak counts from other teams. ``None``
                means god-tier (TEAM-06) and no team filter is applied.
                Every dashboard caller passes ``team_id``, so silently
                accepting the kwarg is required -- an implementation that
                omits it raises ``TypeError`` on every dashboard load.

        Returns:
            Dict of count fields (e.g. {"total_findings": 55, "critical": 5}).
        """
        return {}

    def health_checks(self) -> dict[str, object]:
        """Return module-specific health check callables (D-13: optional extension).

        Called by GET /health to collect module-contributed checks. Each value
        is a zero-argument callable returning a ModuleHealthResult-compatible
        object with a 'status' attribute ('up', 'degraded', or 'down').

        This method is OPTIONAL on concrete module implementations. The health
        endpoint checks `hasattr(module, 'health_checks')` before calling.
        Platform-level code must never require this method.

        Returns:
            Dict mapping check name (e.g. 'llm_api', 'ssh_reachability') to
            a zero-argument callable. Example:
                {'llm_api': lambda: check_llm_reachability()}
        """
        return {}

    async def search_entities(
        self,
        session: Any,
        query: str,
        *,
        team_id: str | None,
        limit: int,
    ) -> list[SearchEntity]:
        """Return this module's rows whose display text matches ``query``.

        Called by GET /search with the router's team-scoped session, the same
        session ``latest_findings`` receives. Implementations MUST query through
        ``session`` and MUST NOT open their own unit of work: an unscoped session
        bypasses the caller's team boundary.

        OPTIONAL -- the default returns no hits.

        Args:
            session: Active AsyncSession bound to the caller's TeamContext.
            query: Trimmed, non-empty search string from the client. Match it
                literally: ``%`` and ``_`` are not wildcards (use
                ``autoescape=True``).
            team_id: Caller's team id. When provided, implementations MUST
                restrict hits to that team. ``None`` means god-tier (TEAM-06) and
                no team filter is applied.
            limit: Maximum number of hits to return.

        Returns:
            At most ``limit`` matching hits.
        """
        return []

    def dashboard_providers(self) -> dict[str, Callable]:
        """Return dashboard data provider callables (D-37/D-34).

        Called by GET /dashboard. Each value is a zero-argument async callable
        returning a dict of module-specific stats.

        OPTIONAL -- platform checks hasattr() before calling.

        Returns:
            Dict mapping provider name to a callable, e.g.:
                {'vulnerability_summary': lambda: {'critical': 5, 'kev': 2}}
        """
        return {}

    def workflow_definitions(self) -> dict[str, dict]:
        """Return module-owned workflow state machine definitions (D-37/D-29).

        Called by ``GET /findings/workflow/states`` and by
        ``POST /findings/{finding_id}/transition`` to resolve the finding
        state machine. Each key is a workflow identifier (the finding
        lifecycle uses ``"finding"``); each value has ``states`` and
        ``transitions``.

        Contract (finding lifecycle):
          * The platform owns the base states/transitions
            (``new -> investigating -> mitigated -> verified -> closed``,
            plus the ``investigating -> new`` / ``mitigated ->
            investigating`` re-open edges) via
            ``aila.platform.contracts.finding_states.FINDING_STATE_TRANSITIONS``.
            Modules MUST NOT redefine those unprefixed states.
          * Every module-added state MUST be prefixed with the module id
            (e.g. ``vr.false_positive``, ``malware.quarantined``,
            ``forensics.contained``) so cross-module vocabularies never
            collide.
          * The resolver in ``aila.api.routers.findings_workflow`` merges
            base + all modules for the read-side listing and merges
            base + a single requested module when scoped by ``module_id``
            (the ``POST .../transition`` path uses the request body's
            ``module_id`` so legal next-states are module-scoped and a
            cross-module target correctly 422s).

        Production modules (``vr``, ``malware``, ``forensics``) MUST
        implement this method and return their module-prefixed finding
        extension. The platform-side ``hasattr()`` guard remains ONLY to
        tolerate scaffold / non-production modules (``_template``,
        ``hello_world``) that carry no domain finding vocabulary.

        Returns:
            Dict mapping workflow_id to state machine definition, e.g.:
                {'finding': {'states': ['vr.false_positive'],
                             'transitions': {'investigating':
                                             ['vr.false_positive']}}}
        """
        return {}

    async def finding_exists(self, finding_id: str, session: Any) -> bool:
        """Return True when ``finding_id`` is a finding this module owns that ``session`` can see.

        Called by ``POST /findings/{finding_id}/transition`` for the module
        named in the request body, before any workflow state is read or
        written. ``session`` is bound to the caller's TeamContext, so a
        query on a team-scoped table returns only the caller's team's rows
        (every row for a god-tier admin); an implementation answers from
        such a query and adds no team logic of its own. Default False: a
        module that owns no findings has none to transition.
        """
        return False

    def persona_router(self) -> type[PersonaRouter] | None:
        """Return the module's platform-owned :class:`PersonaRouter` subclass.

        OPTIONAL -- platform guards with :func:`hasattr` before calling.

        Consumed by ``GET /platform/agents/persona-registry`` (req 31)
        to publish the finite set of persona voices this module binds
        and the finite set of ``model_role`` / ``task_type`` values
        the module's router can legally emit. The persona-model
        routing config UI reads that registry so the operator picks
        from a bounded ``<select>`` per persona instead of a free
        text input.

        Production modules that carry an agent panel (``vr``,
        ``malware``) return their ``PersonaRouter`` subclass via a
        deferred import inside this method (mirror the
        :meth:`route_specs` deferred-import convention). Persona-less
        modules (``forensics``, ``hello_world``, ``_template``)
        return ``None`` so the registry lists them with an empty
        persona set instead of forcing an unused router binding.
        """
        return None

    async def fleet_severity_summary(self, system_ids: list[int], session: Any) -> dict[int, str]:
        """Return top severity per system_id for the given fleet slice (optional, D-20).

        Called by GET /systems list endpoint to populate the top_severity field for
        each system without N+1 per-system calls. One call covers the entire page.

        Platform checks hasattr(module, 'fleet_severity_summary') before calling.
        Modules that do not implement this method are silently skipped.

        Args:
            system_ids: List of ManagedSystemRecord primary keys on the current list page.
            session: Active AsyncSession.

        Returns:
            Dict mapping system_id to top severity string (critical|high|medium|low).
            Omit a system_id if it has no findings. Return {} if the module has no data.
        """
        return {}

    async def fleet_severity_counts(
        self, system_ids: list[int], session: Any,
    ) -> dict[int, dict[str, int]]:
        """Return per-severity counts per system_id for the given fleet slice.

        Companion to ``fleet_severity_summary`` (which collapses to a single
        top-severity label). This method preserves the full distribution so
        the topology overlay can render, e.g., critical=1 AND high=1 on a
        single system. The systems list endpoint continues to use the
        top-severity summary; only overlays that display multi-severity
        counts should call this.

        Args:
            system_ids: List of ManagedSystemRecord primary keys.
            session: Active AsyncSession.

        Returns:
            Dict mapping system_id to a ``{severity_slot: count}`` mapping
            using the topology ``SeverityCounts`` slots
            (``critical`` / ``high`` / ``medium`` / ``low``). Omit a
            system_id if it has no findings. Return ``{}`` if the module
            has no data.
        """
        return {}

    def module_kind(self) -> ModuleKind:
        """Return the module's execution-mode classifier (RFC #208 P2, issue #138).

        Two kinds today (see :data:`ModuleKind`):

        - ``"reasoning"`` -- the safe default; module drives the platform
          ``CyberReasoningEngine`` and publishes non-empty
          ``reasoning_strategies()`` / ``reasoning_domain_profiles()``.
          ``vr``, ``forensics``, and ``malware`` all inherit this default.
        - ``"pipeline"`` -- deterministic aggregation / scoring module
          that never enters the reasoning engine; declares no reasoning
          surface. ``vulnerability`` overrides to this value.

        The classifier is machine-readable so cross-module capability routing
        can enumerate every module without treating an empty
        ``reasoning_strategies()`` return as a defect. OPTIONAL.
        """
        return "reasoning"

    def reasoning_strategies(self) -> list[ReasoningStrategyDeclaration]:
        """Return the reasoning strategy families this module publishes.

        Collected by the platform builder at load into the platform
        StrategyRegistry. The platform owns only the ``generic`` family;
        every domain-specific family is module-declared. OPTIONAL --
        defaults to none. Modules that return an empty list SHOULD also
        override ``module_kind()`` to ``"pipeline"`` so the empty return
        is machine-readable as intentional.
        """
        return []

    def reasoning_domain_profiles(self) -> list[ReasoningDomainProfile]:
        """Return the reasoning domain profiles this module publishes.

        Collected by the platform builder at load into the platform
        DomainProfileRegistry so the reasoning engine resolves a module's
        domain profile without the platform naming the domain. OPTIONAL --
        defaults to none.
        """
        return []

    def scan_submission_track(self) -> str | None:
        """Return the ARQ track a scan submitted via POST /analyze runs on.

        The shared scan-submission endpoint resolves the track from whichever
        registered module declares one, so the API layer never names a track.
        OPTIONAL -- a module that accepts no scan submissions returns None.
        """
        return None
