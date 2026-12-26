"""@platform_task decorator + PlatformTask registry (Phase 179).

The single, canonical way to register an async callable as an AILA platform
task. The decorator:

1. Wraps the function in an ARQ-compatible coroutine ``(ctx: dict, **kwargs)``
   that constructs a :class:`~aila.platform.tasks.context.TaskContext` and
   hands it to either the wrapped body (single-stage task) or
   ``DurableStateMachine.execute`` (workflow-engine task, D-05/D-06).
2. Stashes outcome info keyed by ``(job_id, job_try)`` into the
   :mod:`aila.platform.tasks.hooks` outcome stash so
   :func:`aila.platform.tasks.hooks._on_job_end` can drive TaskRecord
   terminal state without introspecting the exception directly.
3. Converts ``WorkflowConflictError`` into ``arq.worker.Retry(defer=...)``
   inside the wrapper (D-09). ARQ only honours ``Retry`` when raised from
   the job body, not from ``on_job_end`` -- the planner's clarification in
   the Phase 179 brief.
4. Registers a :class:`PlatformTask` record keyed by the wrapped function's
   qualified name into the module-level ``_REGISTRY``. ``WorkerSettings``
   reads ``_REGISTRY.all_functions()`` at import time, so module authors
   never touch a hand-maintained function list.

Authorization is enforced upstream by the FastAPI route layer
(require_user_or_api_key). The wrapper does not re-validate caller identity.
"""
from __future__ import annotations

import asyncio
import contextlib
import contextvars
import functools
import hashlib
import inspect
import json
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, cast

import sqlalchemy as sa
import structlog
from arq.worker import Function as _ArqFunction
from arq.worker import Retry
from arq.worker import func as _arq_func
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlmodel import select

from aila.platform.tasks.context import TaskContext
from aila.platform.workflows import (
    RESERVED_FAILED,
    DurableStateMachine,
    WorkflowConflictError,
    WorkflowDefinition,
    default_backoff,
)
from aila.platform.workflows.engine import _heartbeat_while_running
from aila.platform.workflows.run_lifecycle import finalize_run

__all__ = [
    "PlatformTask",
    "platform_task",
]

# ``_REGISTRY`` and the ``_ensure_run_record`` / ``_run_two_phase_dispatch`` /
# ``_update_plan_json`` helpers are sibling-internal: imported directly by
# ``aila.platform.tasks.hooks`` and ``aila.platform.tasks.worker``. They are
# intentionally absent from ``__all__`` because they are not part of the
# package's public surface.

_dispatch_log = structlog.get_logger(__name__)


# Type alias for the wrapped coroutine shape ARQ invokes.
# ``ctx`` is ARQ's own context dict (job_id, job_try, redis, ...). ``kwargs``
# is the user payload from ``TaskQueue.submit``.
_ArqJob = Callable[..., Awaitable[dict[str, Any]]]


@dataclass(frozen=True, slots=True)
class _DirectDispatchIdentity:
    """Trusted caller identity for in-process module workflow dispatch."""

    user_id: str
    team_id: str | None
    auth_type: str
    icuhub_grant_id: str | None = None

    def __post_init__(self) -> None:
        if not self.user_id.strip() or self.user_id == "__unknown__":
            raise ValueError("Direct module dispatch requires an identified caller")
        if self.auth_type not in {"user", "api_key", "system"}:
            raise ValueError("Direct module dispatch requires a known authentication type")
        if self.auth_type != "user" and self.icuhub_grant_id is not None:
            raise ValueError("Only interactive users can bind a personal grant")


@dataclass(slots=True)
class _DirectDispatchState:
    """Mutable execution facts used to classify the durable action outcome."""

    identity: _DirectDispatchIdentity
    module_dispatched: bool = False
    task_started: bool = False
    task_exception: bool = False
    terminal_error: str | None = None


_DIRECT_DISPATCH_STATE: contextvars.ContextVar[_DirectDispatchState | None] = (
    contextvars.ContextVar("aila_direct_module_dispatch_state", default=None)
)


@contextmanager
def _direct_dispatch_scope(
    identity: _DirectDispatchIdentity,
) -> Iterator[_DirectDispatchState]:
    """Bind trusted identity without consulting a TaskRecord or run row."""

    if _DIRECT_DISPATCH_STATE.get() is not None:
        raise RuntimeError("Nested direct module dispatch is not supported")
    state = _DirectDispatchState(identity=identity)
    token = _DIRECT_DISPATCH_STATE.set(state)
    try:
        yield state
    finally:
        _DIRECT_DISPATCH_STATE.reset(token)


@dataclass(frozen=True, slots=True)
class PlatformTask:
    """Immutable record describing a registered platform task.

    Attributes:
        fn: The ARQ-callable wrapper (the coroutine ARQ invokes). Not the
            original handler -- the wrapper knows how to build TaskContext
            and delegate to the workflow engine when ``definition`` is set.
        name: Qualified dotted name used as the registry key.
        track: ARQ queue suffix (e.g. ``"vulnerability"``).
        module_id: Logical module owner (e.g. ``"vulnerability"``).
        max_tries: Per-task retry cap; overrides ``WorkerSettings.max_tries``
            when the wrapper observes it via ARQ's ``max_tries`` kwarg on
            ``enqueue_job``.
        timeout_s: Per-task job timeout applied by the wrapper.
        retriable_on: Tuple of typed transient handler exceptions converted by
            this wrapper into ARQ Retry. Workflow states may additionally use
            StateSpec.retriable_on inside the durable engine.
        definition: Frozen workflow definition. ``None`` means the wrapped
            body runs directly (D-06). Otherwise the wrapper invokes
            :meth:`DurableStateMachine.execute` (D-05).
    """

    fn: _ArqJob
    name: str
    track: str
    module_id: str
    max_tries: int
    timeout_s: float
    retriable_on: tuple[type[BaseException], ...]
    definition: WorkflowDefinition | None


class _Registry:
    """In-process PlatformTask registry.

    The registry is populated at import time as module code executes the
    ``@platform_task`` decorator. ``WorkerSettings.functions`` reads
    :meth:`all_functions` so the ARQ functions list is never hand-maintained
    (D-02).

    Duplicate registration raises ``ValueError`` to prevent one module
    silently shadowing another's handler with the same qualified name.
    """

    def __init__(self) -> None:
        self._tasks: dict[str, PlatformTask] = {}

    def register(self, task: PlatformTask) -> None:
        if task.name in self._tasks:
            raise ValueError(
                f"PlatformTask {task.name!r} already registered; "
                "double-registration is refused to prevent silent override.",
            )
        self._tasks[task.name] = task

    def get_task(self, name: str) -> PlatformTask | None:
        return self._tasks.get(name)

    def all_functions(self) -> list[_ArqFunction]:
        # Return ``arq.worker.Function`` objects keyed on the fully-qualified
        # ``{fn.__module__}.{fn.__qualname__}`` registry name so ARQ's
        # internal function map cannot collide across modules that happen to
        # share a bare callable name (see the qualified-name contract in
        # ``docs/TASK_QUEUE_OPS.md``, #40-5). Without the
        # explicit ``name=`` override ARQ would fall back to
        # ``coroutine.__qualname__`` (bare), and a second module defining
        # e.g. ``run_target_analysis`` would silently overwrite the first --
        # the queue dispatches the right job id but the wrong module's body
        # would execute.
        #
        # Order is preserved from ``dict.values()`` so ARQ's ``functions``
        # map is deterministic across restarts.
        return [
            _arq_func(t.fn, name=t.name, timeout=t.timeout_s, max_tries=t.max_tries)
            for t in self._tasks.values()
        ]

    @property
    def tasks(self) -> list[PlatformTask]:
        """Snapshot of registered tasks in registration order."""
        return list(self._tasks.values())

    def clear(self) -> None:
        """Test helper -- clear the registry. Not called by production code."""
        self._tasks.clear()


# Module-level registry instance. Populated at ARQ worker startup by
# tasks/worker.py:_bootstrap_platform_tasks().
_REGISTRY: _Registry = _Registry()


async def _ensure_run_record(run_id: str, query_text: str) -> None:
    """Insert a WorkflowRunRecord for ``run_id`` if one does not exist.

    The scan submission endpoint creates a TaskRecord but no WorkflowRunRecord.
    ``workflow_state_cursor`` has an FK → ``workflowrunrecord.id``, so the
    cursor INSERT fails with an IntegrityError (FK violation) when the run
    record is absent. This helper ensures the record exists before the engine
    starts. Concurrent retries are safe -- INSERT ON CONFLICT DO NOTHING.
    """
    from aila.platform.tasks.queue import (
        _current_task_execution_user_id,
        _current_task_team_id,
        set_transaction_local_identity,
    )
    from aila.storage.database import async_session_scope
    from aila.storage.db_models import WorkflowRunRecord

    # Stamp the running task's team so team-scoped readers surface this run;
    # outside a task the context var default (None) leaves it unscoped (#36).
    team_id = _current_task_team_id.get()
    tbl = WorkflowRunRecord.__table__  # type: ignore[attr-defined]
    async with async_session_scope() as session:
        await set_transaction_local_identity(
            session,
            user_id=_current_task_execution_user_id.get(),
            team_id=team_id,
        )
        await session.execute(
            pg_insert(tbl)
            .values(id=run_id, query_text=query_text, status="running", team_id=team_id)
            .on_conflict_do_nothing(index_elements=["id"])
        )
        await session.commit()


async def _workflow_run_status(run_id: str) -> str | None:
    """Return the ``WorkflowRunRecord.status`` the engine recorded for ``run_id``.

    The engine closes the run row in the same transaction as the terminal
    cursor (``run_lifecycle.finalize_run``): ``completed`` for
    ``__succeeded__``, ``failed`` for ``__failed__`` / ``__crashed__``,
    ``cancelled`` for ``__cancelled__``. A normal return from
    ``DurableStateMachine.execute`` therefore carries its outcome here.
    """
    from aila.storage.database import async_session_scope
    from aila.storage.db_models import WorkflowRunRecord

    status_col = WorkflowRunRecord.__table__.c.status  # type: ignore[attr-defined]
    id_col = WorkflowRunRecord.__table__.c.id  # type: ignore[attr-defined]
    async with async_session_scope() as session:
        row = (await session.execute(sa.select(status_col).where(id_col == run_id))).first()
    return None if row is None else str(row[0])


async def _update_plan_json(run_id: str, plan: dict[str, Any]) -> None:
    """Persist ``plan_json`` for ``run_id`` (D-13).

    Uses ``.returning(WorkflowRunRecord.run_id)`` so that asyncpg returns the
    matched row rather than the rowcount (asyncpg returns rowcount=-1 for DML
    without RETURNING, making a rowcount==0 check a permanent no-op).

    If the returned row is None the ``WorkflowRunRecord`` is missing and
    ``plan_json`` was never written -- that is a data-integrity violation, not a
    silent success. Raises ``WorkflowConflictError`` in that case.
    """
    from aila.storage.database import async_session_scope
    from aila.storage.db_models import WorkflowRunRecord

    run_id_col = WorkflowRunRecord.__table__.c.id  # type: ignore[attr-defined]
    async with async_session_scope() as session:
        result = await session.execute(
            sa.update(WorkflowRunRecord)
            .where(run_id_col == run_id)
            .values(plan_json=plan)
            .returning(run_id_col)
        )
        row = result.fetchone()
        if row is None:
            _dispatch_log.warning(
                "workflow.plan_json_update.row_missing",
                run_id=run_id,
            )
            raise WorkflowConflictError(
                f"WorkflowRunRecord missing for run_id={run_id!r} "
                "-- plan_json not persisted"
            )
        await session.commit()


async def _fail_run_before_handoff(run_id: str, definition: WorkflowDefinition) -> None:
    """Close a dispatcher run ``failed`` when the dispatch layer will not hand it off.

    Called when the dispatcher produced no usable ``selected_definition_id``, or
    selected a key that is not in ``dispatches_to``. A cursor already owned by
    another definition means the handoff happened and that inner definition owns
    the terminal, so nothing is written. The cursor row is locked so the check
    serializes against the engine's handoff.
    """
    from aila.storage.database import async_session_scope
    from aila.storage.db_models import WorkflowStateCursor

    cursor_table = WorkflowStateCursor.__table__  # type: ignore[attr-defined]
    async with async_session_scope() as session:
        owner = (
            await session.execute(
                sa.select(cursor_table.c.definition_id)
                .where(cursor_table.c.run_id == run_id)
                .with_for_update()
            )
        ).first()
        if owner is not None and owner[0] != definition.definition_id:
            return
        await finalize_run(session, run_id, definition, RESERVED_FAILED)
        await session.commit()


def _hash_initial_input(kwargs: dict[str, Any]) -> str:
    """Stable 16-hex-char hash of the initial task kwargs (moved from modules)."""
    blob = json.dumps(kwargs, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()[:16]


async def _run_two_phase_dispatch(
    task_context: TaskContext,
    definition: WorkflowDefinition,
    kwargs: dict[str, Any],
) -> dict[str, Any]:
    """Platform-owned two-phase dispatch execution.

    Called by ``@platform_task`` when ``definition.is_dispatcher=True``.
    Owns:
      1. WorkflowRunRecord row creation (idempotent upsert)
      2. First plan_json write (dispatcher definition + input hash)
      3. Dispatcher DurableStateMachine.execute call
      4. Inner definition resolution from ``definition.dispatches_to``
      5. Second plan_json write (inner definition + operation_mode)
      6. Inner DurableStateMachine.execute call
      7. Terminal output forwarding

    Args:
        task_context: Task context built by the @platform_task wrapper.
        definition: The dispatcher WorkflowDefinition (is_dispatcher=True).
        kwargs: Raw ARQ job kwargs (the caller payload).

    Returns:
        ``{"response": <payload>}`` on success, or
        ``{"response": None, "error": "<reason>"}`` on graceful failure.

    Raises:
        WorkflowConflictError: On missing plan_json row or unknown
            selected_definition_id (both are integrity violations).
    """
    run_id = task_context.task_id
    # Key verified from modules/vulnerability/workflow/task.py: kwargs["query"]
    query_text: str = str(kwargs.get("query") or "")
    initial_hash = _hash_initial_input(kwargs)

    # Step 1: ensure WorkflowRunRecord exists before the engine touches
    # workflow_state_cursor (FK → workflowrunrecord.id).
    await _ensure_run_record(run_id, query_text)

    # Step 2: first plan_json write -- dispatcher definition + input hash.
    await _update_plan_json(
        run_id,
        {
            "definition_id": definition.definition_id,
            "operation_mode": None,
            "initial_input_hash": initial_hash,
        },
    )

    # Step 3: run dispatcher.
    dispatcher_output = await DurableStateMachine.execute(
        run_id=run_id,
        definition=definition,
        initial_input=dict(kwargs),
    )

    # Graceful failure: dispatcher did not emit selected_definition_id.
    # DurableStateMachine.execute() returns state.input directly -- the terminal
    # handler's output dict. A successful dispatcher run carries
    # "selected_definition_id"; a crashed/failed run carries "error_class" /
    # "failed_state" instead.
    selected_id: str | None = dispatcher_output.get("selected_definition_id")
    if not isinstance(selected_id, str) or not selected_id:
        _dispatch_log.warning(
            "workflow.dispatch.dispatcher_failed",
            run_id=run_id,
            definition_id=definition.definition_id,
            dispatcher_error_class=dispatcher_output.get("error_class"),
            dispatcher_failed_state=dispatcher_output.get("failed_state"),
        )
        await _fail_run_before_handoff(run_id, definition)
        return {
            "response": None,
            "error": "dispatcher_failed",
            "dispatcher_output": dispatcher_output,
        }

    # Step 4: output_payload IS dispatcher_output -- engine returns state.input
    # directly (no "output" wrapper key exists).
    output_payload = dispatcher_output
    if not isinstance(selected_id, str) or not selected_id:
        _dispatch_log.warning(
            "workflow.dispatch.no_selected_definition_id",
            run_id=run_id,
            definition_id=definition.definition_id,
            output_keys=sorted(output_payload.keys()),
        )
        return {
            "response": None,
            "error": "dispatcher_produced_no_selected_definition_id",
        }

    if selected_id not in definition.dispatches_to:
        await _fail_run_before_handoff(run_id, definition)
        raise WorkflowConflictError(
            f"selected_definition_id {selected_id!r} not in dispatches_to "
            f"(run_id={run_id!r}, available={sorted(definition.dispatches_to.keys())})"
        )

    inner_definition = definition.dispatches_to[selected_id]

    # Derive operation_mode from the snapshot if the dispatcher left it.
    operation_mode: str | None = None
    snapshot_dict = output_payload.get("snapshot")
    if isinstance(snapshot_dict, dict):
        mode_val = snapshot_dict.get("operation_mode")
        if isinstance(mode_val, str) and mode_val:
            operation_mode = mode_val

    # Step 5: second plan_json write -- inner definition + mode.
    await _update_plan_json(
        run_id,
        {
            "definition_id": inner_definition.definition_id,
            "operation_mode": operation_mode,
            "initial_input_hash": initial_hash,
        },
    )

    # Step 6: run inner definition under the same run_id.
    # allow_phase_handoff=True on the inner definition atomically resets the
    # cursor from the dispatcher's terminal to the inner's start_state.
    inner_input = {
        k: v for k, v in output_payload.items() if k != "selected_definition_id"
    }
    terminal_output = await DurableStateMachine.execute(
        run_id=run_id,
        definition=inner_definition,
        initial_input=inner_input,
    )

    # Step 7: extract and forward response.
    # terminal_output is state.input from the inner engine run -- the last
    # handler's output dict. state_response_emit places {"response": ...} at
    # the top level (no "output" wrapper key exists).
    response = terminal_output.get("response") if isinstance(terminal_output, dict) else None
    if response is None:
        error_detail = (
            terminal_output.get("error")
            or terminal_output.get("error_class")
            or terminal_output.get("message")
            or "inner_workflow_returned_no_response"
        )
        failed_state = terminal_output.get("failed_state")
        _dispatch_log.warning(
            "workflow.dispatch.no_response",
            run_id=run_id,
            inner_definition_id=inner_definition.definition_id,
            error=error_detail,
            failed_state=failed_state,
            terminal_keys=sorted(terminal_output.keys()),
        )
        return {
            "response": None,
            "error": f"inner_workflow_failed_at_{failed_state}: {error_detail}" if failed_state else str(error_detail),
            "inner_output": terminal_output,
        }

    return {"response": response}


async def _load_task_identity(
    task_id: str,
) -> tuple[str, str | None, str | None, str | None, str | None]:
    """Load legacy attribution plus personal execution identity for TaskContext.

    Returns ``("__unknown__", None, None, None, None)`` when the record is
    missing. Nullable fields remain unset for historical, API-key, and system
    records rather than guessing a principal from their legacy user_id.
    """
    # Imports deferred so template.py is safe to import at ARQ worker boot
    # before the DB is reachable (registry population must not hit Postgres).
    from aila.platform.tasks.models import TaskRecord
    from aila.storage.database import async_session_scope

    async with async_session_scope() as session:
        record: TaskRecord | None = (
            await session.exec(select(TaskRecord).where(TaskRecord.id == task_id))
        ).first()
    if record is None:
        return "__unknown__", None, None, None, None
    return (
        record.user_id,
        getattr(record, "team_id", None),
        record.owner_user_id,
        record.execution_user_id,
        record.icuhub_grant_id,
    )


async def _load_required_task_identity(
    task_id: str,
) -> tuple[str, str | None, str | None, str | None, str | None]:
    """Load one exact queued/running row or refuse admission before user code."""
    from aila.platform.tasks.models import TaskRecord, TaskStatus
    from aila.storage.database import async_session_scope

    async with async_session_scope() as session:
        record = (
            await session.exec(select(TaskRecord).where(TaskRecord.id == task_id))
        ).first()
    if record is None:
        raise PermissionError(f"Task {task_id!r} has no persisted TaskRecord; admission refused")
    if record.status not in (TaskStatus.QUEUED, TaskStatus.RUNNING):
        raise PermissionError(
            f"Task {task_id!r} is terminal, paused, or tombstoned; admission refused"
        )
    return (
        record.user_id,
        record.team_id,
        record.owner_user_id,
        record.execution_user_id,
        record.icuhub_grant_id,
    )


def platform_task(
    *,
    track: str,
    module_id: str,
    max_tries: int = 3,
    timeout_s: float = 3600.0,
    retriable_on: tuple[type[BaseException], ...] = (),
    definition: WorkflowDefinition | None = None,
    require_task_record: bool = False,
) -> Callable[[Callable[..., Awaitable[dict[str, Any]]]], _ArqJob]:
    """Register an async callable as an ARQ-callable platform task.

    Usage::

        @platform_task(track="vulnerability", module_id="vulnerability")
        async def my_task(ctx: TaskContext, **kwargs: Any) -> dict[str, Any]:
            return {"summary": "done", "findings_written": 12}

    With a workflow definition the wrapper delegates to the engine; the
    body never runs directly (D-05)::

        @platform_task(
            track="vulnerability",
            module_id="vulnerability",
            definition=VULNERABILITY_ANALYZE_FLEET,
        )
        async def analyze_fleet(ctx: TaskContext, **kwargs: Any) -> dict[str, Any]:
            # Wrapper delegates to DurableStateMachine.execute.
            ...

    Raises:
        TypeError: If the decorated callable is not ``async def``.
        ValueError: If a task with the same qualified name is already
            registered (set via ``_REGISTRY.register``).

        ``require_task_record=True`` refuses queued execution when the exact
        expected TaskRecord is absent. Direct in-process dispatch is unchanged.
    """

    def _decorator(fn: Callable[..., Awaitable[dict[str, Any]]]) -> _ArqJob:
        if not inspect.iscoroutinefunction(fn):
            raise TypeError(
                f"@platform_task requires an `async def` function; "
                f"got {type(fn).__name__} for {fn!r}",
            )

        registry_name = f"{fn.__module__}.{fn.__qualname__}"

        @functools.wraps(fn)
        async def _wrapper(ctx: dict[str, Any], **kwargs: Any) -> dict[str, Any]:
            # Deferred import: hooks.py imports template.py indirectly via
            # worker.py at boot, so a top-level import would form a cycle
            # during `aila.platform.tasks` package init.
            from aila.api.auth import TeamContext, resolve_current_user_auth
            from aila.platform.services.icuhub import (
                bind_icuhub_principal,
                resolve_icuhub_principal,
            )
            from aila.platform.services.team_scope import team_context_scope
            from aila.platform.tasks.hooks import _JobOutcome, _stash_outcome
            from aila.platform.tasks.queue import (
                _current_task_execution_user_id,
                _current_task_icuhub_grant_id,
                _current_task_owner_user_id,
                _current_task_team_id,
                _current_task_user_id,
            )

            job_id = str(ctx.get("job_id", ""))
            job_try = int(ctx.get("job_try", 1))
            direct_dispatch = _DIRECT_DISPATCH_STATE.get()

            if direct_dispatch is None:
                identity_loader = (
                    _load_required_task_identity
                    if require_task_record
                    else _load_task_identity
                )
                (
                    user_id,
                    team_id,
                    owner_user_id,
                    execution_user_id,
                    icuhub_grant_id,
                ) = await identity_loader(job_id)
            else:
                identity = direct_dispatch.identity
                user_id = identity.user_id
                team_id = identity.team_id
                owner_user_id = identity.user_id if identity.auth_type == "user" else None
                execution_user_id = owner_user_id
                icuhub_grant_id = identity.icuhub_grant_id
            task_context = TaskContext(
                task_id=job_id,
                job_try=job_try,
                user_id=user_id,
                team_id=team_id,
                owner_user_id=owner_user_id,
                execution_user_id=execution_user_id,
                icuhub_grant_id=icuhub_grant_id,
            )

            # A queued identity is only a historical claim. Reauthorize the
            # current DB user and exact effective resource team before any
            # personal handler, workflow, or ORM work. In particular, never
            # let a home move silently retarget an old unscoped task.
            task_is_admin = team_id is None
            if execution_user_id is not None:
                current_auth = await resolve_current_user_auth(
                    execution_user_id,
                    requested_team_id=team_id,
                )
                if current_auth.team_id != team_id:
                    raise PermissionError(
                        "Task execution team no longer matches the current user scope"
                    )
                task_is_admin = current_auth.is_platform_admin and team_id is None

            # #53: expose this task's team_id so a follow-up submitted from the
            # body (or a nested agent) inherits it without threading team_id
            # through every worker submit site. Reset in finally so a worker
            # that runs many jobs never leaks one job's team into the next.
            _team_token = _current_task_team_id.set(team_id)
            # #53: also expose the authenticated user_id so tools that write
            # audit rows can bind identity to the caller instead of trusting
            # agent-supplied strings (AuditLogTool).
            _user_token = _current_task_user_id.set(user_id)
            _owner_token = _current_task_owner_user_id.set(owner_user_id)
            _execution_token = _current_task_execution_user_id.set(execution_user_id)
            _grant_token = _current_task_icuhub_grant_id.set(icuhub_grant_id)
            # #53: bind the ambient TeamContext for this task so bare
            # ``UnitOfWork()`` / ``async_session_scope()`` opened inside the
            # body auto-inherit tenant scope. team_id=None means an
            # admin/system task (platform sweeps, cross-team reapers) and
            # yields the god-tier bypass -- exactly today's behavior.
            _team_ctx_cm = team_context_scope(
                TeamContext(team_id=team_id, is_admin=task_is_admin),
            )
            _team_ctx_cm.__enter__()

            # Clear any outer principal immediately. A personal task with a
            # grant then resolves that exact grant -- never the user's newer
            # current link -- and binds it for token brokers and MCP/REST.
            _principal_cm = bind_icuhub_principal(None)
            await _principal_cm.__aenter__()
            # Direct handlers need the generic refresher; workflow handlers
            # already run inside the engine's equivalent heartbeat scope.
            _heartbeat_cm = (
                _heartbeat_while_running(job_id)
                if definition is None
                else contextlib.nullcontext()
            )
            await _heartbeat_cm.__aenter__()

            try:
                if execution_user_id is not None and icuhub_grant_id is not None:
                    principal = await resolve_icuhub_principal(
                        execution_user_id,
                        team_id=team_id,
                        grant_id=icuhub_grant_id,
                    )
                    await _principal_cm.__aexit__(None, None, None)
                    _principal_cm = bind_icuhub_principal(principal)
                    await _principal_cm.__aenter__()

                if direct_dispatch is not None:
                    direct_dispatch.task_started = True
                if definition is not None:
                    if definition.is_dispatcher:
                        # Phase 183: platform-owned two-phase dispatch. The
                        # helper owns run_record, both plan_json writes,
                        # dispatcher execution, inner resolution, and inner
                        # execution. The body (fn) never runs.
                        result = await _run_two_phase_dispatch(
                            task_context, definition, dict(kwargs)
                        )
                    else:
                        # D-05: workflow-engine task. Pass kwargs as initial_input.
                        # The engine inserts workflow_state_cursor with an FK
                        # to workflowrunrecord.id, so the run record MUST
                        # exist before execute() touches the cursor -- same
                        # invariant the two-phase path enforces. Without
                        # this the cursor INSERT raises IntegrityError, the
                        # transaction rolls back, and the engine reports the
                        # row 'vanished'. Synthesize a query_text from
                        # kwargs['query'] when present, else a deterministic
                        # workflow:<definition_id> tag so the row is auditable.
                        query_text = str(
                            kwargs.get("query")
                            or f"workflow:{definition.definition_id}",
                        )
                        await _ensure_run_record(
                            task_context.task_id, query_text,
                        )
                        result = await DurableStateMachine.execute(
                            task_context.task_id,
                            definition,
                            initial_input=dict(kwargs),
                        )
                else:
                    # D-06: direct single-stage execution. The body owns
                    # its return shape; we only require it be a dict.
                    result = await fn(task_context, **kwargs)

                # The engine returns normally for every terminal cursor, so
                # a workflow run's outcome is read from the run row it
                # closed: a failed or crashed run is not a success, and a
                # cancelled run is recorded cancelled.
                outcome = _JobOutcome(kind="success", result=result)
                run_status: str | None = None
                if definition is not None:
                    run_status = await _workflow_run_status(task_context.task_id)
                    if run_status == "failed":
                        outcome = _JobOutcome(kind="workflow_failed", result=result)
                    elif run_status == "cancelled":
                        outcome = _JobOutcome(kind="cancelled", result=result)
                if direct_dispatch is not None:
                    result_error = result.get("error") if isinstance(result, dict) else None
                    if run_status == "failed" or (
                        isinstance(result, dict)
                        and result.get("response") is None
                        and result_error is not None
                    ):
                        direct_dispatch.terminal_error = str(
                            result_error or "Module workflow reached a failed terminal state"
                        )
                _stash_outcome(job_id, job_try, outcome)
                return result

            except retriable_on as retryable:
                # Direct handlers declare typed transient failures through the
                # decorator; only this authority converts them to ARQ Retry.
                _stash_outcome(
                    job_id,
                    job_try,
                    _JobOutcome(
                        kind="retry_signalled",
                        exception=retryable,
                        exception_class=type(retryable).__name__,
                    ),
                )
                raise Retry(defer=default_backoff(job_try - 1)) from retryable

            except WorkflowConflictError as conflict:
                # D-09/D-14 last row: engine optimistic-lock conflict -- let
                # ARQ reschedule via its native Retry exception. The hook
                # sees ``kind="retry_signalled"`` and leaves TaskRecord
                # RUNNING (Branch 2).
                _stash_outcome(
                    job_id,
                    job_try,
                    _JobOutcome(
                        kind="retry_signalled",
                        exception=conflict,
                        exception_class=type(conflict).__name__,
                    ),
                )
                # job_try is ARQ's 1-based attempt counter, so during the first
                # attempt (job_try=1) zero retries have completed and the defer
                # must be default_backoff(0) in [1.0, 2.0). Passing job_try
                # directly made every retry one exponent too high (#40).
                raise Retry(defer=default_backoff(job_try - 1)) from conflict

            except Retry as retry_exc:
                # The handler (or a nested wrapper) already chose to retry.
                _stash_outcome(
                    job_id,
                    job_try,
                    _JobOutcome(
                        kind="retry_signalled",
                        exception=retry_exc,
                        exception_class=type(retry_exc).__name__,
                    ),
                )
                raise

            except asyncio.CancelledError as cancel_exc:
                if direct_dispatch is not None:
                    direct_dispatch.task_exception = True
                _stash_outcome(
                    job_id,
                    job_try,
                    _JobOutcome(
                        kind="cancelled",
                        exception=cancel_exc,
                        exception_class=type(cancel_exc).__name__,
                    ),
                )
                raise

            except TimeoutError as timeout_exc:
                if direct_dispatch is not None:
                    direct_dispatch.task_exception = True
                _stash_outcome(
                    job_id,
                    job_try,
                    _JobOutcome(
                        kind="timeout",
                        exception=timeout_exc,
                        exception_class=type(timeout_exc).__name__,
                    ),
                )
                raise

            except BaseException as exc:
                if direct_dispatch is not None:
                    direct_dispatch.task_exception = True
                _stash_outcome(
                    job_id,
                    job_try,
                    _JobOutcome(
                        kind="exception",
                        exception=exc,
                        exception_class=type(exc).__name__,
                    ),
                )
                raise
            finally:
                await _heartbeat_cm.__aexit__(None, None, None)
                await _principal_cm.__aexit__(None, None, None)
                _team_ctx_cm.__exit__(None, None, None)
                _current_task_icuhub_grant_id.reset(_grant_token)
                _current_task_execution_user_id.reset(_execution_token)
                _current_task_owner_user_id.reset(_owner_token)
                _current_task_user_id.reset(_user_token)
                _current_task_team_id.reset(_team_token)

        # ARQ registration is keyed by the qualified ``registry_name``
        # passed to ``_arq_func(name=...)`` in ``PlatformTaskRegistry.
        # all_functions``, so the wrapper's ``__name__`` is not what ARQ
        # dispatches on. Set it to ``registry_name`` anyway so that
        # ``repr(_wrapper)`` and stack traces show the module-qualified
        # key instead of the bare handler name -- two modules defining a
        # same-named handler no longer look identical in logs.
        _wrapper.__name__ = registry_name
        _wrapper.__qualname__ = registry_name
        _wrapper.__module__ = fn.__module__

        task = PlatformTask(
            fn=cast(_ArqJob, _wrapper),
            name=registry_name,
            track=track,
            module_id=module_id,
            max_tries=max_tries,
            timeout_s=timeout_s,
            retriable_on=retriable_on,
            definition=definition,
        )
        _REGISTRY.register(task)
        return cast(_ArqJob, _wrapper)

    return _decorator
