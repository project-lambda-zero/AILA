"""Atomic investigation pause / resume across the four sources of truth.

The durable lifecycle of an investigation touches four stores that must
move together:

1. the ``<module>_investigation`` row (projection column ``status`` plus
   ``pause_reason`` / ``updated_at``);
2. ``workflow_state_cursor`` (per-branch ``current_state`` /
   ``archived_state`` and the ``__paused__`` sentinel);
3. ``taskrecord`` (ARQ task rows in ``queued`` / ``running`` /
   ``waiting``);
4. ARQ Redis (``arq:in-progress:<id>`` keys and queued jobs).

Correctness comes from doing the mutable three (inv row, cursor rows,
taskrecord rows) in one transaction with the right ordering (lock the
inv row, then the cursors, flip everything, commit) and then doing the
best-effort ARQ Redis purge after commit. That ordering is a platform
property, not a module one: it sits above the persona roster and MCP
catalog. Leaving it per module gives every new module the choice of
copying the correct version, copying a stale one, or writing a third --
which is exactly how the malware copy fell behind. One implementation
forces one behavior.

Generic over the module: callers bind their concrete investigation and
branch record models, the raw branch table name (for the operator-facing
branch-status projection), the ARQ track, and the module task function
at the module call site (the api_router lifecycle handler binds the
concrete models directly). The platform file never names a module. The
pause-reason enum coercion stays module-side (each module validates its
own reason vocabulary) and the already-coerced string is passed in.
"""
from __future__ import annotations

import json
import logging
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Any

from sqlalchemy import text as _sql_text
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlmodel import select

from aila.platform.contracts import utc_now
from aila.platform.contracts.enums import BranchStatus, InvestigationStatus
from aila.platform.llm.cancellation import (
    cancel_for_investigation,
    clear_for_investigation,
)
from aila.platform.services.audit import AuditActor, record_audit_event
from aila.platform.tasks.arq_purge import purge_arq_jobs_for_investigation
from aila.platform.tasks.models import TaskRecord, TaskStatus
from aila.platform.tasks.queue import qualified_task_name
from aila.platform.uow import UnitOfWork
from aila.platform.workflows.types import (
    RESERVED_CANCELLED,
    RESERVED_PAUSED,
    RESERVED_TERMINAL_STATES,
)

_log = logging.getLogger(__name__)

__all__ = [
    "CancelInvestigationError",
    "PauseInvestigationError",
    "PrepareSubmit",
    "PreparedSubmit",
    "ReenqueueInvestigationError",
    "ResumeInvestigationError",
    "branch_recovery_kwargs",
    "cancel_investigation",
    "cancel_investigation_tasks",
    "load_branch_recovery_kwargs",
    "mark_investigation_completed",
    "merge_branch_recovery_state",
    "pause_investigation",
    "purge_investigation_cursors",
    "reenqueue_investigation",
    "resume_investigation",
    "supersede_unratified_replan_requests",
]

# A dispatch split into build and send, so a re-enqueue can validate every
# dispatch before it resets anything. ``PrepareSubmit`` takes
# ``(investigation_id, branch_id | None)``, performs every lookup and
# validation for one worker task, and returns a ``PreparedSubmit``: the
# zero-argument async closure that enqueues that task. It raises
# :class:`ReenqueueInvestigationError` when the dispatch cannot be built.
# :func:`reenqueue_investigation` awaits every ``PrepareSubmit`` before its
# reset transaction and every returned ``PreparedSubmit`` once after that
# transaction commits.
PreparedSubmit = Callable[[], Awaitable[None]]
PrepareSubmit = Callable[[str, str | None], Awaitable[PreparedSubmit]]


def branch_recovery_kwargs(branch: Any) -> dict[str, Any]:
    """Read the durable execution brakes carried by one branch.

    A malformed persisted dispatch list is an error, not an empty recovery
    state: silently replacing it would reset the very brake this contract
    exists to preserve.
    """
    visited = json.loads(branch.dispatch_visited_json or "[]")
    if not isinstance(visited, list) or not all(
        isinstance(item, str) for item in visited
    ):
        raise ValueError(
            f"Branch {branch.id!r} has invalid dispatch_visited_json.",
        )
    return {
        "_auto_continue_count": int(branch.auto_continue_count or 0),
        "_stagnation_count": int(branch.stagnation_count or 0),
        "_stagnation_prev_signature": str(
            branch.stagnation_prev_signature or "",
        ),
        "_dispatch_visited": list(visited),
        "_index_wait_count": int(branch.index_wait_count or 0),
        "_reserve_verify_attempt": int(branch.reserve_verify_attempt or 0),
    }


def merge_branch_recovery_state(
    branch: Any, incoming: dict[str, Any],
) -> dict[str, Any]:
    """Merge transport kwargs into durable state without moving backwards.

    Recovery submissions often carry only investigation/branch identifiers;
    normal auto-continuations may carry newer values. Taking maxima and a set
    union makes both orders converge and prevents a stale task from zeroing a
    brake. The returned dictionary is also the setup state's downstream
    output, so the next task boundary starts from the persisted values.
    """
    persisted = branch_recovery_kwargs(branch)
    merged: dict[str, Any] = {}
    for key in (
        "_auto_continue_count",
        "_stagnation_count",
        "_index_wait_count",
        "_reserve_verify_attempt",
    ):
        merged[key] = max(
            int(persisted[key]), int(incoming.get(key) or 0),
        )

    incoming_visited = incoming.get("_dispatch_visited") or []
    if not isinstance(incoming_visited, (list, tuple)) or not all(
        isinstance(item, str) for item in incoming_visited
    ):
        raise ValueError("_dispatch_visited must be a list of strings.")
    merged["_dispatch_visited"] = sorted(
        set(persisted["_dispatch_visited"]) | set(incoming_visited),
    )
    merged["_stagnation_prev_signature"] = str(
        incoming.get("_stagnation_prev_signature")
        or persisted["_stagnation_prev_signature"]
        or ""
    )

    branch.auto_continue_count = merged["_auto_continue_count"]
    branch.stagnation_count = merged["_stagnation_count"]
    branch.stagnation_prev_signature = merged["_stagnation_prev_signature"]
    branch.dispatch_visited_json = json.dumps(
        merged["_dispatch_visited"], separators=(",", ":"), sort_keys=True,
    )
    branch.index_wait_count = merged["_index_wait_count"]
    branch.reserve_verify_attempt = merged["_reserve_verify_attempt"]
    return merged


async def load_branch_recovery_kwargs(
    branch_model: type[Any], branch_id: str,
) -> dict[str, Any]:
    """Load one branch's durable brakes for a recovery task submission."""
    async with UnitOfWork() as uow:
        branch = (await uow.session.exec(
            select(branch_model).where(branch_model.id == branch_id),
        )).first()
        if branch is None:
            raise ValueError(f"Recovery branch {branch_id!r} not found.")
        return branch_recovery_kwargs(branch)


async def purge_investigation_cursors(
    session: Any, investigation_id: str, *, only_crashed: bool = False,
) -> int:
    """Delete workflow_state_cursor rows for an investigation.

    The cursor table is platform-owned; modules call this rather than
    issuing raw SQL against it. Runs inside the caller's transaction (pass
    the active session) so the delete commits atomically with the
    surrounding lifecycle mutation. When ``only_crashed`` is set, only the
    ``__crashed__`` sentinel rows are removed (the re-enqueue path);
    otherwise every cursor for the investigation is wiped (the full-reset
    path).

    RFC-02 cursor keying: cursors created after the join-key columns
    ship carry ``investigation_id`` directly; the primary match is on
    that column. Legacy cursors (pre-migration) fall back to the
    taskrecord.kwargs_json join, which is what the code did before.
    Returns the number of rows deleted.
    """
    inv_pat = f'%"{investigation_id}"%'
    if only_crashed:
        stmt = _sql_text(
            "DELETE FROM workflow_state_cursor "
            "WHERE current_state = '__crashed__' "
            "  AND (investigation_id = :inv "
            "       OR run_id IN (SELECT id FROM taskrecord "
            "                     WHERE kwargs_json LIKE :inv_pat))"
        ).bindparams(inv=investigation_id, inv_pat=inv_pat)
    else:
        stmt = _sql_text(
            "DELETE FROM workflow_state_cursor "
            "WHERE investigation_id = :inv "
            "   OR run_id IN (SELECT id FROM taskrecord "
            "                 WHERE kwargs_json LIKE :inv_pat)"
        ).bindparams(inv=investigation_id, inv_pat=inv_pat)
    result = await session.exec(stmt)
    return result.rowcount or 0


async def cancel_investigation_tasks(
    session: Any,
    investigation_id: str,
    *,
    marker: str = "operator_reset\n",
    now: datetime | None = None,
) -> int:
    """Cancel every active TaskRecord for an investigation.

    ``taskrecord`` is platform-owned; modules call this rather than
    issuing raw SQL against it (honesty rule ``raw_sql_platform_tables``).
    Flips every row in an active dispatch state (``queued`` / ``running``
    / ``waiting``) whose ``kwargs_json`` carries the investigation_id to
    ``CANCELLED``, stamping ``completed_at`` and appending ``marker`` to
    ``error`` for audit. Match is on ``kwargs_json`` -- NOT on
    ``taskrecord.id``, which is a fresh ARQ uuid4 that never equals an
    investigation or branch id -- mirroring the pause / resume /
    re-enqueue cancel keying. A cancelled row makes the worker exit clean
    on its next alive check. Runs inside the caller's transaction (pass
    the active session) so the cancel commits atomically with the
    surrounding reset. Returns the number of rows cancelled.
    """
    stamp = now or utc_now()
    stmt = _sql_text(
        "UPDATE taskrecord "
        "SET status = :cancelled, "
        "    completed_at = :ts, "
        "    error = COALESCE(error, '') || :marker "
        "WHERE status = ANY(:active_statuses) "
        "  AND kwargs_json LIKE :inv_pat"
    ).bindparams(
        cancelled=TaskStatus.CANCELLED.value,
        active_statuses=[
            TaskStatus.QUEUED.value,
            TaskStatus.RUNNING.value,
            TaskStatus.WAITING.value,
        ],
        ts=stamp,
        marker=marker,
        inv_pat=f'%"{investigation_id}"%',
    )
    result = await session.exec(stmt)
    return result.rowcount or 0


async def supersede_unratified_replan_requests(
    session: Any, investigation_id: str,
) -> int:
    """Mark stale ``replan`` ledger requests superseded for an investigation.

    The dispatch hub raises one idempotent ``replan`` request per visited-set
    when no phase can activate (``payload.intent == 'replan'``). In auto-pilot
    no operator ratifies it, so the row lives in ``investigation_ledger``
    forever. ``phase_graph._oldest_unratified_replan_created_at`` ages that
    request against ``platform.dispatch_replan_timeout_s``; once it is older
    than the window, every subsequent re-enqueue that stalls on the same
    visited-set inherits the aged request and trips ``hub_stalled_timeout``
    on the first hub tick, re-stalling the investigation within seconds and
    abandoning branches that may still be making progress.

    Superseding those requests on re-enqueue resets the replan clock:
    ``phase_graph._is_live_replan_request`` skips ``status='superseded'``
    rows, so a stall on the next run raises a fresh request with a fresh
    timestamp and the branches get the full window before the hub escalates.
    Append-only-friendly: flips ``status`` rather than deleting the audit row.
    Returns the number of rows updated.
    """
    stmt = _sql_text(
        "UPDATE investigation_ledger "
        "SET status = 'superseded' "
        "WHERE investigation_id = :inv "
        "  AND kind = 'request' "
        "  AND (status IS NULL OR status <> 'superseded') "
        "  AND payload_json LIKE :replan_pat"
    ).bindparams(inv=investigation_id, replan_pat='%"intent": "replan"%')
    result = await session.exec(stmt)
    return result.rowcount or 0


def mark_investigation_completed(
    inv_row: Any, *, now: datetime | None = None,
) -> None:
    """Flip an investigation row to COMPLETED in one place.

    Sets ``status`` / ``stopped_at`` / ``updated_at`` the same way for
    every terminal writer so synthesis, the emit finalizer, and any
    future terminal path agree on the three fields. Generic over the
    module: any investigation record carrying those three columns. The
    caller stages the row (``session.add``) and commits -- this helper
    only mutates the in-memory row. Pass ``now`` to share one timestamp
    across a batch of terminal writes; it defaults to ``utc_now()``.
    """
    stamp = now or utc_now()
    inv_row.status = InvestigationStatus.COMPLETED.value
    inv_row.stopped_at = stamp
    inv_row.updated_at = stamp


class CancelInvestigationError(RuntimeError):
    """Cancellation refused because the investigation is absent or terminal."""


class PauseInvestigationError(RuntimeError):
    """Pause refused because the investigation isn't in a pausable state."""


class ResumeInvestigationError(RuntimeError):
    """Resume refused because there are no paused cursors to restore."""


class ReenqueueInvestigationError(RuntimeError):
    """Re-enqueue refused because the investigation could not be loaded."""


async def cancel_investigation(
    investigation_id: str,
    *,
    inv_model: type[Any],
    branch_model: type[Any],
    branch_table: str,
    track: str,
    actor: AuditActor,
) -> dict[str, Any]:
    """Atomically stop all execution while retaining investigation evidence.

    The investigation row is the serialization point for pause, resume, and
    cancellation. Tasks, live cursors, and live/paused branches change in the
    same transaction; outcome, message, ledger, and artifact rows are never
    deleted or superseded. Redis and in-process LLM cancellation run after
    commit as best-effort accelerators, not as additional sources of truth.
    """
    now = utc_now()
    summary: dict[str, Any] = {
        "investigation_id": investigation_id,
        "action": "cancelled",
        "inv_status": InvestigationStatus.CANCELLED.value,
        "cancelled_tasks": 0,
        "abandoned_branches": 0,
        "abandoned_cursors": 0,
    }
    async with UnitOfWork() as uow:
        inv = (await uow.session.exec(
            select(inv_model)
            .where(inv_model.id == investigation_id)
            .with_for_update()
        )).first()
        if inv is None:
            raise CancelInvestigationError(
                f"Investigation {investigation_id!r} not found.",
            )
        prior_status = str(inv.status)
        if prior_status in {
            InvestigationStatus.COMPLETED.value,
            InvestigationStatus.FAILED.value,
            InvestigationStatus.ABANDONED.value,
        }:
            raise CancelInvestigationError(
                f"Cannot cancel investigation in status {prior_status!r}.",
            )
        if prior_status == InvestigationStatus.CANCELLED.value:
            summary["action"] = "already_cancelled"
        else:
            inv.status = InvestigationStatus.CANCELLED.value
            inv.pause_reason = None
            inv.stopped_at = now
            inv.updated_at = now
            uow.session.add(inv)

        branch_ids = [
            str(value) for value in (await uow.session.exec(
                select(branch_model.id).where(
                    branch_model.investigation_id == investigation_id,
                ),
            )).all()
        ]
        cursor_stmt = _sql_text(
            "UPDATE workflow_state_cursor "
            "SET current_state = :cancelled, archived_state = NULL, "
            "    updated_at = :ts, version = version + 1 "
            "WHERE (investigation_id = :inv OR run_id = ANY(:ids)) "
            "  AND current_state <> ALL(:terminal)"
        ).bindparams(
            cancelled=RESERVED_CANCELLED,
            ts=now,
            inv=investigation_id,
            ids=[investigation_id, *branch_ids],
            terminal=sorted(RESERVED_TERMINAL_STATES),
        )
        cursor_result = await uow.session.exec(cursor_stmt)
        summary["abandoned_cursors"] = cursor_result.rowcount or 0

        summary["cancelled_tasks"] = await cancel_investigation_tasks(
            uow.session, investigation_id,
            marker="operator_cancel\n", now=now,
        )

        branch_stmt = _sql_text(
            f"UPDATE {branch_table} "
            "SET status = :abandoned, closed_reason = :reason, "
            "    closed_at = :ts, updated_at = :ts "
            "WHERE investigation_id = :inv AND status = ANY(:live)"
        ).bindparams(
            abandoned=BranchStatus.ABANDONED.value,
            reason="operator_cancelled",
            ts=now,
            inv=investigation_id,
            live=[BranchStatus.ACTIVE.value, BranchStatus.PAUSED.value],
        )
        branch_result = await uow.session.exec(branch_stmt)
        summary["abandoned_branches"] = branch_result.rowcount or 0

        if summary["action"] == "cancelled":
            record_audit_event(
                uow.session,
                run_id=investigation_id,
                stage=actor.stage,
                action="investigation_cancelled",
                target=f"investigation:{investigation_id}",
                user_id=actor.user_id,
                team_id=actor.team_id,
                details={
                    "investigation_id": investigation_id,
                    "prior_status": prior_status,
                    "new_status": InvestigationStatus.CANCELLED.value,
                    **summary,
                },
            )
        await uow.session.commit()

    try:
        await purge_arq_jobs_for_investigation(investigation_id, track=track)
    except (OSError, RuntimeError, ImportError, ValueError, TypeError) as exc:
        _log.warning(
            "cancel_investigation ARQ_PURGE failed inv=%s err=%s",
            investigation_id, exc, exc_info=True,
        )
    try:
        cancel_for_investigation(investigation_id)
    except (OSError, RuntimeError, ImportError, ValueError, TypeError) as exc:
        _log.warning(
            "cancel_investigation CANCEL_TOKEN failed inv=%s err=%s",
            investigation_id, exc, exc_info=True,
        )
    return summary


async def pause_investigation(
    investigation_id: str,
    *,
    inv_model: type[Any],
    branch_model: type[Any],
    branch_table: str,
    track: str,
    pause_reason: str,
    actor: AuditActor | None = None,
    user_id: str | None = None,
) -> dict[str, Any]:
    """Atomically pause every active task for ``investigation_id``.

    Returns a summary dict::

        {"paused_cursors": N, "cancelled_tasks": N, "inv_status": "paused"}

    Raises :class:`PauseInvestigationError` if the investigation is
    already terminal (COMPLETED / FAILED / ABANDONED). The CREATED /
    RUNNING / PAUSED states are all pause-able; PAUSED is a no-op
    flagged by ``noop=True`` in the returned summary. ``pause_reason``
    is the already-coerced enum value; the module wrapper owns the
    coercion so the reason vocabulary stays module-side.

    ``actor`` is passed only by operator-initiated pauses. When given,
    the ``investigation_paused`` audit row is written in the same
    transaction as the status flip. System flows (worker auto-pause)
    pass ``None`` and write no audit row.
    """
    summary: dict[str, Any] = {
        "paused_cursors": 0,
        "cancelled_tasks": 0,
        "inv_status": None,
        "noop": False,
    }
    now = utc_now()

    async with UnitOfWork() as uow:
        # Lock the investigation row first so no concurrent dispatcher
        # can flip status under us.
        inv_stmt = (
            select(inv_model)
            .where(inv_model.id == investigation_id)
            .with_for_update()
        )
        inv = (await uow.session.exec(inv_stmt)).first()
        if inv is None:
            raise PauseInvestigationError(
                f"Investigation {investigation_id!r} not found.",
            )
        terminal = {
            InvestigationStatus.COMPLETED.value,
            InvestigationStatus.FAILED.value,
            InvestigationStatus.ABANDONED.value,
            InvestigationStatus.CANCELLED.value,
        }
        if inv.status in terminal:
            raise PauseInvestigationError(
                f"Cannot pause investigation in status {inv.status!r}.",
            )
        if inv.status == InvestigationStatus.PAUSED.value:
            summary["noop"] = True
            summary["inv_status"] = inv.status
            return summary

        # 1. Find every active branch (its `id` equals the workflow run_id
        #    of the per-branch task). SELECT FOR UPDATE on the cursors so
        #    a concurrent task can't flip current_state under us.
        branch_rows = (await uow.session.exec(
            select(branch_model.id)
            .where(
                branch_model.investigation_id == investigation_id,
            )
        )).all()
        branch_ids = [str(b) for b in branch_rows]

        # 2. Lock + flip cursors. Raw SQL for the bulk lock + UPDATE
        #    because the pattern is clearer as a single statement.
        # RFC-02 cursor keying: the primary lookup is by the
        # denormalised ``investigation_id`` column populated at cursor
        # creation. The ``run_id = ANY(...)`` clause preserves the
        # legacy path so pre-migration cursors (NULL investigation_id)
        # still archive when their ``run_id`` happens to be an inv or
        # branch id.
        legacy_ids = [investigation_id, *branch_ids]
        lock_stmt = _sql_text(
            "SELECT run_id, current_state FROM workflow_state_cursor "
            "WHERE investigation_id = :inv OR run_id = ANY(:ids) "
            "FOR UPDATE"
        ).bindparams(inv=investigation_id, ids=legacy_ids)
        locked = (await uow.session.exec(lock_stmt)).all()
        pausable = [
            row.run_id
            for row in locked
            if row.current_state != RESERVED_PAUSED
        ]
        if pausable:
            upd_stmt = _sql_text(
                "UPDATE workflow_state_cursor "
                "SET archived_state = current_state, "
                "    current_state = :paused, "
                "    updated_at = :ts, "
                "    version = version + 1 "
                "WHERE run_id = ANY(:ids) "
                "  AND current_state <> :paused"
            ).bindparams(
                paused=RESERVED_PAUSED,
                ts=now,
                ids=pausable,
            )
            result = await uow.session.exec(upd_stmt)
            summary["paused_cursors"] = result.rowcount or 0

        # 3. Cancel TaskRecord rows in active dispatch states. Match on
        #    kwargs_json, which carries the investigation_id -- NOT on
        #    taskrecord.id, which is a fresh ARQ uuid4 and never equals an
        #    investigation or branch id, so the prior ``id = ANY(...)``
        #    predicate cancelled zero rows. This mirrors the reenqueue
        #    cancel keying. investigation_id is a uuid, so kwargs_json
        #    alone identifies this investigation's tasks unambiguously. A
        #    cancelled row makes the worker exit clean on its next alive
        #    check and the ARQ purge below stops the queued job.
        cancel_stmt = _sql_text(
            "UPDATE taskrecord "
            "SET status = :cancelled, "
            "    completed_at = :ts, "
            "    error = COALESCE(error, '') || :marker "
            "WHERE status = ANY(:active_statuses) "
            "  AND kwargs_json LIKE :inv_pat"
        ).bindparams(
            cancelled=TaskStatus.CANCELLED.value,
            active_statuses=[
                TaskStatus.QUEUED.value,
                TaskStatus.RUNNING.value,
                TaskStatus.WAITING.value,
            ],
            ts=now,
            marker=f"operator_pause:{user_id or 'unknown'}\n",
            inv_pat=f'%"{investigation_id}"%',
        )
        cancel_result = await uow.session.exec(cancel_stmt)
        summary["cancelled_tasks"] = cancel_result.rowcount or 0

        # 3.5. Flip every active branch's projection status to paused so
        # the UI does not show a paused investigation with branches still
        # marked active. The cursor sentinel stays authoritative for
        # whether the worker runs. The branch status column serves only
        # as the operator-facing projection, kept in step so the chip
        # colour matches the investigation chip. Resume restores active.
        if branch_ids:
            branch_pause_stmt = _sql_text(
                f"UPDATE {branch_table} "
                "SET status = :paused, updated_at = :ts "
                "WHERE investigation_id = :inv "
                "  AND status = :active"
            ).bindparams(
                paused="paused",
                active="active",
                inv=investigation_id,
                ts=now,
            )
            branch_pause_result = await uow.session.exec(branch_pause_stmt)
            summary["paused_branches"] = branch_pause_result.rowcount or 0
        else:
            summary["paused_branches"] = 0

        # 4. Flip the investigation status derived projection.
        prior_status = inv.status
        inv.status = InvestigationStatus.PAUSED.value
        inv.pause_reason = pause_reason
        inv.updated_at = now
        uow.session.add(inv)

        if actor is not None:
            record_audit_event(
                uow.session,
                run_id=investigation_id,
                stage=actor.stage,
                action="investigation_paused",
                target=f"investigation:{investigation_id}",
                user_id=actor.user_id,
                team_id=actor.team_id,
                details={
                    "investigation_id": investigation_id,
                    "prior_status": prior_status,
                    "new_status": InvestigationStatus.PAUSED.value,
                    "pause_reason": pause_reason,
                    "paused_cursors": summary["paused_cursors"],
                    "cancelled_tasks": summary["cancelled_tasks"],
                    "paused_branches": summary["paused_branches"],
                },
            )

        await uow.session.commit()
        await uow.session.refresh(inv)
        summary["inv_status"] = inv.status

    # 5. Best-effort ARQ purge AFTER commit. Surviving jobs read the
    #    cursor on next pickup, see __paused__, exit clean. Log failures
    #    but never propagate -- the cursor SSOT is enough.
    try:
        await purge_arq_jobs_for_investigation(
            investigation_id, track=track,
        )
    except (OSError, RuntimeError, ImportError, ValueError, TypeError) as exc:
        _log.warning(
            "pause_investigation ARQ_PURGE failed inv=%s err=%s",
            investigation_id, exc,
            exc_info=True,
        )
    # 6. Hard cancellation: flip the per-investigation cancellation token
    # so any in-flight LLM retry loop or tool bridge dispatch sees the
    # cancellation at its next retry-boundary check (no-op if no token
    # exists in this process -- the cursor SSOT is the cross-process
    # synchronizer).
    try:
        cancel_for_investigation(investigation_id)
    except (OSError, RuntimeError, ImportError, ValueError, TypeError) as exc:
        _log.warning(
            "pause_investigation CANCEL_TOKEN failed inv=%s err=%s",
            investigation_id, exc,
            exc_info=True,
        )

    return summary


async def resume_investigation(
    investigation_id: str,
    *,
    inv_model: type[Any],
    branch_model: type[Any],
    branch_table: str,
    track: str,
    actor: AuditActor,
    task_fn: Callable[..., Awaitable[Any]],
    task_queue: Any = None,
    user_id: str | None = None,
    auth_user_id: str | None = None,
    auth_role: str | None = None,
    auth_team_id: str | None = None,
    icuhub_grant_id: str | None = None,
) -> dict[str, Any]:
    """Atomically resume every paused cursor for ``investigation_id``.

    Returns::

        {"resumed_cursors": N, "submitted_tasks": N, "inv_status": "...",
         "action": "resumed" | "reenqueued" | "noop_failed"}

    ``action`` is the truth the API/UI must render: ``resumed`` when at
    least one cursor was restored or one task enqueued and the row moved
    to RUNNING, ``reenqueued`` when nothing was resumable so the call
    fell back to the full :func:`reenqueue_investigation` reset (row
    reset to CREATED + fresh submit), and ``noop_failed`` when even that
    reset failed and the row is left untouched at PAUSED. The RUNNING
    write is guarded on ``effective = resumed_cursors + submitted_tasks
    > 0`` so the row can never become RUNNING-with-nothing-enqueued
    (RFC-07 reconcile wave, L2.1).

    Raises :class:`ResumeInvestigationError` if the investigation is not
    PAUSED. The fan-out submits one ``task_fn`` task per resumed cursor
    so every branch (not just the primary) ticks again.

    ``actor`` identifies the operator. The ``investigation_resumed`` audit
    row is added to the transaction that commits the status change: the
    RUNNING flip (``action="resumed"``) or the fallback reset to CREATED
    (``action="reenqueued"``). A ``noop_failed`` result writes no row
    because the investigation status stays PAUSED.
    """
    if task_queue is None:
        raise ResumeInvestigationError(
            "task_queue argument required (auth-bound for safety)",
        )

    summary: dict[str, Any] = {
        "resumed_cursors": 0,
        "submitted_tasks": 0,
        "inv_status": None,
        # RFC-07 reconcile wave (L2.1): the action this call actually
        # took -- "resumed" | "reenqueued" | "noop_failed" -- so the API /
        # UI can render truthfully instead of assuming RUNNING.
        "action": None,
    }
    now = utc_now()
    # (run_id, branch_id) pairs so the fan-out can submit with the
    # correct branch_id even when run_id is the ARQ task uuid.
    resumed_runs: list[tuple[str, str | None]] = []
    resume_owner_user_id: str | None = None
    resume_execution_user_id: str | None = None
    resume_grant_id: str | None = None

    async with UnitOfWork() as uow:
        inv_stmt = (
            select(inv_model)
            .where(inv_model.id == investigation_id)
            .with_for_update()
        )
        inv = (await uow.session.exec(inv_stmt)).first()
        if inv is None:
            raise ResumeInvestigationError(
                f"Investigation {investigation_id!r} not found.",
            )
        if inv.status != InvestigationStatus.PAUSED.value:
            raise ResumeInvestigationError(
                f"Cannot resume investigation in status {inv.status!r}.",
            )

        original_owner_task = (await uow.session.exec(
            select(TaskRecord)
            .where(TaskRecord.kwargs_json.like(f'%"{investigation_id}"%'))
            .where(TaskRecord.owner_user_id.is_not(None))
            .order_by(TaskRecord.created_at.asc())
            .limit(1)
        )).first()
        if original_owner_task is not None:
            from aila.platform.services.icuhub import (
                IcuHubGrantRequiredError,
                resolve_icuhub_principal,
            )

            resumer_id = auth_user_id or user_id
            if not resumer_id or not icuhub_grant_id:
                raise IcuHubGrantRequiredError(
                    "Explicit resume requires the resumer's own ICUHUB grant"
                )
            principal = await resolve_icuhub_principal(
                resumer_id,
                team_id=auth_team_id,
                grant_id=icuhub_grant_id,
                session=uow.session,
            )
            resume_owner_user_id = original_owner_task.owner_user_id
            resume_execution_user_id = principal.user_id
            resume_grant_id = principal.grant_id

        # 1. Lock + restore paused cursors associated with this
        #    investigation. RFC-02 cursor keying: primary match on the
        #    denormalised ``investigation_id`` column populated at
        #    cursor creation; ``run_id = ANY(...)`` covers legacy
        #    cursors (pre-migration) whose join keys are NULL.
        branch_ids = (await uow.session.exec(
            select(branch_model.id)
            .where(
                branch_model.investigation_id == investigation_id,
            )
        )).all()
        candidate_ids = [investigation_id, *[str(b) for b in branch_ids]]

        lock_stmt = _sql_text(
            "SELECT run_id, archived_state, branch_id "
            "FROM workflow_state_cursor "
            "WHERE (investigation_id = :inv OR run_id = ANY(:ids)) "
            "  AND current_state = :paused "
            "FOR UPDATE"
        ).bindparams(
            paused=RESERVED_PAUSED,
            inv=investigation_id,
            ids=candidate_ids,
        )
        locked = (await uow.session.exec(lock_stmt)).all()

        for row in locked:
            # RFC-07 reconcile wave (L2.1): EVERY paused cursor is
            # restored and counted, including a ``__paused__`` row whose
            # ``archived_state`` is NULL (locked by a path that never
            # archived). The restore UPDATE below already COALESCEs to
            # ``'investigation_setup'`` -- counting the row here is what
            # makes that restore actually fire instead of the cursor
            # being left stuck at ``__paused__`` forever.
            # Legacy cursors carry NULL branch_id; fall back to
            # ``run_id`` which was the branch id on that path
            # (that is the only way pause could archive them at all).
            br = (
                str(row.branch_id) if row.branch_id
                else (str(row.run_id) if str(row.run_id) != investigation_id else None)
            )
            resumed_runs.append((str(row.run_id), br))

        if resumed_runs:
            # 2. Restore archived_state and clear the archive. One UPDATE
            #    per run_id because each row's prior state differs.
            for run_id, _ in resumed_runs:
                upd_stmt = _sql_text(
                    "UPDATE workflow_state_cursor "
                    "SET current_state = COALESCE(archived_state, 'investigation_setup'), "
                    "    archived_state = NULL, "
                    "    updated_at = :ts, "
                    "    version = version + 1 "
                    "WHERE run_id = :rid "
                    "  AND current_state = :paused"
                ).bindparams(
                    rid=run_id,
                    ts=now,
                    paused=RESERVED_PAUSED,
                )
                await uow.session.exec(upd_stmt)
            summary["resumed_cursors"] = len(resumed_runs)

        # 2.5. Flip projection status of every branch previously paused
        # back to ``active``. Symmetric with pause's step 3.5. We DO NOT
        # touch branches whose status is something other than ``paused``
        # (a branch that finished mid-pause with completed / abandoned /
        # merged MUST stay where it is).
        resumed_branch_count_stmt = _sql_text(
            f"UPDATE {branch_table} "
            "SET status = :active, updated_at = :ts "
            "WHERE investigation_id = :inv "
            "  AND status = :paused"
        ).bindparams(
            active="active",
            paused="paused",
            inv=investigation_id,
            ts=now,
        )
        resumed_branch_result = await uow.session.exec(resumed_branch_count_stmt)
        summary["resumed_branches"] = resumed_branch_result.rowcount or 0

        # 2.6. RFC-07 reconcile wave (L2.1 / Finding 4): pre-cancel every
        # stale queued/running/waiting TaskRecord for this investigation
        # INSIDE the same transaction as the cursor restore. Any in-flight
        # task at resume time is stale by definition (pause cancelled
        # them all; a survivor is an orphan left by a raced submit /
        # auto_continue). Without this, ``TaskQueue.submit``'s input-hash
        # dedup can match a dead orphan-queued row and hand the fan-out
        # its id without enqueueing a live job -- counting it as
        # submitted (the RUNNING-with-nothing bug). Mirrors pause's
        # cancel keying on kwargs_json.
        cancel_stmt = _sql_text(
            "UPDATE taskrecord "
            "SET status = :cancelled, "
            "    completed_at = :ts, "
            "    error = COALESCE(error, '') || :marker "
            "WHERE status = ANY(:active_statuses) "
            "  AND kwargs_json LIKE :inv_pat"
        ).bindparams(
            cancelled=TaskStatus.CANCELLED.value,
            active_statuses=[
                TaskStatus.QUEUED.value,
                TaskStatus.RUNNING.value,
                TaskStatus.WAITING.value,
            ],
            ts=now,
            marker="resume_precancel\n",
            inv_pat=f'%"{investigation_id}"%',
        )
        cancel_result = await uow.session.exec(cancel_stmt)
        summary["precancelled_tasks"] = cancel_result.rowcount or 0

        # 3. NO unconditional inv.status flip here. The RUNNING write is
        #    gated on ``effective > 0`` AFTER the fan-out (step 4.6), so
        #    a resume that restored nothing and submitted nothing can
        #    never report RUNNING-with-nothing-enqueued (RFC-07 reconcile
        #    wave, L2.1).
        await uow.session.commit()
        await uow.session.refresh(inv)
        summary["inv_status"] = inv.status

    # Clear the cancellation token so the resumed branches' next LLM call
    # / tool dispatch sees a fresh (non-cancelled) token. The fan-out
    # below dispatches new ARQ tasks that mint a fresh token.
    try:
        clear_for_investigation(investigation_id)
    except (OSError, RuntimeError, ImportError, ValueError, TypeError) as exc:
        _log.warning(
            "resume_investigation CLEAR_TOKEN failed inv=%s err=%s",
            investigation_id, exc,
            exc_info=True,
        )
    # 4. AFTER the restore transaction commits: fan-out one ARQ task per
    #    resumed cursor so every branch (not just the primary) gets a
    #    worker pickup. The cursor row's ``branch_id`` column (RFC-02
    #    keying) supplies the branch id directly; legacy rows fall back
    #    to ``run_id`` (see the lock query above). Each successful
    #    :meth:`TaskQueue.submit` that reaches the enqueue counts here --
    #    a refused enqueue surfaces as WorkerUnreachableError or is
    #    caught below, so ``submitted_tasks`` never counts a job that
    #    was not actually enqueued (relies on the L1.1 enqueue-verification
    #    chokepoint in ``queue._enqueue_arq_job``).
    submitted = 0
    for run_id, branch_id in resumed_runs:
        kwargs: dict[str, Any] = {"investigation_id": investigation_id}
        if branch_id:
            kwargs["branch_id"] = branch_id
        try:
            await task_queue.submit(
                track=track,
                fn=task_fn,
                kwargs=kwargs,
                user_id=resume_execution_user_id or "system",
                owner_user_id=resume_owner_user_id,
                execution_user_id=resume_execution_user_id,
                icuhub_grant_id=resume_grant_id,
                group_id=auth_role,
                team_id=auth_team_id,
                # dedup via the TaskRecord.input_hash UNIQUE index:
                # re-submitting the same (track, fn, canonical kwargs)
                # within the active window returns the existing handle --
                # the pre-cancel above guarantees that handle is live,
                # never a dead orphan-queued row.
            )
            submitted += 1
        except IntegrityError:
            # Idempotency-key collision: another resume already submitted
            # this run_id within the same second. Acceptable.
            _log.info(
                "resume_investigation dedup inv=%s run=%s",
                investigation_id, run_id,
            )
        except (SQLAlchemyError, OSError, RuntimeError, ValueError, TypeError) as exc:
            _log.warning(
                "resume_investigation submit failed inv=%s run=%s err=%s",
                investigation_id, run_id, exc,
                exc_info=True,
            )
    # Legacy-branch fallback: investigations spawned before the cursor
    # SSOT shipped have no cursor rows. The cursor-driven fan-out finds
    # zero rows and dispatches zero tasks; resume would become a no-op
    # leaving those branches at status='active' with no in-flight task.
    #
    # When the cursor path resumed nothing, scan for any ACTIVE branches
    # on this investigation and dispatch one task each. The new tasks
    # pick up wherever the branch left off (turn_count + case_state_json
    # persist across pause/resume; only the in-flight worker disappears).
    if not resumed_runs:
        async with UnitOfWork() as uow:
            active_branches = (await uow.session.exec(
                select(branch_model.id)
                .where(
                    branch_model.investigation_id == investigation_id,
                    branch_model.status == "active",
                ),
            )).all()
        legacy_ids = [str(b) for b in active_branches]
        if legacy_ids:
            _log.info(
                "resume_investigation LEGACY_FALLBACK inv=%s "
                "active_branches=%d (no cursors found -- pre-cursor-SSOT "
                "investigation; dispatching one task per branch)",
                investigation_id, len(legacy_ids),
            )
        for br_id in legacy_ids:
            try:
                await task_queue.submit(
                    track=track,
                    fn=task_fn,
                    kwargs={
                        "investigation_id": investigation_id,
                        "branch_id": br_id,
                    },
                    user_id=resume_execution_user_id or "system",
                    owner_user_id=resume_owner_user_id,
                    execution_user_id=resume_execution_user_id,
                    icuhub_grant_id=resume_grant_id,
                    group_id=auth_role,
                    team_id=auth_team_id,
                )
                submitted += 1
            except IntegrityError:
                _log.info(
                    "resume_investigation LEGACY dedup inv=%s br=%s",
                    investigation_id, br_id,
                )
            except (SQLAlchemyError, OSError, RuntimeError, ValueError, TypeError) as exc:
                _log.warning(
                    "resume_investigation LEGACY submit failed "
                    "inv=%s br=%s err=%s",
                    investigation_id, br_id, exc, exc_info=True,
                )

    summary["submitted_tasks"] = submitted

    # 4.6. RFC-07 reconcile wave (L2.1) -- the GUARDED status write.
    # ``effective`` counts only restores and submits that actually
    # landed; RUNNING is written ONLY when at least one of them did, so
    # the row can never become RUNNING-with-nothing-enqueued.
    effective = summary["resumed_cursors"] + summary["submitted_tasks"]
    if effective > 0:
        async with UnitOfWork() as uow:
            inv_row = (await uow.session.exec(
                select(inv_model)
                .where(inv_model.id == investigation_id)
                .with_for_update()
            )).first()
            if inv_row is None:
                summary["action"] = "noop_failed"
                summary["inv_status"] = None
            elif inv_row.status != InvestigationStatus.PAUSED.value:
                # A cancel or another lifecycle owner won while network
                # submissions were in flight. Never overwrite its state. If
                # cancellation won, cancel any late TaskRecord here as well;
                # its own purge may have run before those submissions landed.
                summary["action"] = "noop_status_changed"
                summary["inv_status"] = inv_row.status
                if inv_row.status == InvestigationStatus.CANCELLED.value:
                    summary["cancelled_after_resume"] = (
                        await cancel_investigation_tasks(
                            uow.session, investigation_id,
                            marker="resume_cancel_race\n",
                        )
                    )
                await uow.session.commit()
            else:
                prior_status = inv_row.status
                inv_row.status = InvestigationStatus.RUNNING.value
                inv_row.pause_reason = None
                inv_row.updated_at = utc_now()
                uow.session.add(inv_row)
                record_audit_event(
                    uow.session,
                    run_id=investigation_id,
                    stage=actor.stage,
                    action="investigation_resumed",
                    target=f"investigation:{investigation_id}",
                    user_id=actor.user_id,
                    team_id=actor.team_id,
                    details={
                        "investigation_id": investigation_id,
                        "action": "resumed",
                        "prior_status": prior_status,
                        "new_status": InvestigationStatus.RUNNING.value,
                        "resumed_cursors": summary["resumed_cursors"],
                        "resumed_branches": summary["resumed_branches"],
                        "precancelled_tasks": summary["precancelled_tasks"],
                        "submitted_tasks": summary["submitted_tasks"],
                    },
                )
                await uow.session.commit()
                await uow.session.refresh(inv_row)
                summary["inv_status"] = inv_row.status
                summary["action"] = "resumed"

        if summary["action"] == "noop_status_changed":
            if summary["inv_status"] == InvestigationStatus.CANCELLED.value:
                try:
                    await purge_arq_jobs_for_investigation(
                        investigation_id, track=track,
                    )
                except (OSError, RuntimeError, ImportError, ValueError, TypeError):
                    _log.warning(
                        "resume_investigation cancel-race purge failed inv=%s",
                        investigation_id, exc_info=True,
                    )
            return summary
        return summary

    # effective == 0: nothing was restored and nothing could be
    # submitted -- a paused investigation with no resumable cursor and
    # no live branch. What the operator means by "resume" here is "make
    # it run again", so fall back to the full reset
    # (:func:`reenqueue_investigation`: reset to CREATED, cancel stale
    # tasks, wipe every prior-run cursor, submit fresh) in the same call
    # and surface the actual action taken.
    # The stale-task cancel pattern derives from ``task_fn`` via the same
    # helper TaskQueue.submit uses, so the LIKE match hits the exact rows
    # the module's own /re-enqueue endpoint would cancel; the branch
    # fan-out reuses the caller's branch model with the generic
    # ``"active"`` vocabulary (zero active branches -> the one inv-level
    # setup submit, matching VR's submit-once convention).
    fn_path = qualified_task_name(task_fn)

    async def _prepare_submit(
        inv_id: str, branch_id: str | None,
    ) -> PreparedSubmit:
        fb_kwargs: dict[str, Any] = {"investigation_id": inv_id}
        if branch_id:
            fb_kwargs["branch_id"] = branch_id

        async def _send() -> None:
            await task_queue.submit(
                track=track,
                fn=task_fn,
                kwargs=fb_kwargs,
                user_id=resume_execution_user_id or "system",
                owner_user_id=resume_owner_user_id,
                execution_user_id=resume_execution_user_id,
                icuhub_grant_id=resume_grant_id,
                group_id=auth_role,
                team_id=auth_team_id,
            )

        return _send

    def _record_fallback_audit(
        session: Any, prior_status: str, reset: dict[str, Any],
    ) -> None:
        record_audit_event(
            session,
            run_id=investigation_id,
            stage=actor.stage,
            action="investigation_resumed",
            target=f"investigation:{investigation_id}",
            user_id=actor.user_id,
            team_id=actor.team_id,
            details={
                "investigation_id": investigation_id,
                "action": "reenqueued",
                "prior_status": prior_status,
                "new_status": InvestigationStatus.CREATED.value,
                "cancelled_stale_tasks": reset["cancelled_stale_tasks"],
                "wiped_crashed_cursors": reset["wiped_crashed_cursors"],
                "superseded_replans": reset["superseded_replans"],
            },
        )

    try:
        reenqueued = await reenqueue_investigation(
            investigation_id,
            inv_model=inv_model,
            fn_path_pattern=f"%{fn_path}%",
            prepare_submit=_prepare_submit,
            branch_model=branch_model,
            branch_status_active="active",
            allowed_prior_statuses=(InvestigationStatus.PAUSED.value,),
            before_commit=_record_fallback_audit,
        )
    except (ReenqueueInvestigationError, SQLAlchemyError, OSError, RuntimeError, ValueError, TypeError) as exc:
        # The dispatch could not be built or the reset itself failed (row vanished, transport error) -- the
        # investigation stays PAUSED with no cursors restored and no
        # tasks enqueued; report the no-op truthfully so the operator
        # knows resume did not silently "succeed".
        _log.warning(
            "resume_investigation FALLBACK reenqueue failed inv=%s err=%s",
            investigation_id, exc, exc_info=True,
        )
        summary["action"] = "noop_failed"
        async with UnitOfWork() as uow:
            current_status = (await uow.session.exec(
                select(inv_model.status).where(inv_model.id == investigation_id),
            )).first()
        summary["inv_status"] = current_status
        return summary

    summary["action"] = "reenqueued"
    summary["inv_status"] = InvestigationStatus.CREATED.value
    summary["fallback_reenqueue"] = reenqueued
    summary["submitted_tasks"] = reenqueued.get("submitted", 0)
    return summary


async def _prepare_reenqueue_sends(
    investigation_id: str,
    *,
    prepare_submit: PrepareSubmit,
    branch_model: type[Any] | None,
    branch_status_active: str | None,
) -> list[PreparedSubmit]:
    """Prepare the fresh-submit sends across active branches (platform-owned).

    ``branch_model is None`` selects submit-once mode (VR): one send with
    no branch id, and the setup state respawns/reuses the persona
    branches on dispatch. Otherwise (malware) one send is prepared per
    active branch, or one setup send when no branch is active. Every
    ``prepare_submit`` call happens here, before the caller's reset
    transaction, so a dispatch that cannot be built refuses the whole
    re-enqueue while the row is still unchanged. This orchestration lives
    in the platform so a module cannot get the branch fan-out wrong.
    """
    if branch_model is None:
        return [await prepare_submit(investigation_id, None)]
    async with UnitOfWork() as uow:
        branch_stmt = (
            select(branch_model.id)
            .where(branch_model.investigation_id == investigation_id)
            .where(branch_model.status == branch_status_active)
        )
        branch_ids = [
            str(bid) for bid in (await uow.session.exec(branch_stmt)).all()
        ]
    if branch_ids:
        return [
            await prepare_submit(investigation_id, branch_id)
            for branch_id in branch_ids
        ]
    return [await prepare_submit(investigation_id, None)]


async def reenqueue_investigation(
    investigation_id: str,
    *,
    inv_model: type[Any],
    fn_path_pattern: str,
    prepare_submit: PrepareSubmit,
    branch_model: type[Any] | None = None,
    branch_status_active: str | None = None,
    new_kind: str | None = None,
    new_strategy: str | None = None,
    allowed_prior_statuses: tuple[str, ...] | None = None,
    before_commit: Callable[[Any, str, dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    """Reset an investigation to CREATED and submit fresh worker tasks.

    Returns::

        {"submitted": N, "cancelled_stale_tasks": N,
         "wiped_crashed_cursors": N, "investigation_id": "<id>"}

    Owns the full re-enqueue state machine so a module cannot diverge:
    reset the row to CREATED, cancel every stale taskrecord matching
    ``fn_path_pattern`` and this investigation (this is what stops
    ``TaskQueue.submit``'s input-hash dedup from returning the
    pre-existing handle), wipe every ``__crashed__``
    workflow_state_cursor tied to the investigation (without which the
    engine refuses to resume cleanly), commit, then submit. The commit
    precedes the submit; the same UoW would race with the dedup session
    opened inside ``TaskQueue.submit``. ``new_kind`` / ``new_strategy``
    update ``inv.kind`` / ``inv.strategy_family`` when supplied; the
    caller resolves the module's kind-to-strategy default map.

    The only module-specific input is the dispatch builder:
    ``prepare_submit(investigation_id, branch_id | None)`` resolves every
    lookup and validation for exactly one worker task and returns the
    zero-argument send closure. ``branch_model`` (with
    ``branch_status_active``) selects the fan-out: ``None`` sends once (VR,
    setup respawns the branches); a branch model sends one task per active
    branch, or one setup task when no branch is active (malware). The
    branch fan-out itself is platform-owned; the module supplies only the
    dispatch builder and the branch-query parameters as data. Every builder
    runs before the reset, so a builder that raises leaves the row
    unchanged; the sends run after the commit.

    ``before_commit`` (optional) runs inside the reset transaction right
    before its commit, as ``before_commit(session, prior_status, summary)``
    where ``prior_status`` is the status the row held before the reset. A
    caller uses it to add a row that commits atomically with the reset.
    """
    summary: dict[str, Any] = {
        "submitted": 0,
        "cancelled_stale_tasks": 0,
        "wiped_crashed_cursors": 0,
        "superseded_replans": 0,
        "investigation_id": investigation_id,
    }
    now = utc_now()

    # Build every dispatch before anything is reset: a dispatch that cannot
    # be resolved raises here and the row stays exactly as it was.
    sends = await _prepare_reenqueue_sends(
        investigation_id,
        prepare_submit=prepare_submit,
        branch_model=branch_model,
        branch_status_active=branch_status_active,
    )

    async with UnitOfWork() as uow:
        inv_stmt = (
            select(inv_model)
            .where(inv_model.id == investigation_id)
            .with_for_update()
        )
        inv = (await uow.session.exec(inv_stmt)).first()
        if inv is None:
            raise ReenqueueInvestigationError(
                f"Investigation {investigation_id!r} not found.",
            )
        allowed = (
            allowed_prior_statuses
            if allowed_prior_statuses is not None
            else (
                InvestigationStatus.CREATED.value,
                InvestigationStatus.RUNNING.value,
                InvestigationStatus.PAUSED.value,
                InvestigationStatus.STALLED.value,
                InvestigationStatus.FAILED.value,
            )
        )
        if inv.status not in allowed:
            raise ReenqueueInvestigationError(
                f"Cannot re-enqueue investigation in status {inv.status!r}; "
                f"allowed={sorted(allowed)!r}.",
            )
        # Sync strategy_family to the kind default when the caller passes
        # an explicit kind. This covers both changing the kind and
        # repairing a mismatch left by an earlier create-time default bug.
        if new_kind is not None:
            inv.kind = new_kind
            if new_strategy is not None:
                inv.strategy_family = new_strategy
        prior_status = inv.status
        inv.status = InvestigationStatus.CREATED.value
        inv.pause_reason = None
        # Null the wall-clock origin: a re-enqueued investigation had a
        # stall gap between the old run and this one, and those dead hours
        # are not real work time. The dispatch-hub setup re-stamps
        # ``started_at = now`` on the next worker pick-up, so the 6h cap
        # restarts from the resumed run instead of counting the stall.
        inv.started_at = None
        inv.updated_at = now
        uow.session.add(inv)

        # Cursor rows are locked/removed before TaskRecords, matching pause,
        # cancel, and same-job resume. This prevents cross-lifecycle lock
        # inversion while the investigation row serializes the status reset.
        summary["wiped_crashed_cursors"] = await purge_investigation_cursors(
            uow.session, investigation_id, only_crashed=False,
        )

        # Cancel stale active TaskRecords only after cursor ownership is
        # secured. A concurrent same-job resume therefore either finishes
        # before this reset or observes the removed cursor and refuses.
        cancel_stmt = _sql_text(
            "UPDATE taskrecord "
            "SET status = :cancelled "
            "WHERE fn_path LIKE :fn_pat "
            "  AND status = ANY(:active_statuses) "
            "  AND kwargs_json LIKE :inv_pat"
        ).bindparams(
            cancelled=TaskStatus.CANCELLED.value,
            fn_pat=fn_path_pattern,
            active_statuses=[
                TaskStatus.QUEUED.value,
                TaskStatus.RUNNING.value,
                TaskStatus.WAITING.value,
            ],
            inv_pat=f'%"{investigation_id}"%',
        )
        cancel_result = await uow.session.exec(cancel_stmt)
        summary["cancelled_stale_tasks"] = cancel_result.rowcount or 0

        # Reset the dispatch-hub replan clock: a stale unratified replan
        # request left in the ledger would trip hub_stalled_timeout on the
        # first hub tick and re-stall the investigation immediately.
        summary["superseded_replans"] = await supersede_unratified_replan_requests(
            uow.session, investigation_id,
        )

        if before_commit is not None:
            before_commit(uow.session, prior_status, summary)
        await uow.session.commit()

    # Commit precedes the sends: the same UoW would race with the dedup
    # session opened inside each send's TaskQueue.submit.
    for send in sends:
        await send()
    summary["submitted"] = len(sends)

    # RFC-07 #31 -- the full re-enqueue is a durable, replayable
    # recovery event: an operator (or an automated healer) reset an
    # investigation back to CREATED, cancelled its stale tasks, wiped
    # its crashed cursors, and submitted fresh workers. Journal after
    # every mutation has committed so the ledger row and the state
    # change land in order. Best-effort: emit_recovery_event never
    # raises on a ledger write failure, so a journal miss cannot fail
    # the heal that already succeeded.
    from aila.platform.services.resilience import (
        get_default_resilience_layer,
    )
    await get_default_resilience_layer().emit_recovery_event(
        investigation_id=investigation_id,
        action="reenqueue",
        detail={
            "submitted": summary["submitted"],
            "cancelled_stale_tasks": summary["cancelled_stale_tasks"],
            "wiped_crashed_cursors": summary["wiped_crashed_cursors"],
            "superseded_replans": summary["superseded_replans"],
            "new_kind": new_kind,
            "new_strategy": new_strategy,
        },
        source="investigation_lifecycle.reenqueue_investigation",
    )
    return summary
