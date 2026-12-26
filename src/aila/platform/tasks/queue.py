"""TaskQueue -- platform-owned task submission API.

Modules receive a TaskQueue instance on context.task_queue and call submit()
to enqueue background work. They never touch ARQ, Redis, or TaskRecord
directly -- the platform owns the infrastructure boundary.

Per D-27/HANG-03: submit() is async. Await it from any async context
(FastAPI routes, @platform_task handlers).

Decision references:
- D-02: track → 1:1 to ARQ queue name (arq:queue:{track})
- D-04: fn_path validated against module boundary at submit time
- D-13: depends_on=[task_id] holds task in WAITING status
- D-14: TopologicalSorter rejects circular depends_on
- D-19 (revised Phase 178): Redis is REQUIRED. There is no sync fallback.
  If Redis is unreachable at submit time we raise WorkerUnreachableError
  (HTTP 503 via the envelope pipeline) rather than silently executing the
  task in-process. The previous in-process fallback path was removed
  because it (a) blocked the event loop, (b) defeated retries/checkpoints,
  and (c) created orphan DB records whenever callers interpreted the
  silent fallback as a successful enqueue.
- D-23: Redis URL from ConfigRegistry namespace="platform", key="redis_url" (INFRA-02)
"""

from __future__ import annotations

import contextvars
import hashlib
import inspect
import json
import logging
import uuid
from collections.abc import Callable, Sequence
from datetime import UTC, datetime, timedelta
from graphlib import CycleError, TopologicalSorter
from typing import Any
from urllib.parse import urlsplit, urlunsplit

from arq.connections import RedisSettings, create_pool
from arq.jobs import Job, ResultNotFound
from redis import asyncio as aioredis
from redis.exceptions import RedisError
from sqlalchemy import cast, text
from sqlalchemy import delete as _delete
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlmodel import func, select

from aila.api.constants import MODULE_ID_PLATFORM
from aila.platform.exceptions import WorkerUnreachableError
from aila.platform.tasks.constants import (
    ARQ_IN_PROGRESS_PREFIX,
    ARQ_JOB_PREFIX,
    ARQ_QUEUE_KEY_TEMPLATE,
    ARQ_RESULT_PREFIX,
    ARQ_RETRY_PREFIX,
    CONFIG_KEY_REDIS_URL,
    CONFIG_NS_PLATFORM,
    QUEUE_DRAINING_KEY,
)
from aila.platform.tasks.models import TaskHandle, TaskRecord, TaskStatus
from aila.platform.workflows.types import (
    RESERVED_PAUSED,
    RESERVED_TERMINAL_STATES,
)
from aila.storage.database import async_session_scope

__all__ = [
    "AmbiguousTaskSubmissionError",
    "TaskQueue",
    "requeue_same_job_id",
    "resolve_root_icuhub_grant",
    "set_transaction_local_identity",
]

_log = logging.getLogger(__name__)


class AmbiguousTaskSubmissionError(WorkerUnreachableError):
    """Redis may have accepted the deterministic job; never blindly resubmit it."""

    def __init__(self, task_id: str) -> None:
        self.task_id = task_id
        super().__init__(
            f"Task {task_id} enqueue outcome is ambiguous; reconcile the exact job before retrying."
        )

# #53: team_id of the currently-running task. The @platform_task wrapper sets
# this from the running TaskRecord before invoking the body; submit() reads it
# so a follow-up task spawned inside a worker inherits its parent's team_id
# without every worker/agent submit site threading it explicitly. It is None
# outside any task execution (request handlers, cron), so root submits still
# pass team_id explicitly.
_current_task_team_id: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "aila_current_task_team_id", default=None,
)

# #53: user_id of the currently-running task. Set alongside
# ``_current_task_team_id`` from the running TaskRecord in the
# ``@platform_task`` wrapper. Read by tools that need the authenticated
# identity of the caller (AuditLogTool, follow-up submits) so an agent
# cannot spoof ``user_id`` through tool input. Unset outside a task
# execution (request handlers, cron); tool sites fall back to ``"system"``.
_current_task_user_id: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "aila_current_task_user_id", default=None,
)

# Personal execution identity is inherited only from an enclosing task. Root
# submissions classify the caller as a human or API key below; an explicit
# user_id="system" remains a true system submission and never inherits these.
_current_task_owner_user_id: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "aila_current_task_owner_user_id", default=None,
)
_current_task_execution_user_id: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "aila_current_task_execution_user_id", default=None,
)
_current_task_icuhub_grant_id: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "aila_current_task_icuhub_grant_id", default=None,
)


async def set_transaction_local_identity(
    session: Any,
    *,
    user_id: str | None,
    team_id: str | None,
) -> None:
    """Bind PostgreSQL's transaction-local user/team settings for a personal write.

    ``SET LOCAL`` semantics are obtained through ``set_config(..., true)`` so
    pooled connections cannot retain identity after commit or rollback. The
    empty team value is the existing RLS convention for a god-tier user.
    System and API-key records deliberately do not acquire a personal context.
    """
    if user_id is None:
        return
    await session.execute(
        text(
            "SELECT set_config('app.user_id', :user_id, true), "
            "set_config('app.team_id', :team_id, true)"
        ),
        {"user_id": user_id, "team_id": team_id or ""},
    )


def _env_redis_url() -> str | None:
    """Return ``AILA_PLATFORM_REDIS_URL`` from the environment (None when unset).

    Non-``TaskQueue`` call sites (e.g. :class:`aila.platform.tasks.storage.TaskRepository`
    status-transition helpers) reach the same Redis broker as ``TaskQueue.submit``
    but do not carry a ``ConfigRegistry`` reference. Mirrors the env-only
    lookup used by ``worker._reconcile_orphan_arq_locks`` /
    ``worker._sweep_orphan_running_tasks`` so all three code paths agree on
    which Redis they talk to when only the env is present.
    """
    import os

    url = os.environ.get("AILA_PLATFORM_REDIS_URL", "").strip()
    return url or None


def _redis_endpoint(redis_url: str) -> str:
    """Return a log-safe Redis endpoint without userinfo, query, or fragment."""
    try:
        parsed = urlsplit(redis_url)
        hostname = parsed.hostname or ""
        if not hostname:
            return "<redacted Redis DSN>"
        host = f"[{hostname}]" if ":" in hostname else hostname
        if parsed.port is not None:
            host = f"{host}:{parsed.port}"
        return urlunsplit((parsed.scheme, host, parsed.path, "", ""))
    except ValueError:
        return "<redacted Redis DSN>"


async def resolve_root_icuhub_grant(
    *,
    auth_type: str,
    user_id: str,
    team_id: str | None,
    grant_id: str | None = None,
    required: bool = False,
) -> str | None:
    """Validate the exact current grant for an interactive root submission.

    Roots may bind the user's current active grant. Continuations instead use
    their persisted grant through ``_resolve_submission_identity``. Unlinked or
    inactive users can still submit unrelated work, but ICUHUB-dependent roots
    and every explicit selection fail closed. API-key/system callers never
    acquire a personal grant.
    """
    from aila.platform.services.icuhub import (
        IcuHubGrantInactiveError,
        IcuHubGrantRequiredError,
        resolve_icuhub_principal,
    )

    if auth_type != "user":
        if grant_id is not None or required:
            raise IcuHubGrantRequiredError(
                "ICUHUB-dependent work requires an interactive user grant"
            )
        return None
    try:
        principal = await resolve_icuhub_principal(
            user_id,
            team_id=team_id,
            grant_id=grant_id,
        )
    except (IcuHubGrantRequiredError, IcuHubGrantInactiveError):
        if required or grant_id is not None:
            raise
        return None
    return principal.grant_id


def qualified_task_name(fn: Callable[..., object]) -> str:
    """Return the ARQ registry key for ``fn`` without double-qualifying.

    ``@platform_task`` decorates a callable by replacing ``__qualname__``
    with the full dotted ``registry_name`` (template.py), so joining
    ``module.__name__`` onto it again yields a doubled path
    (``aila.modules.vr.workflow.task.aila.modules.vr.workflow.task.run_vr_investigate``)
    that ARQ cannot resolve -- the function map is keyed on the
    single-qualified name. Plain module-level callables still carry a bare
    ``__qualname__`` and need the module prefix joined.

    Example: "aila.modules.vulnerability.tasks.scan"

    Raises:
        ValueError: If inspect.getmodule(fn) returns None.
    """
    module = inspect.getmodule(fn)
    if module is None:
        raise ValueError(
            f"Cannot determine module for callable {fn!r}. "
            "Ensure fn is defined at module scope, not as a local lambda."
        )
    qualname = fn.__qualname__
    if qualname.startswith(f"{module.__name__}."):
        return qualname
    return f"{module.__name__}.{qualname}"


async def _enqueue_arq_job_detailed(
    track: str,
    task_id: str,
    fn_name: str,
    kwargs: dict[str, object],
    redis_url: str,
    defer_seconds: float = 0.0,
) -> str:
    """Return ``enqueued`` or ``ambiguous`` without discarding broker state.

    ARQ ``None`` means the deterministic id already has a job/result. A lost
    response after ZADD is indistinguishable from a pre-write transport fault;
    both are therefore ambiguous and callers must reconcile, never replay.
    """
    pool = None
    job = None
    try:
        settings = RedisSettings.from_dsn(redis_url)
        pool = await create_pool(settings)
        queue_key = ARQ_QUEUE_KEY_TEMPLATE.format(track=track)
        enqueue_kwargs: dict = {
            "_queue_name": queue_key,
            "_job_id": task_id,
            **kwargs,
        }
        if defer_seconds > 0:
            enqueue_kwargs["_defer_by"] = timedelta(seconds=defer_seconds)
        job = await pool.enqueue_job(fn_name, **enqueue_kwargs)
        return "enqueued" if job is not None else "ambiguous"
    except Exception as exc:
        _log.error(
            "Redis enqueue outcome ambiguous (endpoint=%s): %s",
            _redis_endpoint(redis_url), type(exc).__name__,
        )
        return "ambiguous"
    finally:
        if pool is not None:
            try:
                await pool.aclose()
            except Exception as exc:
                if job is None:
                    _log.error("Redis close failed after ambiguous enqueue: %s", type(exc).__name__)
                else:
                    _log.warning("Redis close failed after accepted enqueue: %s", type(exc).__name__)


async def _enqueue_arq_job(
    track: str,
    task_id: str,
    fn_name: str,
    kwargs: dict[str, object],
    redis_url: str,
    defer_seconds: float = 0.0,
) -> bool:
    """Preserve the legacy boolean boundary for unrelated task submissions."""
    return await _enqueue_arq_job_detailed(
        track=track,
        task_id=task_id,
        fn_name=fn_name,
        kwargs=kwargs,
        redis_url=redis_url,
        defer_seconds=defer_seconds,
    ) == "enqueued"


async def _compensate_arq_enqueue(
    *,
    track: str,
    task_id: str,
    redis_url: str,
) -> bool:
    """Atomically remove one still-queued job after its DB claim rolls back.

    A job already dequeued by a worker is left untouched; its TaskRecord guard
    observes the rolled-back terminal/paused state. No in-progress lock or
    retained result belonging to an earlier attempt is deleted.
    """
    client = aioredis.Redis.from_url(redis_url, socket_connect_timeout=2.0)
    queue_key = ARQ_QUEUE_KEY_TEMPLATE.format(track=track)
    try:
        removed = await client.eval(
            "if redis.call('zrem', KEYS[1], ARGV[1]) == 1 then "
            "return redis.call('del', KEYS[2]) else return 0 end",
            2,
            queue_key,
            f"{ARQ_JOB_PREFIX}{task_id}",
            task_id,
        )
        return bool(removed)
    except (OSError, TimeoutError, RedisError, RuntimeError) as exc:
        _log.error(
            "ARQ compensation failed (endpoint=%s, task=%s): %s",
            _redis_endpoint(redis_url), task_id, type(exc).__name__,
        )
        return False
    finally:
        try:
            await client.aclose()
        except (OSError, RuntimeError) as close_exc:
            _log.debug(
                "ARQ compensation close failed for %s: %s",
                task_id, type(close_exc).__name__,
            )


async def _drop_arq_in_progress_key(task_id: str, redis_url: str) -> bool:
    """Best-effort delete of ``arq:in-progress:<task_id>`` from Redis.

    Mirrors ``worker._sweep_orphan_running_tasks`` which deletes the same
    key when a task is force-cancelled. A failed delete does NOT reverse
    the caller's DB-side transition -- the cron reaper reconciles orphan
    keys on the next sweep. Returns True on a clean delete, False on
    failure.
    """
    client: aioredis.Redis | None = None
    try:
        client = aioredis.Redis.from_url(redis_url, socket_connect_timeout=2.0)
        await client.delete(f"{ARQ_IN_PROGRESS_PREFIX}{task_id}")
        return True
    except (OSError, TimeoutError, RedisError, RuntimeError, ValueError) as exc:
        _log.warning(
            "queue._drop_arq_in_progress_key(%s) failed: %s -- reaper "
            "will reconcile on the next sweep", task_id, exc,
        )
        return False
    finally:
        if client is not None:
            try:
                await client.aclose()
            except (OSError, TimeoutError, RedisError, RuntimeError) as close_exc:
                _log.debug(
                    "queue._drop_arq_in_progress_key(%s) client.aclose() failed: %s",
                    task_id, close_exc,
                )


async def requeue_same_job_id(task_id: str, *, track: str | None = None) -> bool:
    """Resume one live checkpoint under its original tracked job id.

    The workflow cursor is locked first and the TaskRecord second, matching
    pause/cancel/re-enqueue ownership order. Both locks remain held through
    the ARQ enqueue and TaskRecord reset, so concurrent resumers have one
    winner and a pause/cancel either lands entirely before this operation or
    entirely after it. Paused/terminal cursors and non-RUNNING TaskRecords
    are never resurrected. A present ARQ in-progress lock is authoritative;
    this primitive never deletes one.
    """
    from aila.storage.db_models import WorkflowStateCursor

    async with async_session_scope() as session:
        cursor = (await session.exec(
            select(WorkflowStateCursor)
            .where(WorkflowStateCursor.run_id == task_id)
            .with_for_update()
        )).first()
        if (
            cursor is None
            or cursor.current_state == RESERVED_PAUSED
            or cursor.current_state in RESERVED_TERMINAL_STATES
        ):
            return False

        record = (await session.exec(
            select(TaskRecord)
            .where(TaskRecord.id == task_id)
            .with_for_update()
        )).first()
        if record is None or record.status != TaskStatus.RUNNING.value:
            return False
        effective_track = track or record.track
        if not effective_track or not record.fn_path:
            _log.warning(
                "queue.requeue_same_job_id(%s): missing track / fn_path -- "
                "cannot resume", task_id,
            )
            return False
        try:
            task_kwargs = json.loads(record.kwargs_json) if record.kwargs_json else {}
        except (TypeError, ValueError) as exc:
            _log.warning(
                "queue.requeue_same_job_id(%s): kwargs_json malformed (%s) "
                "-- cannot resume", task_id, exc,
            )
            return False
        redis_url = _env_redis_url()
        if not redis_url:
            _log.warning(
                "queue.requeue_same_job_id(%s): AILA_PLATFORM_REDIS_URL "
                "unset -- cannot resume", task_id,
            )
            return False

        client = aioredis.Redis.from_url(redis_url, socket_connect_timeout=2.0)
        try:
            if await client.exists(f"{ARQ_IN_PROGRESS_PREFIX}{task_id}"):
                _log.info(
                    "queue.requeue_same_job_id(%s): in-progress lock appeared; "
                    "the live worker owns the run", task_id,
                )
                return False
            # Clear only retained enqueue debris. The in-progress key was
            # absent above and is never a cleanup target for this primitive.
            await client.delete(
                f"{ARQ_JOB_PREFIX}{task_id}",
                f"{ARQ_RESULT_PREFIX}{task_id}",
                f"{ARQ_RETRY_PREFIX}{task_id}",
            )
        except (OSError, TimeoutError, RuntimeError) as exc:
            _log.warning(
                "queue.requeue_same_job_id(%s): ARQ debris clear failed: %s",
                task_id, exc,
            )
        finally:
            try:
                await client.aclose()
            except (OSError, RuntimeError) as close_exc:
                _log.debug(
                    "queue.requeue_same_job_id(%s) client.aclose() failed: %s",
                    task_id, close_exc,
                )

        enqueued = await _enqueue_arq_job(
            track=effective_track,
            task_id=task_id,
            fn_name=record.fn_path,
            kwargs=task_kwargs,
            redis_url=redis_url,
        )
        if not enqueued:
            _log.warning(
                "queue.requeue_same_job_id(%s): enqueue refused -- row left "
                "unchanged", task_id,
            )
            return False

        record.status = TaskStatus.QUEUED.value
        record.started_at = None
        record.heartbeat_at = None
        record.completed_at = None
        record.error = (
            (record.error or "")
            + f"[requeue_same_job_id: resumed under original job id {task_id}]\n"
        )
        record.updated_at = datetime.now(UTC)
        session.add(record)
        try:
            await session.commit()
        except IntegrityError:
            await session.rollback()
            compensated = await _compensate_arq_enqueue(
                track=effective_track,
                task_id=task_id,
                redis_url=redis_url,
            )
            _log.info(
                "queue.requeue_same_job_id(%s): reset skipped -- active "
                "duplicate input_hash already present; ARQ compensation=%s",
                task_id, compensated,
            )
            return False

    _log.info(
        "queue.requeue_same_job_id(%s): re-enqueued under same id track=%s",
        task_id, effective_track,
    )
    return True


async def _is_human_user(user_id: str) -> bool:
    """Distinguish a human UserRecord id from an API-key id or system label."""
    from aila.storage.db_models import UserRecord

    async with async_session_scope() as session:
        return await session.get(UserRecord, user_id) is not None


async def _load_recovery_identity(
    fn_path: str,
    kwargs: dict[str, object],
) -> tuple[str | None, str | None, str | None, str | None]:
    """Recover the latest personal identity for the same logical work item.

    This is used only by explicit recovery submissions. Normal submissions
    never infer a principal from historical rows.
    """
    investigation_id = kwargs.get("investigation_id")
    target_id = kwargs.get("target_id")
    branch_id = kwargs.get("branch_id")
    if not isinstance(investigation_id, str) and not isinstance(target_id, str):
        return None, None, None, None

    async with async_session_scope() as session:
        stmt = (
            select(TaskRecord)
            .where(TaskRecord.fn_path == fn_path)
            .where(TaskRecord.owner_user_id.is_not(None))
            .order_by(TaskRecord.created_at.desc())
            .limit(100)
        )
        if isinstance(investigation_id, str):
            stmt = stmt.where(TaskRecord.kwargs_json.like(f'%"{investigation_id}"%'))
        elif isinstance(target_id, str):
            stmt = stmt.where(TaskRecord.kwargs_json.like(f'%"{target_id}"%'))
        if isinstance(branch_id, str):
            stmt = stmt.where(TaskRecord.kwargs_json.like(f'%"{branch_id}"%'))
        candidates = (await session.exec(stmt)).all()

    for candidate in candidates:
        try:
            candidate_kwargs = json.loads(candidate.kwargs_json or "{}")
        except (TypeError, ValueError):
            continue
        if not isinstance(candidate_kwargs, dict):
            continue
        if investigation_id is not None and candidate_kwargs.get("investigation_id") != investigation_id:
            continue
        if target_id is not None and candidate_kwargs.get("target_id") != target_id:
            continue
        if branch_id is not None and candidate_kwargs.get("branch_id") != branch_id:
            continue
        return (
            candidate.owner_user_id,
            candidate.execution_user_id,
            candidate.icuhub_grant_id,
            getattr(candidate, "team_id", None),
        )
    return None, None, None, None


def _identity_payload(
    *,
    user_id: str,
    owner_user_id: str | None,
    execution_user_id: str | None,
    team_id: str | None,
    icuhub_grant_id: str | None,
) -> dict[str, str | None]:
    """Return the complete dedup/security identity for one submission."""
    return {
        "user_id": user_id,
        "owner_user_id": owner_user_id,
        "execution_user_id": execution_user_id,
        "team_id": team_id,
        "icuhub_grant_id": icuhub_grant_id,
    }


def _compute_task_input_hash(
    fn_path: str,
    kwargs: dict[str, object],
    identity: dict[str, str | None],
    *,
    continue_seq: str | None = None,
) -> str:
    """Hash function, exact JSON kwargs, and the full execution identity."""
    payload: dict[str, object] = {
        "fn": fn_path,
        "kwargs": kwargs,
        "identity": identity,
    }
    if continue_seq is not None:
        payload["_continue_seq"] = continue_seq
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def _record_matches_identity(
    record: TaskRecord,
    identity: dict[str, str | None],
) -> bool:
    """Never return a dedup winner whose persisted principal differs."""
    return all(getattr(record, key) == value for key, value in identity.items())


async def _resolve_submission_identity(
    *,
    user_id: str | None,
    team_id: str | None,
    owner_user_id: str | None,
    execution_user_id: str | None,
    icuhub_grant_id: str | None,
) -> tuple[str, str | None, str | None, str | None]:
    """Resolve root, continuation, personal, API-key, and system identity.

    Omitted identity inside a task inherits the complete parent identity.
    Explicit ``system`` is reserved for genuine system recovery and therefore
    clears personal identity. A root human gets separate owner and execution
    ids even before linking ICUHUB; an API-key id does not.
    """
    parent_user_id = _current_task_user_id.get()
    parent_owner_id = _current_task_owner_user_id.get()
    parent_execution_id = _current_task_execution_user_id.get()
    parent_grant_id = _current_task_icuhub_grant_id.get()

    if user_id is None:
        if parent_user_id is None:
            user_id = "system"
        else:
            user_id = parent_execution_id or parent_user_id
            if owner_user_id is None and execution_user_id is None:
                owner_user_id = parent_owner_id
                execution_user_id = parent_execution_id
                if icuhub_grant_id is None:
                    icuhub_grant_id = parent_grant_id
    elif user_id == "system":
        if any(
            value is not None
            for value in (owner_user_id, execution_user_id, icuhub_grant_id)
        ):
            raise ValueError("System work cannot carry a personal ICUHUB identity")
        owner_user_id = None
        execution_user_id = None
    elif (
        parent_user_id is not None
        and user_id == parent_user_id
        and owner_user_id is None
        and execution_user_id is None
    ):
        owner_user_id = parent_owner_id
        execution_user_id = parent_execution_id
        if icuhub_grant_id is None:
            icuhub_grant_id = parent_grant_id

    if (owner_user_id is None) != (execution_user_id is None):
        raise ValueError("owner_user_id and execution_user_id must be supplied together")

    if (
        user_id != "system"
        and owner_user_id is None
        and execution_user_id is None
        and await _is_human_user(user_id)
    ):
        owner_user_id = user_id
        execution_user_id = user_id

    if execution_user_id is None:
        if icuhub_grant_id is not None:
            raise ValueError("API-key and system work cannot carry a personal ICUHUB grant")
        return user_id, None, None, None

    if icuhub_grant_id is None:
        # A request or an enclosing execution may explicitly bind a principal.
        # Never resolve the user's "current" grant implicitly: re-linking must
        # not substitute a new grant for the one persisted on a continuation.
        from aila.platform.services.icuhub import ICUHUB_EXECUTION_PRINCIPAL

        principal = ICUHUB_EXECUTION_PRINCIPAL.get()
        if (
            principal is not None
            and principal.user_id == execution_user_id
            and principal.team_id == team_id
        ):
            icuhub_grant_id = principal.grant_id

    if icuhub_grant_id is not None:
        from aila.platform.services.icuhub import resolve_icuhub_principal

        principal = await resolve_icuhub_principal(
            execution_user_id,
            team_id=team_id,
            grant_id=icuhub_grant_id,
        )
        icuhub_grant_id = principal.grant_id

    return execution_user_id, owner_user_id, execution_user_id, icuhub_grant_id


class TaskQueue:
    """Platform-owned task submission API. Modules call submit() to enqueue async work.

    Modules never reference ARQ, Redis, or TaskRecord directly. The platform
    creates one TaskQueue per module context, binding it to the calling module's
    module_id for boundary enforcement.

    Per D-27/HANG-03: submit() is async. Await it from any async context
    (FastAPI routes, @platform_task handlers).
    """

    def __init__(
        self,
        config_registry: object,  # ConfigRegistry -- avoid circular import at module level
        module_id: str,
    ) -> None:
        """Bind TaskQueue to a module_id for module boundary enforcement.

        Args:
            config_registry: ConfigRegistry instance for Redis URL lookup (INFRA-02 / D-23).
            module_id: The ID of the owning module (e.g., "vulnerability").
                       submit() rejects functions from any other module (D-04 / MOD-10).
        """
        self._config_registry = config_registry
        self._module_id = module_id

    async def submit(
        self,
        track: str,
        fn: Callable[..., object],
        kwargs: dict[str, object],
        depends_on: list[str] | None = None,
        user_id: str | None = None,
        group_id: str = "system",
        team_id: str | None = None,
        owner_user_id: str | None = None,
        execution_user_id: str | None = None,
        icuhub_grant_id: str | None = None,
        recover_identity: bool = False,
        bypass_dedup: bool = False,
        defer_seconds: float = 0.0,
        task_id: str | None = None,
        preserve_on_ambiguous: bool = False,
    ) -> TaskHandle:
        """Submit a background task. Returns a TaskHandle for status polling.

        Validates module boundary (MOD-10 / D-04), persists a TaskRecord
        (MOD-06), checks dependency DAG for cycles (MOD-11 / D-14), and
        enqueues to ARQ. Redis is REQUIRED -- if the broker cannot be
        reached, ``WorkerUnreachableError`` is raised BEFORE any DB record
        is persisted so the caller sees a clean 503 and no orphan task
        records accumulate.

        Args:
            track: Task track name -- maps 1:1 to ARQ queue key (D-02 / MOD-07).
            fn: Callable belonging to THIS module. Cross-module callables are
                rejected at submit time (D-04 / MOD-10).
            kwargs: Keyword arguments passed to fn. Must be JSON-serializable.
            depends_on: Optional list of task_ids that must reach DONE before
                this task transitions from WAITING to QUEUED (D-13 / MOD-11).
            user_id: Caller id. Omitted inside a worker inherits the complete
                parent execution identity; omitted at a root is system work.
            group_id: Caller group_id (role) for scoped queries. Defaults to "system".
            team_id: Team isolation ID (TEAM-01). Stamped on TaskRecord so
                background workers can reconstruct TeamContext for query
                scoping. None for admin/system tasks (TEAM-06).
            owner_user_id: Immutable human owner. Internal resume paths retain
                this while changing execution_user_id to the resumer.
            execution_user_id: Human principal executing this attempt. Human
                root submissions default both owner and execution to user_id.
            icuhub_grant_id: Optional opaque grant owned by execution_user_id.
                Explicit grants are validated; continuations never substitute
                the user's newer current grant.
            recover_identity: Explicit fresh-recovery mode. Loads the latest
                personal owner/execution/grant for the same function and
                investigation/target (and branch when supplied). Without a
                historical personal row the submission remains system work.
            task_id: Optional deterministic TaskRecord/ARQ job identity. An
                existing identical submission returns its handle regardless of
                terminal state; a conflicting reuse is rejected.
            preserve_on_ambiguous: Preserve the committed QUEUED row and raise
                AmbiguousTaskSubmissionError when Redis acceptance is unknown.

        Returns:
            TaskHandle with task_id for polling GET /tasks/{task_id}.

        Raises:
            ValueError: On module boundary violation (MOD-10) or circular
                dependency (MOD-11).
            WorkerUnreachableError: When Redis/ARQ broker is unreachable.
                The envelope pipeline (176a) returns HTTP 503 with a hint.
        """
        if task_id is not None and (not task_id.strip() or len(task_id) > 200):
            raise ValueError("task_id must be a non-empty bounded string")
        if preserve_on_ambiguous and task_id is None:
            raise ValueError("preserve_on_ambiguous requires a deterministic task_id")
        if bypass_dedup and task_id is not None:
            raise ValueError("bypass_dedup cannot be combined with deterministic task_id")

        # #434: the drain flag lives in Redis, so a drain issued through any
        # TaskQueue instance or process stops every caller's submissions.
        redis_url = self._get_redis_url()
        if redis_url and await self._drain_requested(redis_url):
            raise RuntimeError("Queue is draining; new submissions rejected")

        # #53: inherit the running task's team_id for a follow-up that does not
        # pass one explicitly. Root submits (request handlers) pass
        # team_id=auth.team_id; system/cron submits run outside any task, so
        # the ContextVar default (None) leaves them unscoped.
        if team_id is None:
            team_id = _current_task_team_id.get()

        fn_path = self._get_fn_path(fn)
        fn_module = self._extract_module_id(fn_path)
        self._enforce_module_boundary(fn_path, fn_module)

        if recover_identity:
            if any(
                value is not None
                for value in (
                    user_id,
                    owner_user_id,
                    execution_user_id,
                    icuhub_grant_id,
                )
            ):
                raise ValueError(
                    "recover_identity cannot be combined with explicit identity"
                )
            (
                owner_user_id,
                execution_user_id,
                icuhub_grant_id,
                recovered_team_id,
            ) = await _load_recovery_identity(fn_path, kwargs)
            if team_id is None:
                team_id = recovered_team_id
            if execution_user_id is not None:
                user_id = execution_user_id

        user_id, owner_user_id, execution_user_id, icuhub_grant_id = (
            await _resolve_submission_identity(
                user_id=user_id,
                team_id=team_id,
                owner_user_id=owner_user_id,
                execution_user_id=execution_user_id,
                icuhub_grant_id=icuhub_grant_id,
            )
        )
        identity = _identity_payload(
            user_id=user_id,
            owner_user_id=owner_user_id,
            execution_user_id=execution_user_id,
            team_id=team_id,
            icuhub_grant_id=icuhub_grant_id,
        )

        # SEC-07: SHA-256 task dedup. fix §73 -- drop ``default=str`` so two
        # semantically different kwarg sets (Decimal("1.0") vs "1.0", UUID
        # vs UUID-string, datetime vs ISO string) no longer stringify-collide
        # into the same dedup hash. Callers must pass JSON-clean kwargs.
        #
        # bypass_dedup = True path (2026-06-12, maddie stall fix): when the
        # caller is mid-task and wants to enqueue a continuation, the dedup
        # query would match the caller's own still-running TaskRecord and
        # hand back its id WITHOUT enqueueing a new task. The caller thinks
        # success; the worker exits; nothing's in the queue. The branch
        # idles forever.
        # Diagnosed on inv <inv-uuid-a> maddie branch <inv-uuid-b>: AUTO_CONTINUE
        # from investigation_emit hit dedup against its own running task.
        # Mix a UUID into the hash input when bypass_dedup is set so the
        # dedup query never matches the caller (different hash) AND the
        # §72 partial UNIQUE index on input_hash WHERE status IN
        # (queued, running, waiting) doesn't reject the insert.
        # The persisted kwargs_json stays clean (no UUID leakage into
        # worker's view of arguments).
        try:
            input_hash = _compute_task_input_hash(
                fn_path,
                kwargs,
                identity,
                continue_seq=uuid.uuid4().hex if bypass_dedup else None,
            )
        except (TypeError, ValueError) as exc:
            raise ValueError(
                "TaskQueue.submit kwargs must be JSON-serializable "
                f"(strict mode -- §73): {exc}",
            ) from exc

        if task_id is not None:
            async with async_session_scope() as identity_session:
                existing_by_id = (
                    await identity_session.exec(
                        select(TaskRecord).where(TaskRecord.id == task_id)
                    )
                ).first()
            if existing_by_id is not None:
                if (
                    existing_by_id.fn_path == fn_path
                    and existing_by_id.input_hash == input_hash
                    and existing_by_id.track == track
                    and _record_matches_identity(existing_by_id, identity)
                ):
                    return TaskHandle(task_id=task_id)
                raise ValueError(f"Deterministic task id {task_id!r} is already in use")

        if not bypass_dedup:
            async with async_session_scope() as dedup_session:
                existing = (await dedup_session.exec(
                    select(TaskRecord)
                    .where(TaskRecord.input_hash == input_hash)
                    .where(TaskRecord.status.in_(["queued", "running", "waiting"]))  # type: ignore[union-attr]
                )).first()
                if existing is not None and _record_matches_identity(existing, identity):
                    _log.info(
                        "Task dedup: returning existing task %s for hash %s",
                        existing.id, input_hash[:12],
                    )
                    return TaskHandle(task_id=str(existing.id))

        # RFC-13 DEDUP MISMATCH FIX (2026-07-26): branch-scoped soft dedup.
        # The hash-based dedup above cannot see an in-flight auto_continue
        # because that same branch's auto_continue mixes a UUID into the
        # hash (``bypass_dedup=True`` in emit_base) so the caller does not
        # match its own running TaskRecord. Consequence: when spawn_fn
        # (normal dedup) races an already-in-flight auto_continue, both
        # succeed and two tasks land on the same branch. Duplicate turns
        # bill twice, race the case_state cursor, and produce the
        # per-branch duplication reported on RFC-13.
        #
        # This branch-scoped check runs for every submit that carries both
        # ``investigation_id`` and ``branch_id`` (regardless of
        # ``bypass_dedup``) and searches ONLY ``queued`` / ``waiting``
        # tasks -- never ``running`` -- so it can never match the caller's
        # own record on the auto_continue path. It narrows by fn_path and
        # by a LIKE match on branch_id in kwargs_json before parsing the
        # candidate rows, so the Python-side filter stays bounded even on
        # a busy queue. Documented choice: extend spawn_fn's dedup surface
        # to SEE auto_continue tasks (rather than stripping bypass_dedup
        # out of auto_continue, which would re-open the caller-matches-self
        # bug diagnosed 2026-06-12 on maddie branch).
        inv_id_val = kwargs.get("investigation_id") if isinstance(kwargs, dict) else None
        branch_id_val = kwargs.get("branch_id") if isinstance(kwargs, dict) else None
        if (
            isinstance(inv_id_val, str) and inv_id_val
            and isinstance(branch_id_val, str) and branch_id_val
        ):
            async with async_session_scope() as branch_dedup_session:
                candidates = (await branch_dedup_session.exec(
                    select(TaskRecord)
                    .where(TaskRecord.fn_path == fn_path)
                    .where(TaskRecord.status.in_(["queued", "waiting"]))  # type: ignore[union-attr]
                    .where(TaskRecord.kwargs_json.like(f'%"{branch_id_val}"%'))
                )).all()
            for c in candidates:
                if not _record_matches_identity(c, identity):
                    continue
                try:
                    c_kwargs = json.loads(c.kwargs_json or "{}")
                except (ValueError, TypeError):
                    continue
                if (
                    str(c_kwargs.get("investigation_id") or "") == inv_id_val
                    and str(c_kwargs.get("branch_id") or "") == branch_id_val
                ):
                    _log.info(
                        "Task branch-dedup: returning existing %s for "
                        "inv=%s branch=%s fn=%s (avoids duplicate "
                        "spawn/auto_continue for the same branch)",
                        c.id, inv_id_val, branch_id_val, fn_path,
                    )
                    return TaskHandle(task_id=str(c.id))


        # Fail-fast Redis reachability check (no DB record written yet). This
        # is the single source of truth for "broker is usable" -- if the check
        # passes but the actual enqueue later fails, that exception is also
        # surfaced as WorkerUnreachableError so no orphan DB record remains.
        defer_seconds = 0.0
        if not depends_on:
            if not redis_url:
                raise WorkerUnreachableError(
                    "Task queue Redis URL is not configured -- submission rejected."
                )
            # Whole Window pre-computation (RFC-07 reconcile wave, L2.3):
            # resolve the per-investigation backpressure defer BEFORE the
            # TaskRecord commits so the commit->enqueue window holds no DB
            # round-trip. A crash in that window used to leave a QUEUED row
            # with no ARQ job (the defer SELECT ran after the commit and a
            # process death between them orphaned the row).
            computed_defer = await self._compute_investigation_defer(kwargs)
            defer_seconds = max(defer_seconds, computed_defer)

        initial_status = TaskStatus.WAITING if depends_on else TaskStatus.QUEUED

        record = TaskRecord(
            id=task_id or str(uuid.uuid4()),
            track=track,
            fn_path=fn_path,
            fn_module=fn_module,
            status=initial_status,
            user_id=user_id,
            owner_user_id=owner_user_id,
            execution_user_id=execution_user_id,
            icuhub_grant_id=icuhub_grant_id,
            group_id=group_id,
            team_id=team_id,
            kwargs_json=json.dumps(kwargs),
            depends_on_json=json.dumps(depends_on) if depends_on else None,
            input_hash=input_hash,
        )

        async with async_session_scope() as session:
            await set_transaction_local_identity(
                session,
                user_id=execution_user_id,
                team_id=team_id,
            )
            session.add(record)
            try:
                await session.commit()
            except IntegrityError:
                # fix §72 -- the partial UNIQUE index on input_hash WHERE
                # status IN (queued, running, waiting) caught the race
                # between two concurrent submit() calls with identical
                # fn+kwargs. The loser falls back to a dedup return of
                # the winner's task_id, so the operator never sees two
                # ARQ jobs for the same hash.
                await session.rollback()
                if task_id is not None:
                    async with async_session_scope() as id_session:
                        same_id = (
                            await id_session.exec(
                                select(TaskRecord).where(TaskRecord.id == task_id)
                            )
                        ).first()
                    if same_id is not None:
                        if (
                            same_id.fn_path == fn_path
                            and same_id.input_hash == input_hash
                            and same_id.track == track
                            and _record_matches_identity(same_id, identity)
                        ):
                            return TaskHandle(task_id=task_id)
                        raise ValueError(
                            f"Deterministic task id {task_id!r} is already in use"
                        )
                async with async_session_scope() as dedup_session:
                    winner = (await dedup_session.exec(
                        select(TaskRecord)
                        .where(TaskRecord.input_hash == input_hash)
                        .where(
                            TaskRecord.status.in_(  # type: ignore[union-attr]
                                ["queued", "running", "waiting"],
                            ),
                        )
                    )).first()
                if winner is not None and _record_matches_identity(winner, identity):
                    _log.info(
                        "Task dedup via §72 unique index: hash=%s winner=%s",
                        input_hash[:12], winner.id,
                    )
                    return TaskHandle(task_id=str(winner.id))
                # No active winner row -- the race resolved to a terminal
                # state between the integrity error and our re-read. Bail.
                raise
            await session.refresh(record)
            task_id = record.id

        if depends_on:
            try:
                await self._validate_dag(task_id, depends_on)
            except ValueError:
                # fix §74 -- rollback path now also deletes the workflow_state_cursor
                # row keyed by run_id == task_id so a parallel worker that loaded
                # the cursor between INSERT and rollback can't leave it orphaned.
                async with async_session_scope() as session:
                    orphan = (await session.exec(
                        select(TaskRecord).where(TaskRecord.id == task_id)
                    )).first()
                    if orphan is not None:
                        await session.delete(orphan)
                        await session.commit()
                await self._delete_orphan_cursor(task_id)
                raise

        if not depends_on:
            if redis_url is None:
                raise ValueError("Redis URL is not configured -- check AILA_PLATFORM_REDIS_URL")
            # Per-investigation backpressure was resolved BEFORE the record
            # commit (L2.3); ``defer_seconds`` is already computed above.
            try:
                if preserve_on_ambiguous:
                    enqueue_outcome = await self._arq_enqueue_async_detailed(
                        track=track,
                        task_id=task_id,
                        fn_path=fn_path,
                        fn_module=fn_module,
                        kwargs=kwargs,
                        user_id=user_id,
                        redis_url=redis_url,
                        defer_seconds=defer_seconds,
                    )
                    enqueued = enqueue_outcome == "enqueued"
                else:
                    enqueued = await self._arq_enqueue_async(
                        track=track,
                        task_id=task_id,
                        fn_path=fn_path,
                        fn_module=fn_module,
                        kwargs=kwargs,
                        user_id=user_id,
                        redis_url=redis_url,
                        defer_seconds=defer_seconds,
                    )
            except (OSError, TimeoutError, RuntimeError, RedisError) as exc:
                if preserve_on_ambiguous:
                    raise AmbiguousTaskSubmissionError(task_id) from exc
                # L2.3 exception arm: the enqueue path normally swallows
                # broker errors into a False return, but a transport
                # exception that escapes it (a close() failure on the
                # pool, task teardown) must NOT leave the just-committed
                # QUEUED row alive without a job. Mirror the enqueue==False
                # cleanup below so every failure mode converges on the
                # same rollback.
                async with async_session_scope() as session:
                    ghost = (await session.exec(
                        select(TaskRecord).where(TaskRecord.id == task_id)
                    )).first()
                    if ghost is not None:
                        await session.delete(ghost)
                        await session.commit()
                await self._delete_orphan_cursor(task_id)
                raise WorkerUnreachableError(
                    f"Task queue Redis is unreachable (endpoint={_redis_endpoint(redis_url)}) -- submission rejected."
                ) from exc
            if not enqueued:
                if preserve_on_ambiguous:
                    raise AmbiguousTaskSubmissionError(task_id)
                # Roll back the DB record so a failed enqueue does not leave
                # a ghost "queued" task sitting in the DB forever. fix §74 --
                # also clean up any workflow_state_cursor that was created
                # by a parallel worker between the INSERT commit and this
                # rollback.
                async with async_session_scope() as session:
                    ghost = (await session.exec(
                        select(TaskRecord).where(TaskRecord.id == task_id)
                    )).first()
                    if ghost is not None:
                        await session.delete(ghost)
                        await session.commit()
                await self._delete_orphan_cursor(task_id)
                raise WorkerUnreachableError(
                    f"Task queue Redis is unreachable (endpoint={_redis_endpoint(redis_url)}) -- submission rejected."
                )

        return TaskHandle(task_id=task_id)

    # Per-investigation in-flight cap. Tasks beyond this count for the
    # same investigation_id get deferred so other investigations don't
    # starve. Value is intentionally small: each branch turn is a
    # separate task and a 3-branch investigation routinely has 3 in
    # flight; allowing 6 covers normal fan-out without monopolising.
    INVESTIGATION_INFLIGHT_CAP: int = 6
    INVESTIGATION_DEFER_STEP_S: float = 30.0
    # RFC-07 reconcile wave (L2.3 / Finding 5): upper bound on the
    # per-investigation defer. Schema field
    # ``platform.investigation_defer_ceiling_s`` carries the operator
    # override; this constant is the code fallback for a TaskQueue built
    # without a ConfigRegistry (tests) and must match the schema default.
    INVESTIGATION_DEFER_CEILING_DEFAULT_S: float = 180.0

    def _resolve_defer_ceiling_s(self) -> float:
        """Return the bounded defer ceiling for one investigation submit.

        Reads ``platform.investigation_defer_ceiling_s`` (schema default
        ``180``) via ``ConfigRegistry.get_sync`` -- the same sync read
        :meth:`_get_redis_url` uses -- so an operator can widen or narrow
        the ceiling with ``PUT /config/platform`` / the
        ``AILA_PLATFORM_INVESTIGATION_DEFER_CEILING_S`` env var without a
        restart. A registry-less TaskQueue (test construction) or a
        failed lookup falls back to the class constant, which matches the
        schema default.
        """
        try:
            if self._config_registry is not None:
                value = self._config_registry.get_sync(
                    CONFIG_NS_PLATFORM, "investigation_defer_ceiling_s",
                )
                if value is not None:
                    return float(value)
        except (OSError, RuntimeError, ValueError, TypeError):
            _log.debug(
                "queue._resolve_defer_ceiling_s: lookup failed; using "
                "default", exc_info=True,
            )
        return self.INVESTIGATION_DEFER_CEILING_DEFAULT_S

    async def _compute_investigation_defer(
        self, kwargs: dict[str, object],
    ) -> float:
        """Return seconds to defer this submission based on in-flight
        task count for the same investigation. Returns 0 when the
        submission is not investigation-scoped or under the cap. The
        computed excess is capped at the operator ceiling
        (``platform.investigation_defer_ceiling_s``, default 180s) so a
        wide / repeatedly-resumed investigation can never be deferred
        without bound (RFC-07 reconcile wave, L2.3 / Finding 5).
        """
        inv_id = kwargs.get("investigation_id") if isinstance(kwargs, dict) else None
        if not isinstance(inv_id, str) or not inv_id:
            return 0.0
        try:
            async with async_session_scope() as session:
                count = (await session.exec(
                    select(func.count(TaskRecord.id)).where(
                        TaskRecord.status.in_(["queued", "running", "waiting"]),  # type: ignore[union-attr]
                        TaskRecord.kwargs_json.like(f'%"{inv_id}"%'),
                    )
                )).one()
        except (SQLAlchemyError, OSError, TimeoutError, RuntimeError) as exc:
            # Fail closed (#31, RFC-07 acceptance bullet 2): a DB error makes
            # in-flight load unmeasurable, so assume the queue is under
            # pressure and back off by one bounded step rather than returning
            # 0.0 -- returning 0.0 floods the queue under DB pressure and
            # deepens the spiral. The defer is bounded and clears on the next
            # healthy read. Routing through ResilienceLayer.conservative_default
            # centralises the fail-signal bump so this site stops carrying its
            # own metric-and-log pattern. The resilience module is imported
            # inside this handler (not at file scope) because services/__init__
            # re-exports audit which back-imports this module, so a top-level
            # binding here breaks module load.
            from aila.platform.services.resilience import (
                get_default_resilience_layer,
            )

            return get_default_resilience_layer().conservative_default(
                self.INVESTIGATION_DEFER_STEP_S,
                op="queue_investigation_defer",
                source="db_error",
                exc=exc,
            )
        excess = max(0, int(count) - self.INVESTIGATION_INFLIGHT_CAP)
        computed = excess * self.INVESTIGATION_DEFER_STEP_S
        return min(computed, self._resolve_defer_ceiling_s())

    # ---- admin management methods ----------------------------------------

    async def depth(self) -> dict[str, int]:
        """Return task counts grouped by status."""
        async with async_session_scope() as session:
            rows = (await session.exec(
                select(TaskRecord.status, func.count(TaskRecord.id))
                .group_by(TaskRecord.status)
            )).all()
            return {status: count for status, count in rows}

    async def drain(self) -> int:
        """Reject new submissions from every caller until :meth:`undrain`, and
        return the queued task count. Queued and running tasks are untouched."""
        await self._write_drain_flag(draining=True)
        return await self._queued_count()

    async def undrain(self) -> int:
        """Lift a drain so submissions are accepted again; return the queued task count."""
        await self._write_drain_flag(draining=False)
        return await self._queued_count()

    async def _queued_count(self) -> int:
        async with async_session_scope() as session:
            count = (await session.exec(
                select(func.count(TaskRecord.id))
                .where(TaskRecord.status == "queued")
            )).one()
            return count

    async def _drain_requested(self, redis_url: str) -> bool:
        """Read the deployment-wide drain flag. Fails closed: an unreachable
        broker raises ``WorkerUnreachableError`` like the enqueue would."""
        client = aioredis.Redis.from_url(redis_url, socket_connect_timeout=2.0)
        try:
            return bool(await client.exists(QUEUE_DRAINING_KEY))
        except (OSError, TimeoutError, RedisError) as exc:
            raise WorkerUnreachableError(
                f"Task queue Redis is unreachable (endpoint={_redis_endpoint(redis_url)}) -- submission rejected."
            ) from exc
        finally:
            await client.aclose()

    async def _write_drain_flag(self, *, draining: bool) -> None:
        redis_url = self._get_redis_url()
        if not redis_url:
            raise WorkerUnreachableError(
                "Task queue Redis URL is not configured -- drain state not changed."
            )
        client = aioredis.Redis.from_url(redis_url, socket_connect_timeout=2.0)
        try:
            if draining:
                await client.set(QUEUE_DRAINING_KEY, "1")
            else:
                await client.delete(QUEUE_DRAINING_KEY)
        except (OSError, TimeoutError, RedisError) as exc:
            raise WorkerUnreachableError(
                f"Task queue Redis is unreachable (endpoint={_redis_endpoint(redis_url)}) -- drain state not changed."
            ) from exc
        finally:
            await client.aclose()

    async def enqueued_investigation_ids(
        self, investigation_ids: Sequence[str],
    ) -> set[str]:
        """Return the subset of ``investigation_ids`` that already have
        at least one ``TaskRecord`` row on file.

        Read-only. Matches on the typed JSONB extract
        ``(kwargs_json::jsonb)->>'investigation_id'`` so the check is on
        a JSON path, not a substring, and cannot false-positive on
        tasks that embed the same UUID in a different kwarg
        (``parent_investigation_id`` etc.). Returned set is a subset of
        the input; ids with no matching row are simply absent. Empty
        input returns an empty set without touching the database.

        RFC-05 crit 10: modules never query the platform-owned
        ``taskrecord`` table directly. Cross-module reconcilers that
        need to distinguish "child investigation already handed off to
        the queue" from "child investigation still virgin" call this
        method instead of importing :class:`TaskRecord` and running a
        local JSONB-extract subquery. The platform owns the task
        table; this is the public read side of that boundary.
        """
        if not investigation_ids:
            return set()
        # Preserve caller's ordering, drop duplicates -- IN (...) is
        # unordered anyway and we return a set, so dedup keeps the
        # bound-parameter list minimal without changing semantics.
        ids = list(dict.fromkeys(investigation_ids))
        extracted = cast(TaskRecord.kwargs_json, JSONB)[
            "investigation_id"
        ].astext
        async with async_session_scope() as session:
            rows = (await session.exec(
                select(extracted)
                .where(extracted.in_(ids))
                .distinct()
            )).all()
        found: set[str] = set()
        for row in rows:
            # SQLModel session.exec returns Row tuples for a
            # single-column select; unwrap to the plain string.
            if hasattr(row, "__getitem__") and not isinstance(row, str):
                value = row[0]
            else:
                value = row
            if value is not None:
                found.add(str(value))
        return found

    async def requeue_failed(self, max_age_hours: int = 24) -> int:
        """Requeue recently failed tasks.

        For each row whose ``status='failed'`` and ``updated_at >= cutoff``,
        claim its partial-unique input hash by transitioning the row to
        'queued', then enqueue a fresh ARQ job with the row's ``fn_path`` /
        ``kwargs_json`` / ``track``. A conflicting claim is rejected before
        any ARQ job exists. Commit failures compensate the specific enqueue;
        enqueue failures roll the row back to 'failed'.

        Each row uses its own transaction so one conflicting or malformed row
        cannot roll back other successful requeues.

        Args:
            max_age_hours: Only requeue tasks that failed within this many hours.

        Returns:
            Number of tasks that were successfully re-enqueued AND flipped to 'queued'.

        Raises:
            WorkerUnreachableError: When the Redis URL is not configured -- no
                DB flips are performed, matching :meth:`submit`'s fail-fast policy.
        """
        redis_url = self._get_redis_url()
        if not redis_url:
            raise WorkerUnreachableError(
                "Task queue Redis URL is not configured -- requeue rejected."
            )
        cutoff = datetime.now(UTC) - timedelta(hours=max_age_hours)
        async with async_session_scope() as session:
            failed_ids = list((await session.exec(
                select(TaskRecord.id)
                .where(TaskRecord.status == "failed")
                .where(TaskRecord.updated_at >= cutoff)
            )).all())

        count = 0
        for task_id in failed_ids:
            async with async_session_scope() as session:
                task = (await session.exec(
                    select(TaskRecord)
                    .where(TaskRecord.id == task_id)
                    .where(TaskRecord.status == "failed")
                    .with_for_update()
                )).first()
                if task is None:
                    continue
                try:
                    task_kwargs = json.loads(task.kwargs_json) if task.kwargs_json else {}
                except (TypeError, ValueError) as exc:
                    _log.warning(
                        "requeue_failed: task %s kwargs_json malformed (%s) -- "
                        "leaving status=failed", task.id, exc,
                    )
                    continue
                if not task.fn_path or not task.track:
                    _log.warning(
                        "requeue_failed: task %s missing fn_path / track -- "
                        "leaving status=failed", task.id,
                    )
                    continue

                # Claim the partial-unique input hash before enqueueing. A
                # concurrent active winner now fails this flush, so no ARQ job
                # can be created for a row whose DB transition is rejected.
                task.status = TaskStatus.QUEUED.value
                task.error = None
                session.add(task)
                try:
                    await session.flush()
                except IntegrityError:
                    await session.rollback()
                    _log.info(
                        "requeue_failed: task %s dedup claim lost; leaving failed",
                        task.id,
                    )
                    continue

                enqueued = await _enqueue_arq_job(
                    track=task.track,
                    task_id=task.id,
                    fn_name=task.fn_path,
                    kwargs=task_kwargs,
                    redis_url=redis_url,
                )
                if not enqueued:
                    await session.rollback()
                    _log.warning(
                        "requeue_failed: enqueue failed for %s -- leaving status=failed",
                        task.id,
                    )
                    continue
                try:
                    await session.commit()
                except SQLAlchemyError as exc:
                    await session.rollback()
                    compensated = await _compensate_arq_enqueue(
                        track=task.track,
                        task_id=task.id,
                        redis_url=redis_url,
                    )
                    _log.warning(
                        "requeue_failed: DB commit failed for %s (%s); "
                        "ARQ compensation=%s",
                        task.id, type(exc).__name__, compensated,
                    )
                    continue
                count += 1
        return count

    # ---- private helpers ------------------------------------------------

    def _get_fn_path(self, fn: Callable[..., object]) -> str:
        """Return the fully-qualified dotted path of fn.

        Delegates to :func:`qualified_task_name`, which guards against
        double-qualifying ``@platform_task`` wrappers (they already carry
        the full dotted ``registry_name`` in ``__qualname__`` -- joining
        ``module.__name__`` again doubles the path and ARQ fails the job
        with ``function ... not found``).

        Example: "aila.modules.vulnerability.tasks.scan"
        """
        return qualified_task_name(fn)

    def _extract_module_id(self, fn_path: str) -> str:
        """Extract module_id: 'aila.modules.X.*' -> 'X', 'aila.*' -> '__platform__'."""
        parts = fn_path.split(".")
        if len(parts) >= 3 and parts[0] == "aila" and parts[1] == "modules":
            return parts[2]
        if len(parts) >= 2 and parts[0] == "aila":
            return MODULE_ID_PLATFORM
        return parts[0]

    def _enforce_module_boundary(self, fn_path: str, fn_module: str) -> None:
        """Raise ValueError if fn belongs to a different module. '__platform__' always passes."""
        if self._module_id == MODULE_ID_PLATFORM:
            return  # Platform-level submissions bypass boundary check
        if fn_module != self._module_id and fn_module != MODULE_ID_PLATFORM:
            raise ValueError(
                f"Module boundary violation: fn_path '{fn_path}' belongs to module "
                f"'{fn_module}' but submit() was called from module '{self._module_id}'. "
                "Modules may only submit their own functions."
            )

    # #40-6: hard ceiling on the DAG-cycle scan. A cycle would have to lie
    # inside the live task graph, so scoping to non-terminal statuses
    # (WAITING/QUEUED/RUNNING/PAUSED) is both correct and small enough to
    # keep the scan bounded. The extra LIMIT is defence-in-depth against a
    # pathological blast radius (e.g. thousands of paused rows waiting on
    # operator resume). If the incoming edge or one of its deps is not in
    # the loaded slice, the topological sort still catches any cycle that
    # touches ``new_task_id``'s reachable set from the loaded rows; a
    # cycle wholly outside that set cannot include the new edge.
    _VALIDATE_DAG_SCAN_LIMIT: int = 10_000

    async def _validate_dag(self, new_task_id: str, depends_on: list[str]) -> None:
        """Raise ValueError if adding this dependency edge creates a cycle in the task DAG.

        The historical implementation loaded EVERY ``TaskRecord`` in the
        database (#40-6); on a long-lived deployment with hundreds of
        thousands of terminal rows that was an O(N) scan per new task with
        deps. The scan is now scoped to non-terminal statuses (the only
        rows that can participate in a live dependency cycle) and capped
        by ``_VALIDATE_DAG_SCAN_LIMIT``.
        """
        graph: dict[str, set[str]] = {}
        async with async_session_scope() as session:
            records = (await session.exec(
                select(TaskRecord)
                .where(
                    TaskRecord.status.in_(  # type: ignore[union-attr]
                        [
                            TaskStatus.WAITING,
                            TaskStatus.QUEUED,
                            TaskStatus.RUNNING,
                            TaskStatus.PAUSED,
                        ],
                    ),
                )
                .limit(self._VALIDATE_DAG_SCAN_LIMIT)
            )).all()
            for r in records:
                deps: list[str] = json.loads(r.depends_on_json) if r.depends_on_json else []
                graph[r.id] = set(deps)
        graph[new_task_id] = set(depends_on)
        try:
            sorter = TopologicalSorter(graph)
            sorter.prepare()
        except CycleError as exc:
            raise ValueError(f"Circular dependency detected: {exc}") from exc

    async def _delete_orphan_cursor(self, task_id: str) -> None:
        """Drop ``workflow_state_cursor`` rows keyed by ``task_id`` on the
        rollback paths in :meth:`submit` (fix §74).

        A parallel worker that loaded ``_load_or_init_cursor`` between
        the INSERT commit and the rollback could leave a cursor without
        a TaskRecord backing it. ``cursor_reaper`` only sweeps
        ``__crashed__`` cursors; this one would be at ``start_state``
        and linger forever, blocking re-submission per the
        stale-cursor-blocks-resubmission rule in
        ``docs/DURABLE_STATEMACHINE_DESIGN.md``.

        Best-effort: never raises. A failed cleanup just leaves the
        cursor for the cursor reaper to pick up on a later sweep.
        """
        from aila.storage.db_models import WorkflowStateCursor

        try:
            async with async_session_scope() as session:
                await session.execute(
                    _delete(WorkflowStateCursor).where(
                        WorkflowStateCursor.run_id == task_id,
                    )
                )
                await session.commit()
        except Exception as exc:
            _log.warning(
                "queue._delete_orphan_cursor(%s) failed: %s; cursor reaper "
                "will retry on the next tick", task_id, exc,
            )

    def _get_redis_url(self) -> str | None:
        import os
        # Check env var first (sync-safe, no async registry call needed)
        env_url = os.environ.get("AILA_PLATFORM_REDIS_URL", "").strip()
        if env_url:
            return env_url
        if self._config_registry is None:
            return None
        try:
            # get_sync is the sync read path (C3); the async .get() returned a
            # coroutine that this sync method could never await, so the URL was
            # always dropped and enqueue silently fell back to env-only.
            url = self._config_registry.get_sync(CONFIG_NS_PLATFORM, CONFIG_KEY_REDIS_URL)
            return str(url) if url else None
        except (OSError, RuntimeError, ValueError):
            _log.debug("ConfigRegistry redis_url lookup failed, treating as unconfigured", exc_info=True)
            return None

    def _arq_enqueue(
        self,
        track: str,
        task_id: str,
        fn_path: str,
        fn_module: str,
        kwargs: dict[str, object],
        user_id: str,
        redis_url: str,
    ) -> bool:
        """Enqueue to ARQ from a sync (threadpool) context. Returns True on success, False if unreachable.

        INVARIANT: This method is intended for sync callers running inside a thread
        that has no active asyncio event loop (e.g. code dispatched via
        ``asyncio.to_thread``). In that case ``asyncio.run()`` is safe because no
        loop is present in the current thread.

        ``submit()`` (``async def``) uses ``_arq_enqueue_async`` instead -- the async
        variant avoids spawning a thread pool and awaits ARQ directly.

        DO NOT call ``_arq_enqueue`` from ``async def`` code -- use ``_arq_enqueue_async``.
        If this method is called from an async context (running loop detected), it logs
        a warning and raises ``RuntimeError`` so the violation is surfaced immediately
        rather than silently deadlocking.
        """
        import asyncio as _asyncio

        # Guard: detect accidental call from an async context.
        # asyncio.get_running_loop() raises RuntimeError when no loop is running
        # (the safe/expected case). If it succeeds, a loop IS running in this thread
        # and the caller violated the invariant.
        try:
            _asyncio.get_running_loop()
            # A running loop was found -- this is the violation case.
            _log.error(
                "task_queue._arq_enqueue called from async context -- use _arq_enqueue_async instead"
            )
            raise RuntimeError(
                "_arq_enqueue called from an async context; use _arq_enqueue_async instead"
            )
        except RuntimeError as _loop_err:
            if "_arq_enqueue called from an async context" in str(_loop_err):
                raise
            # RuntimeError from get_running_loop() means no loop present -- safe to proceed.

        async def _enqueue() -> bool:
            settings = RedisSettings.from_dsn(redis_url)
            pool = await create_pool(settings)
            try:
                queue_key = ARQ_QUEUE_KEY_TEMPLATE.format(track=track)
                # #40-5: ARQ registers each ``@platform_task`` under its
                # fully-qualified ``{fn.__module__}.{fn.__qualname__}``
                # registry name (see ``_Registry.all_functions``). Enqueue
                # under that same key so two modules that share a bare
                # callable name (see ``docs/TASK_QUEUE_OPS.md``) cannot
                # cross-dispatch --
                # the right task id would otherwise resolve to whichever
                # module was imported last.
                job = await pool.enqueue_job(
                    fn_path,
                    _queue_name=queue_key,
                    _job_id=task_id,
                    **kwargs,
                )
                # fn_module and user_id are captured on the TaskRecord and
                # looked up by the hooks; they are no longer passed as ARQ
                # job args because the @platform_task wrapper owns the
                # signature shape (ctx: TaskContext, **kwargs).
                _ = fn_module, user_id  # retained in signature for callers
                # RFC-07 reconcile wave: mirror ``_enqueue_arq_job`` --
                # a ``None`` job (ARQ dedup refusing the ``_job_id``) is a
                # refused enqueue, never a success.
                return job is not None
            finally:
                await pool.aclose()

        try:
            # No running loop in this thread (validated above) -- asyncio.run() is safe.
            return _asyncio.run(_enqueue())
        except Exception as exc:
            # Redis/broker is unreachable. Callers surface this as
            # WorkerUnreachableError. There is NO sync fallback.
            _log.error(
                "Redis unavailable (endpoint=%s): %s -- submission will be rejected.",
                _redis_endpoint(redis_url),
                type(exc).__name__,
            )
            return False

    async def _arq_enqueue_async_detailed(
        self,
        track: str,
        task_id: str,
        fn_path: str,
        fn_module: str,
        kwargs: dict[str, object],
        user_id: str,
        redis_url: str,
        defer_seconds: float = 0.0,
    ) -> str:
        """Expose broker ambiguity only to deterministic idempotent callers."""
        _ = fn_module, user_id
        return await _enqueue_arq_job_detailed(
            track=track,
            task_id=task_id,
            fn_name=fn_path,
            kwargs=kwargs,
            redis_url=redis_url,
            defer_seconds=defer_seconds,
        )

    async def _arq_enqueue_async(
        self,
        track: str,
        task_id: str,
        fn_path: str,
        fn_module: str,
        kwargs: dict[str, object],
        user_id: str,
        redis_url: str,
        defer_seconds: float = 0.0,
    ) -> bool:
        """Async variant of _arq_enqueue for callers in an async context.

        Use this when calling from ``async def`` code. The sync ``_arq_enqueue``
        raises if called from an async context -- use this method instead.
        Returns True on success, False if Redis is unreachable.

        ``defer_seconds`` > 0 schedules the job to be picked up that many
        seconds in the future. Used by the per-investigation backpressure
        gate to avoid one investigation monopolising the worker pool.
        """
        _ = fn_module, user_id  # retained in signature for callers
        # #40-5: pass the fully-qualified ``fn_path`` -- ARQ's Function map
        # is keyed on the same qualified name via ``_Registry.all_functions``,
        # so the bare ``__qualname__`` would miss on any dual-module bare-name
        # collision (see ``docs/TASK_QUEUE_OPS.md``).
        return await _enqueue_arq_job(
            track=track,
            task_id=task_id,
            fn_name=fn_path,
            kwargs=kwargs,
            redis_url=redis_url,
            defer_seconds=defer_seconds,
        )

    async def wait_result(
        self,
        handle: TaskHandle,
        *,
        track: str,
        timeout_seconds: float,
    ) -> Any:
        """Await an ARQ job's deserialized result through the platform Redis transport.

        Module code runs on workers; this only reads the outcome of a job that a
        worker already executed. The job is looked up on ``arq:queue:<track>``.

        Errors:
        - Missing Redis URL, unreachable broker, or invalid DSN raises
          ``WorkerUnreachableError``.
        - Transport failures while polling, or a job id that is no longer in the
          queue with no stored result (``ResultNotFound``), raise
          ``WorkerUnreachableError``.
        - No result within ``timeout_seconds`` raises ``WorkerUnreachableError``.
        - An exception raised by the job itself propagates unchanged. ARQ does not
          tag job exceptions, so a job that raises ``TimeoutError`` is reported as
          a wait timeout; the original is preserved as ``__cause__``.
        """
        redis_url = self._get_redis_url()
        if not redis_url:
            raise WorkerUnreachableError(
                "Task queue Redis URL is not configured -- result wait rejected."
            )
        try:
            pool = await create_pool(RedisSettings.from_dsn(redis_url))
        except (OSError, TimeoutError, RedisError, ValueError) as exc:
            raise WorkerUnreachableError(
                f"Task queue Redis is unreachable (endpoint={_redis_endpoint(redis_url)}) -- result wait rejected."
            ) from exc
        try:
            job = Job(
                handle.task_id,
                pool,
                _queue_name=ARQ_QUEUE_KEY_TEMPLATE.format(track=track),
            )
            return await job.result(timeout=timeout_seconds, poll_delay=0.5)
        except TimeoutError as exc:
            raise WorkerUnreachableError(
                f"Timed out after {timeout_seconds}s waiting for task {handle.task_id}."
            ) from exc
        except (ResultNotFound, RedisError) as exc:
            raise WorkerUnreachableError(
                f"Task {handle.task_id} result is unavailable on track {track!r} -- "
                f"wait failed: {type(exc).__name__}."
            ) from exc
        finally:
            await pool.aclose()
