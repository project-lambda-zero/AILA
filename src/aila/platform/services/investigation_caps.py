"""Shared investigation execution-cap predicate.

Every consumer (turn loop, emit/finalize, and the periodic reaper) evaluates
this one population and priority order. The caller owns the transaction and
configuration lookup; this module only reads the current rows and returns a
decision, so synchronous and asynchronous sweeps cannot diverge.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.sql.functions import coalesce

from aila.platform.contracts import utc_now
from aila.platform.contracts.enums import BranchStatus

__all__ = ["InvestigationCapDecision", "evaluate_investigation_caps"]

_LIVE_BRANCH_STATUSES = (BranchStatus.ACTIVE.value, BranchStatus.PAUSED.value)


@dataclass(frozen=True, slots=True)
class InvestigationCapDecision:
    """One deterministic evaluation of all investigation-level caps."""

    reason: str | None
    total_turns: int
    total_messages: int
    age_hours: float

    @property
    def breached(self) -> bool:
        return self.reason is not None


async def evaluate_investigation_caps(
    session: Any,
    *,
    investigation: Any,
    branch_model: type[Any],
    message_model: type[Any],
    turn_cap: int,
    message_cap: int,
    wallclock_hours: float,
    now: datetime | None = None,
) -> InvestigationCapDecision:
    """Return the first breached investigation cap, if any.

    Turns and messages belong to the CURRENT live branch population only:
    ACTIVE and PAUSED branches, excluding superseded messages. Reopened
    investigations therefore use the same population here as they do at emit
    and finalization. Wall clock is absolute from immutable
    ``first_started_at``; recent activity never suppresses it.

    The per-investigation dollar check is deliberately included rather than
    left as a separate sweep-only policy. ``investigation_cost_cap_exceeded``
    is synchronous and side-effect free, so this function adds no hidden DB
    or network I/O beyond its aggregate read.
    """
    stamp = now or utc_now()
    investigation_id = str(investigation.id)

    live_branch_ids = select(branch_model.id).where(
        branch_model.investigation_id == investigation_id,
        branch_model.status.in_(_LIVE_BRANCH_STATUSES),
    )
    turn_query = select(
        coalesce(func.sum(branch_model.turn_count), 0),
    ).where(
        branch_model.investigation_id == investigation_id,
        branch_model.status.in_(_LIVE_BRANCH_STATUSES),
    ).scalar_subquery()
    message_query = select(func.count(message_model.id)).where(
        message_model.investigation_id == investigation_id,
        message_model.branch_id.in_(live_branch_ids),
        message_model.superseded_at.is_(None),
    ).scalar_subquery()
    row = (await session.exec(select(turn_query, message_query))).one()
    total_turns = int(row[0] or 0)
    total_messages = int(row[1] or 0)

    clock_start = investigation.first_started_at or investigation.created_at
    if clock_start.tzinfo is None:
        clock_start = clock_start.replace(tzinfo=stamp.tzinfo)
    age_hours = max(0.0, (stamp - clock_start).total_seconds() / 3600.0)

    reason: str | None = None
    if turn_cap > 0 and total_turns >= turn_cap:
        reason = f"investigation_turn_cap:{total_turns}/{turn_cap}"
    elif message_cap > 0 and total_messages >= message_cap:
        reason = f"investigation_message_cap:{total_messages}/{message_cap}"
    else:
        # Deferred import keeps the cap module independent of cost storage
        # assembly and makes the no-I/O predicate usable during worker boot.
        from aila.platform.services.investigation_cost import (  # noqa: PLC0415
            investigation_cost_cap_exceeded,
        )

        if investigation_cost_cap_exceeded(investigation):
            reason = "investigation_cost_budget"
        elif wallclock_hours > 0 and age_hours >= wallclock_hours:
            reason = (
                f"investigation_wall_clock:{age_hours:.1f}h/"
                f"{wallclock_hours:.1f}h"
            )

    return InvestigationCapDecision(
        reason=reason,
        total_turns=total_turns,
        total_messages=total_messages,
        age_hours=age_hours,
    )
