"""Platform live-cost aggregation and enforcement for investigations.

LLM records are summed by ``run_id`` while all three durable streams (LLM,
MCP, and fuzz infrastructure) are materialized onto the investigation row.
``cost_actual_usd`` is the canonical total used by the synchronous budget
predicate; stream columns remain available for operator telemetry.
"""
from __future__ import annotations

import logging
import math
from typing import Any, Literal

from sqlalchemy import func as sa_func
from sqlalchemy import update as sa_update
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import select

from aila.platform.contracts.investigation_base import InvestigationRecordBase
from aila.platform.llm.cost_record import LLMCostRecord

_log = logging.getLogger(__name__)

InvestigationCostStream = Literal["llm_tokens", "mcp_calls", "fuzz_infra"]

__all__ = [
    "InvestigationCostStream",
    "accrue_investigation_cost",
    "accrue_mcp_call_cost",
    "compute_live_investigation_cost",
    "investigation_cost_cap_exceeded",
    "replace_investigation_cost_stream",
    "sum_run_cost_usd",
]


async def sum_run_cost_usd(
    session: Any, *, run_id: str, team_id: str | None = None,
) -> float:
    """Strict sum of recorded LLM cost for ``run_id``, optionally team-scoped.

    Propagates every query error: budget enforcement must not treat a failed
    read as zero spend. Pass ``team_id`` wherever the caller owns a team so
    rows written under another tenant never count against this run.
    """
    stmt = select(
        sa_func.coalesce(sa_func.sum(LLMCostRecord.cost_usd), 0.0),
    ).where(LLMCostRecord.run_id == run_id)
    if team_id is not None:
        stmt = stmt.where(LLMCostRecord.team_id == team_id)
    return float((await session.exec(stmt)).one())


def _investigation_models() -> tuple[type, ...]:
    return tuple(
        model
        for model in InvestigationRecordBase.__subclasses__()
        if getattr(model, "__tablename__", None)
    )


async def _find_investigation_cost_row(
    session: Any,
    investigation_id: str,
) -> InvestigationRecordBase | None:
    for model in _investigation_models():
        row = (await session.exec(
            select(model).where(model.id == investigation_id),
        )).first()
        if row is not None:
            return row
    return None


def _stream_column(model: type, stream: InvestigationCostStream) -> Any:
    if stream == "llm_tokens":
        return model.llm_tokens_cost_usd
    if stream == "mcp_calls":
        return model.mcp_calls_cost_usd
    if stream == "fuzz_infra":
        return model.fuzz_infra_cost_usd
    raise ValueError(f"Unknown investigation cost stream: {stream!r}")


def _validated_cost(cost_usd: float) -> float:
    try:
        value = float(cost_usd)
    except (TypeError, ValueError):
        raise ValueError("Investigation cost must be numeric") from None
    if not math.isfinite(value) or value < 0.0:
        raise ValueError("Investigation cost must be finite and non-negative")
    return value


def investigation_cost_cap_exceeded(
    investigation: InvestigationRecordBase,
) -> bool:
    """Return whether a freshly loaded row must stop on its dollar cap.

    This predicate is synchronous and performs no I/O so the per-turn loop,
    emit path, and recovery sweeps can share one immediate decision. Invalid
    persisted budget/spend values fail closed rather than becoming unlimited.
    """
    try:
        budget = float(investigation.cost_budget_usd)
        actual = float(investigation.cost_actual_usd)
    except (AttributeError, TypeError, ValueError):
        return True
    if not math.isfinite(budget) or budget <= 0.0:
        return True
    if not math.isfinite(actual) or actual < 0.0:
        return True
    return actual >= budget


async def compute_live_investigation_cost(
    uow: Any, investigation_id: str,
) -> float:
    """Return the best-known all-stream dollar total for an investigation.

    The LLM ledger remains authoritative for just-inserted token spend. Stored
    stream columns add MCP/fuzz charges and preserve LLM accruals if an older
    ledger row is unavailable. The maximum of the canonical total and the
    reconstructed stream total prevents either read path from erasing spend.

    Best-effort for operator gauges: query failures return 0.0 as before.
    Budget enforcement uses :func:`investigation_cost_cap_exceeded` on a fresh
    row and therefore never converts a database read failure into permission
    to run another turn.
    """
    try:
        llm_total = await sum_run_cost_usd(uow.session, run_id=investigation_id)
        row = await _find_investigation_cost_row(uow.session, investigation_id)
        if row is None:
            return llm_total
        non_llm = float(row.mcp_calls_cost_usd) + float(row.fuzz_infra_cost_usd)
        reconstructed = max(llm_total, float(row.llm_tokens_cost_usd)) + non_llm
        return max(float(row.cost_actual_usd), reconstructed)
    except (
        SQLAlchemyError,
        OSError,
        RuntimeError,
        AttributeError,
        ImportError,
        TypeError,
        ValueError,
    ) as exc:
        _log.warning(
            "compute_live_investigation_cost failed reason=%s", exc,
        )
        return 0.0


async def accrue_investigation_cost(
    session: Any,
    run_id: str,
    cost_usd: float,
    *,
    stream: InvestigationCostStream = "llm_tokens",
) -> None:
    """Atomically add one charge to its stream and the canonical total.

    Runs in the caller's transaction so the source event and materialized cost
    commit together. The default preserves the existing LLM call-site contract;
    MCP and fuzz producers name their streams explicitly.
    """
    value = _validated_cost(cost_usd)
    if not run_id or run_id == "_no_run" or value == 0.0:
        return
    for model in _investigation_models():
        stream_column = _stream_column(model, stream)
        await session.exec(  # type: ignore[call-overload]
            sa_update(model)
            .where(model.id == run_id)
            .values({
                model.cost_actual_usd: model.cost_actual_usd + value,
                stream_column: stream_column + value,
            }),
        )


async def replace_investigation_cost_stream(
    session: Any,
    run_id: str,
    stream: InvestigationCostStream,
    total_usd: float,
) -> None:
    """Replace an independently recomputed stream without double-counting it.

    Fuzz campaigns already persist their start/stop timestamps, so their
    complete stream total can be recomputed after each status/telemetry write.
    The canonical total moves only by the difference from the previous stream
    value. Repeated publication of the same total is therefore idempotent.
    """
    value = _validated_cost(total_usd)
    if not run_id or run_id == "_no_run":
        return
    for model in _investigation_models():
        stream_column = _stream_column(model, stream)
        await session.exec(  # type: ignore[call-overload]
            sa_update(model)
            .where(model.id == run_id)
            .values({
                model.cost_actual_usd: (
                    model.cost_actual_usd - stream_column + value
                ),
                stream_column: value,
            }),
        )


async def accrue_mcp_call_cost(
    session: Any,
    investigation_id: str | None,
    registry: Any,
) -> None:
    """Materialize the configured price of one completed MCP call.

    Call from the MCP call-log writer inside the same session as the log row.
    An invalid configured rate raises and fails the write; it never silently
    converts an investigation charge into zero dollars.
    """
    if not investigation_id or investigation_id == "_no_run":
        return
    raw = await registry.get("platform", "mcp_cost_per_call_usd")
    rate = _validated_cost(0.0 if raw is None else raw)
    await accrue_investigation_cost(
        session,
        investigation_id,
        rate,
        stream="mcp_calls",
    )
