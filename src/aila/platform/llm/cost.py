"""Per-run LLM cost tracking via RunMemory (Phase 122).

Accumulates prompt_tokens and completion_tokens per run_id using the
platform's RunMemory key-value store.  Budget enforcement reads the
ceiling from ConfigRegistry at check time (zero caching) and raises
BudgetExceededError when the run's total tokens exceed the limit.

Standalone calls (run_id=None) are recorded under a ``_no_run`` sentinel
and are never budget-checked.

Phase 175 additions (D-02, D-04a, D-05):
  calculate_cost_usd  -- dollar amount from ConfigRegistry operator pricing
  persist_cost_record -- durable LLMCostRecord write (fire-and-forget)
  emit_missing_pricing_notification -- one-time operator warning per model
"""

from __future__ import annotations

import logging
import math
import re
from typing import TYPE_CHECKING

import sqlalchemy.exc

from ..config import DEFAULT_LLM_BUDGET_MAX_TOTAL_TOKENS
from .errors import BudgetExceededError
from .run_memory import RunMemory

if TYPE_CHECKING:
    from ...storage.registry import ConfigRegistry
    from ..contracts.budget import BudgetState

_log = logging.getLogger(__name__)

_KEY_PROMPT = "_cost_prompt_tokens"
_KEY_COMPLETION = "_cost_completion_tokens"
_NO_RUN = "_no_run"

# Per-process dedup for the missing-pricing WARNING log. Silences per-call
# spam once the operator has seen the signal for a given model in this
# worker; the durable NotificationRecord in ``emit_missing_pricing_notification``
# is the persistent audit trail across process restarts. Set is bounded by
# the number of distinct model ids configured on the deployment (small).
_WARNED_MISSING_PRICING: set[str] = set()

# Model-id slug charset: env-var round-trip via ConfigRegistry.get uppercases
# key parts into AILA_{NAMESPACE}_{KEY}; slashes/colons in provider-qualified
# ids ('anthropic/claude-sonnet-4-6', 'openai:gpt-4o') produce env names that
# no shell accepts and no pricing schema registers. Fold every non-word char
# except '.' and '-' to '_' so the resulting key is stable and resolvable on
# both the read path and the missing-price alarm path (issue #38).
_MODEL_SLUG_RX = re.compile(r"[^A-Za-z0-9._-]+")


def _normalize_model_id(model_id: str) -> str:
    """Return an env-var-safe, lowercase slug of ``model_id``.

    Idempotent: sanitized ids round-trip to themselves. Empty or all-punct
    input collapses to ``'unknown'`` so downstream key building never yields
    a trailing-underscore key like ``llm_cost_per_1k_prompt_``.
    """
    slug = _MODEL_SLUG_RX.sub("_", (model_id or "").strip()).strip("_")
    return (slug or "unknown").lower()


class MissingModelPricingError(BudgetExceededError):
    """A cost-enforcing call selected a model without a valid price pair."""


def validate_model_pricing_values(
    model_id: str,
    prompt_price_raw: object,
    completion_price_raw: object,
) -> tuple[float, float]:
    """Validate one normalized dynamic-price pair and return numeric rates.

    Zero is valid and explicitly represents a free model. Missing,
    non-numeric, non-finite, and negative values are configuration failures,
    never silent zero-cost readings.
    """
    slug = _normalize_model_id(model_id)
    prompt_key = f"llm_cost_per_1k_prompt_{slug}"
    completion_key = f"llm_cost_per_1k_completion_{slug}"
    try:
        if prompt_price_raw is None or completion_price_raw is None:
            raise ValueError("missing")
        prompt_price = float(prompt_price_raw)
        completion_price = float(completion_price_raw)
        if (
            not math.isfinite(prompt_price)
            or not math.isfinite(completion_price)
            or prompt_price < 0.0
            or completion_price < 0.0
        ):
            raise ValueError("invalid")
    except (TypeError, ValueError):
        raise MissingModelPricingError(
            f"Model pricing is missing or invalid for {model_id!r}. Configure "
            f"finite non-negative platform/{prompt_key} and "
            f"platform/{completion_key} values (USD per 1k tokens), or disable "
            "platform/llm_require_configured_pricing explicitly for a "
            "non-cost-enforcing deployment.",
        ) from None
    return prompt_price, completion_price


async def _pricing_required(registry: ConfigRegistry) -> bool:
    raw = await registry.get("platform", "llm_require_configured_pricing")
    # An unregistered test/registry double has no schema default. Production
    # always resolves the declared PlatformConfigSchema default (True).
    return bool(raw) if raw is not None else False


async def _read_model_pricing(
    model_id: str,
    registry: ConfigRegistry,
) -> tuple[float, float]:
    slug = _normalize_model_id(model_id)
    try:
        prompt_raw = await registry.get(
            "platform", f"llm_cost_per_1k_prompt_{slug}",
        )
        completion_raw = await registry.get(
            "platform", f"llm_cost_per_1k_completion_{slug}",
        )
    except sqlalchemy.exc.SQLAlchemyError as exc:
        raise MissingModelPricingError(
            f"Model pricing for {model_id!r} could not be read; refusing "
            f"the enforced LLM call: {exc}",
        ) from exc
    return validate_model_pricing_values(model_id, prompt_raw, completion_raw)


async def validate_model_pricing(model_id: str, registry: ConfigRegistry) -> None:
    """Preflight a routed model before any provider request is dispatched."""
    if await _pricing_required(registry):
        await _read_model_pricing(model_id, registry)


class CostTracker:
    """Accumulates per-run token usage and enforces budget ceilings.

    Args:
        run_memory: RunMemory instance for per-run storage.
        registry: ConfigRegistry instance for budget ceiling reads.
    """

    def __init__(self, run_memory: RunMemory, registry: ConfigRegistry) -> None:
        self._mem = run_memory
        self._registry = registry

    # ------------------------------------------------------------------
    # Recording
    # ------------------------------------------------------------------

    def record(self, run_id: str | None, usage: dict[str, int]) -> None:
        """Add token counts from one LLM call to the run's accumulator.

        Args:
            run_id: The run identifier, or None for standalone calls.
            usage: Dict with optional ``prompt_tokens`` and ``completion_tokens``.
        """
        rid = run_id or _NO_RUN
        prompt = usage.get("prompt_tokens", 0)
        completion = usage.get("completion_tokens", 0)

        current_prompt: int = self._mem.get(rid, _KEY_PROMPT, 0)
        current_completion: int = self._mem.get(rid, _KEY_COMPLETION, 0)

        self._mem.put(rid, _KEY_PROMPT, current_prompt + prompt)
        self._mem.put(rid, _KEY_COMPLETION, current_completion + completion)

    # ------------------------------------------------------------------
    # Reading
    # ------------------------------------------------------------------

    def get_usage(self, run_id: str | None) -> dict[str, int]:
        """Return accumulated token counts for a run.

        Args:
            run_id: The run identifier, or None for standalone calls.

        Returns:
            Dict with ``prompt_tokens``, ``completion_tokens``, ``total_tokens``.
        """
        rid = run_id or _NO_RUN
        prompt: int = self._mem.get(rid, _KEY_PROMPT, 0)
        completion: int = self._mem.get(rid, _KEY_COMPLETION, 0)
        return {
            "prompt_tokens": prompt,
            "completion_tokens": completion,
            "total_tokens": prompt + completion,
        }

    # ------------------------------------------------------------------
    # Budget enforcement
    # ------------------------------------------------------------------

    def check_budget(self, run_id: str | None, task_type: str) -> None:
        """Raise BudgetExceededError if the run's token usage exceeds ceiling.

        Skips enforcement for standalone calls (``_no_run``).
        The ceiling is always finite and positive. Routed model pricing is
        validated separately by the client before provider dispatch.

        Args:
            run_id: The run identifier, or None for standalone calls.
            task_type: Used to resolve per-task-type ceiling from config.

        Raises:
            BudgetExceededError: When accumulated total_tokens >= ceiling.
        """
        rid = run_id or _NO_RUN
        if rid == _NO_RUN:
            return

        ceiling = self._resolve_ceiling(task_type)
        usage = self.get_usage(run_id)
        total = usage["total_tokens"]
        if total >= ceiling:
            raise BudgetExceededError(
                f"LLM budget exceeded for run {rid}: "
                f"{total}/{ceiling} tokens used. Partial results preserved."
            )

    async def check_budget_async(
        self, run_id: str | None, task_type: str,
    ) -> None:
        """Async budget check that seeds the in-memory totals from the
        durable ledger (``LLMCostRecord``) before enforcement runs
        (fix §128 / §129).

        Worker restart no longer resets the budget to zero; sibling
        workers see the same total. The sync :meth:`check_budget` keeps
        its old contract for tests + sync callers.

        Ceiling resolution goes through :meth:`_resolve_ceiling_async`
        (native async ``registry.get``) so the LLM hot path never spawns
        the untracked sync psycopg pool that ``get_sync`` opens through
        ``session_scope`` -- that pool is not tracked by
        ``dispose_engine`` and would leak connections under load
        (fix §130).
        """
        rid = run_id or _NO_RUN
        if rid == _NO_RUN:
            return

        await self._mem.ensure_cost_seeded(rid)

        ceiling = await self._resolve_ceiling_async(task_type)
        usage = self.get_usage(run_id)
        total = usage["total_tokens"]
        if total >= ceiling:
            raise BudgetExceededError(
                f"LLM budget exceeded for run {rid}: "
                f"{total}/{ceiling} tokens used. Partial results preserved."
            )

    def _resolve_ceiling(self, task_type: str) -> int:
        """Read budget ceiling from ConfigRegistry.

        Looks up ``llm_budget_max_total_tokens_{task_type}`` in the
        ``platform`` namespace. When that per-task-type key is unset,
        falls back to the declared static key
        ``llm_budget_max_total_tokens_default`` so an operator can set a
        global cap without writing one row per task_type. Missing config uses
        the finite schema default; malformed or non-positive values fail
        closed instead of disabling enforcement.

        Sync twin used by :meth:`check_budget`. The async LLM path uses
        :meth:`_resolve_ceiling_async` so no per-call sync psycopg pool
        is opened on the hot path (fix §130).
        """
        # Use get_sync here (sync method): the async get produced an un-awaited
        # coroutine that was not None and failed conversion, so the budget
        # ceiling silently resolved to 0 -- dead code (issue #38).
        raw = self._registry.get_sync("platform", f"llm_budget_max_total_tokens_{task_type}")
        if raw is None:
            raw = self._registry.get_sync("platform", "llm_budget_max_total_tokens_default")
        return _coerce_ceiling(raw)

    async def _resolve_ceiling_async(self, task_type: str) -> int:
        """Async twin of :meth:`_resolve_ceiling` (fix §130).

        Reads the same platform keys via ``await registry.get(...)`` so
        the ceiling lookup on every LLM call stays on the async DB path.
        The previous sync twin ``get_sync`` fell back to
        ``session_scope()`` (a psycopg engine not tracked by
        ``dispose_engine``); on a cache miss every call opened a fresh
        untracked connection pool and could exhaust ``max_connections``
        under load.
        """
        raw = await self._registry.get(
            "platform", f"llm_budget_max_total_tokens_{task_type}",
        )
        if raw is None:
            raw = await self._registry.get(
                "platform", "llm_budget_max_total_tokens_default",
            )
        return _coerce_ceiling(raw)


def _coerce_ceiling(raw: object | None) -> int:
    """Resolve a finite positive token ceiling or refuse the LLM call."""
    if raw is None:
        return DEFAULT_LLM_BUDGET_MAX_TOTAL_TOKENS
    try:
        ceiling = int(str(raw))
    except (ValueError, TypeError):
        raise BudgetExceededError(
            "LLM token budget is malformed. Configure a positive integer for "
            "platform/llm_budget_max_total_tokens_default or the task-specific "
            "override; non-positive values never disable enforcement.",
        ) from None
    if ceiling <= 0:
        raise BudgetExceededError(
            f"LLM token budget must be positive; got {ceiling}. Configure a "
            "finite positive ceiling instead of using zero as unlimited.",
        )
    return ceiling


# ---------------------------------------------------------------------------
# Phase 175: Dollar calculation + durable persistence + pricing notification
# ---------------------------------------------------------------------------


async def calculate_cost_usd(
    model_id: str,
    prompt_tokens: int,
    completion_tokens: int,
    registry: ConfigRegistry,
) -> tuple[float, bool]:
    """Calculate LLM call cost in USD from operator-configured pricing.

    Looks up ``llm_cost_per_1k_prompt_{model_id}`` and
    ``llm_cost_per_1k_completion_{model_id}`` from ConfigRegistry
    (namespace "platform").  ConfigRegistry.get() is async -- MUST await.

    Args:
        model_id: The model identifier (e.g. "gpt-4o").
        prompt_tokens: Number of prompt/input tokens used.
        completion_tokens: Number of completion/output tokens used.
        registry: ConfigRegistry instance for pricing key lookups.

    Returns:
        Tuple of (cost_usd, pricing_configured). An explicitly configured
        pair of zero prices is valid. Missing or invalid prices return
        (0.0, False) only when enforcement is explicitly disabled; otherwise
        :class:`MissingModelPricingError` is raised before cost accounting.
    """
    required = await _pricing_required(registry)
    try:
        prompt_price, completion_price = await _read_model_pricing(model_id, registry)
    except MissingModelPricingError:
        if required:
            raise
        return (0.0, False)

    cost = (prompt_tokens / 1000.0) * prompt_price + (completion_tokens / 1000.0) * completion_price
    return (cost, True)


def _make_preview(text: str | None, limit: int = 200) -> str | None:
    """Truncate a prompt/response string for the admin interaction log.

    Returns None when the source is None or empty so the column stays NULL
    instead of storing the empty string -- keeps the UI honest about what
    was actually captured.
    """
    if text is None:
        return None
    stripped = text.strip()
    if not stripped:
        return None
    if len(stripped) <= limit:
        return stripped
    return stripped[:limit] + "…"


async def persist_cost_record(
    *,
    run_id: str | None,
    model_id: str,
    task_type: str,
    team_id: str | None,
    prompt_tokens: int,
    completion_tokens: int,
    cost_usd: float,
    pricing_configured: bool | None,
    registry: ConfigRegistry | None = None,
    prompt_preview: str | None = None,
    response_preview: str | None = None,
    duration_ms: int | None = None,
    status: str = "ok",
) -> None:
    """Write a durable LLMCostRecord to PostgreSQL, then trigger budget check.

    Fire-and-forget: DB failures are logged as warnings and never re-raised
    (T-175-03 mitigation -- DB write failure must not block the LLM call).

    After successfully writing the cost record, calls check_monthly_budget for
    the team (Phase 175 / D-03).  The budget check is also fire-and-forget --
    its own exceptions are swallowed inside check_monthly_budget.

    When registry is None (backward-compatible callers), the budget check is
    skipped entirely.

    The row also carries the ambient join keys, prompt stamps, user id and
    ``current_module_id()`` (``_no_module`` outside any module runtime), read
    from the correlation ContextVars at write time.

    Args:
        run_id: Run identifier; defaults to "_no_run" when None. The LLM
            client resolves a call made inside an investigation to that
            investigation's id before it reaches here (#288), so the sentinel
            is left for genuinely global calls.
        model_id: The model identifier used for the call.
        task_type: The task_type routing key (e.g. "scoring").
        team_id: Team identifier for RLS scoping; may be None for admin calls.
        prompt_tokens: Prompt token count from LLM response usage.
        completion_tokens: Completion token count from LLM response usage.
        cost_usd: Dollar cost computed by calculate_cost_usd. It is stored only
            when pricing_configured is True; unpriced and unknown calls store
            zero and are projected as null by the admin interaction log.
        pricing_configured: Pricing truth returned by calculate_cost_usd. True
            includes explicitly configured zero prices, False means unpriced,
            and None means calculation failed so the status is unknown.
        registry: Optional ConfigRegistry for monthly budget ceiling lookups.
            When provided and team_id is not None, triggers check_monthly_budget
            after the cost record is committed.
    """
    try:
        from aila.platform.llm.correlation import (
            current_join_keys,
            current_module_id,
            current_prompt_content_hash,
            current_prompt_version,
            current_user_id,
        )
        from aila.platform.llm.cost_record import LLMCostRecord
        from aila.storage.database import async_session_scope

        _inv, _branch, _turn = current_join_keys()
        _phash = current_prompt_content_hash()
        _pver = current_prompt_version()
        # #124 user attribution: read the user id from the request-scoped
        # ContextVar populated by ``require_user_or_api_key`` (API path)
        # or a caller that opted in via ``user_id_scope`` / ``bind_user_id``.
        # None on worker-triggered writes (agent turns, scheduled reports)
        # -- honest attribution beats fabricating a team_id substitute.
        _uid = current_user_id()
        record = LLMCostRecord(
            run_id=run_id or "_no_run",
            model_id=model_id,
            task_type=task_type or "",
            team_id=team_id,
            user_id=_uid,
            module_id=current_module_id(),
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            cost_usd=cost_usd if pricing_configured is True else 0.0,
            pricing_status=(
                "configured" if pricing_configured is True
                else "unpriced" if pricing_configured is False
                else None
            ),
            prompt_preview=_make_preview(prompt_preview),
            response_preview=_make_preview(response_preview),
            duration_ms=duration_ms,
            status=status or "ok",
            investigation_id=_inv,
            branch_id=_branch,
            turn_number=_turn,
            prompt_content_hash=_phash,
            prompt_version=_pver,
        )

        async with async_session_scope() as session:
            session.add(record)
            # #135: materialize this call's cost onto the owning investigation
            # row in the same transaction, so list views and the per-investigation
            # budget cap read real spend instead of the permanent zero a
            # never-written column reports.
            from aila.platform.services.investigation_cost import (
                accrue_investigation_cost,
            )
            await accrue_investigation_cost(session, record.run_id, record.cost_usd)
            await session.commit()
    except sqlalchemy.exc.SQLAlchemyError:
        _log.warning(
            "persist_cost_record_failed",
            extra={
                "run_id": run_id,
                "model_id": model_id,
                "task_type": task_type,
            },
        )
        return

    # Budget check runs after the successful commit (D-03). It is best-effort:
    # the cost record already committed above, so a leaked exception here must
    # never fail cost recording. check_monthly_budget handles its own errors,
    # but this guard keeps the fire-and-forget contract even if one leaks.
    if team_id is not None and registry is not None:
        from aila.platform.llm.budget_alert import check_monthly_budget
        try:
            await check_monthly_budget(team_id, registry)
        except (
            sqlalchemy.exc.SQLAlchemyError,
            RuntimeError,
            ValueError,
            TypeError,
            OSError,
        ):
            _log.warning(
                "check_monthly_budget_failed",
                extra={"team_id": team_id, "model_id": model_id},
                exc_info=True,
            )


async def emit_missing_pricing_notification(model_id: str) -> None:
    """Emit a one-time operator warning when pricing is not configured for a model.

    Deduplication: uses source_entity_id = "pricing_missing:{model_id}" so
    only one notification is created per model regardless of how many calls
    are made (D-04a). A per-process ``_log.warning`` also fires once per
    model so the missing-pricing signal shows up in the worker log without
    requiring the operator to open the notifications UI (issue #38 -- a
    model with no configured price previously recorded $0.00 silently).

    user_id="__system__" because NotificationRecord.user_id is required and
    non-nullable; no __team__ pattern exists in the codebase (per plan research).

    Failures are swallowed -- missing pricing warning must never block an LLM call.

    Args:
        model_id: The model identifier that is missing pricing config.
    """
    slug = _normalize_model_id(model_id)
    if slug not in _WARNED_MISSING_PRICING:
        _WARNED_MISSING_PRICING.add(slug)
        _log.warning(
            "llm_pricing_missing model_id=%s slug=%s -- "
            "set 'llm_cost_per_1k_prompt_%s' and "
            "'llm_cost_per_1k_completion_%s' in platform config; "
            "cost recording defaults to $0.00 until pricing is configured",
            model_id, slug, slug, slug,
        )
    try:
        from sqlmodel import select

        from aila.storage.database import async_session_scope
        from aila.storage.db_models import NotificationRecord

        source_entity_id = f"pricing_missing:{slug}"

        async with async_session_scope() as session:
            existing = (
                await session.exec(
                    select(NotificationRecord).where(
                        NotificationRecord.source_entity_id == source_entity_id
                    )
                )
            ).first()

            if existing is not None:
                return

            notification = NotificationRecord(
                user_id="__system__",
                title=f"Configure LLM pricing for {model_id}",
                body=(
                    f"No pricing configuration found for model '{model_id}'. "
                    f"LLM calls will record $0.00 cost until pricing is configured. "
                    f"Set 'llm_cost_per_1k_prompt_{slug}' and "
                    f"'llm_cost_per_1k_completion_{slug}' in platform config "
                    f"to enable accurate cost tracking."
                ),
                category="warning",
                source_module="llm_cost",
                source_entity_id=source_entity_id,
            )
            session.add(notification)
            await session.commit()
    except sqlalchemy.exc.SQLAlchemyError:
        _log.warning(
            "emit_missing_pricing_notification_failed",
            extra={"model_id": model_id},
        )


# ---------------------------------------------------------------------------
# Issue #38: cross-check the turn-based BudgetState against the token-based
# LLMCostRecord ledger. Historically the two never met -- BudgetState.turns_used
# tracked reasoning depth and CostTracker/LLMCostRecord tracked spend, and the
# BudgetState.cost_per_turn_usd knob defaulted to 0.0 so estimated_cost_usd
# reported $0.00 forever even when the ledger had a real per-run cost. This
# reconciler is the single wire: read SUM(cost_usd) from the durable ledger
# for the run and hand it to BudgetState.reconcile_actual_cost() so
# estimated_cost_usd and effective_cost_per_turn_usd surface measured spend.
# ---------------------------------------------------------------------------


async def reconcile_budget_state(
    budget_state: BudgetState,
    run_id: str | None,
) -> float | None:
    """Reconcile a :class:`BudgetState` against the durable cost ledger.

    Queries ``LLMCostRecord`` for ``SUM(cost_usd)`` scoped to ``run_id`` and
    calls :meth:`BudgetState.reconcile_actual_cost` with the result. The
    reconciliation is monotonic on the BudgetState side, so a stale or
    partial ledger read cannot lower an in-flight ``record_cost`` total.

    Returns the ledger total in USD when the query succeeds (``0.0`` when the
    run has no cost rows yet), or ``None`` when the run id is missing or the
    lookup failed. Failures are logged at DEBUG and never raised -- a budget
    check MUST never block on the observability ledger.

    Callers that also want a divergence signal can compare the returned total
    against ``budget_state.turns_used * budget_state.config.cost_per_turn_usd``
    once the reconciler returns.
    """
    rid = run_id or _NO_RUN
    if rid == _NO_RUN:
        return None

    try:
        from sqlalchemy import select as _select
        from sqlalchemy.sql import func as _func

        from aila.platform.llm.cost_record import LLMCostRecord
        from aila.storage.database import async_session_scope

        async with async_session_scope() as session:
            row = (
                await session.execute(
                    _select(
                        _func.coalesce(_func.sum(LLMCostRecord.cost_usd), 0.0),
                    ).where(LLMCostRecord.run_id == rid)
                )
            ).first()
    except (sqlalchemy.exc.SQLAlchemyError, OSError, RuntimeError) as exc:
        _log.debug(
            "reconcile_budget_state.ledger_read_failed run_id=%s exc=%s",
            rid, exc,
        )
        return None

    ledger_total = float((row[0] if row is not None else 0.0) or 0.0)
    budget_state.reconcile_actual_cost(ledger_total)
    return ledger_total
