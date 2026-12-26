"""Typed, secret-safe ICUHUB MCP results for reasoning agents."""
from __future__ import annotations

import json
from typing import Any

from aila.platform.contracts.mcp_payload import PayloadKind
from aila.platform.mcp.icuhub_gateway import (
    ICUHUB_NONTERMINAL_STATES,
    ICUHUB_TERMINAL_FAILURE_STATES,
    ICUHUB_TERMINAL_SUCCESS_STATES,
    ICUHUB_UNKNOWN_OUTCOME_STATE,
)
from aila.platform.mcp.icuhub_safety import redact_icuhub_sensitive

from ._shared import obs_key_for, provenance_stamp
from .base import AdapterContext, AdapterResult

__all__ = ["adapt_icuhub"]

_MAX_OBSERVABLE_CHARS = 8 * 1024
_SUPPORTED_STATUSES = (
    ICUHUB_TERMINAL_SUCCESS_STATES
    | ICUHUB_NONTERMINAL_STATES
    | ICUHUB_TERMINAL_FAILURE_STATES
    | {ICUHUB_UNKNOWN_OUTCOME_STATE, "error"}
)


def _summary(raw: dict[str, Any], ctx: AdapterContext) -> str:
    tool = f"icuhub.{ctx.tool_name}"
    status = raw.get("status")
    action_id = raw.get("action_id")
    action_suffix = f" action_id={action_id}" if isinstance(action_id, str) else ""
    if status == "pending_approval":
        return f"{tool}: pending_approval -- not completed; operator approval is required.{action_suffix}"
    if status == "accepted":
        return f"{tool}: accepted -- asynchronous execution accepted; not completed.{action_suffix}"
    if status == "pending":
        return f"{tool}: pending -- submitted or executing; not completed.{action_suffix}"
    if status == "completed":
        return f"{tool}: completed -- write finished successfully.{action_suffix}"
    if status == "no_op":
        return f"{tool}: no_op -- completed without applying a change.{action_suffix}"
    if status == ICUHUB_UNKNOWN_OUTCOME_STATE:
        return (
            f"{tool}: outcome_unknown -- outcome requires reconciliation; "
            f"automatic replay is forbidden.{action_suffix}"
        )
    if status == "error" or status in ICUHUB_TERMINAL_FAILURE_STATES or raw.get("is_error") is True:
        error = str(raw.get("error") or "ICUHUB operation failed")[:2000]
        return f"{tool}: {status} -- {error}{action_suffix}"
    return f"{tool}: ready{action_suffix}"


def adapt_icuhub(raw: dict[str, Any], ctx: AdapterContext) -> AdapterResult:
    """Project canonical completion, progress, failure, and recovery states."""
    raw = redact_icuhub_sensitive(raw)
    status = raw.get("status")
    if status not in _SUPPORTED_STATUSES:
        raw = {
            "status": "error",
            "error": f"ICUHUB returned unsupported result status {status!r}",
            "error_kind": "invalid_response",
            "is_error": True,
        }
    summary = _summary(raw, ctx)
    result = raw.get("result")
    encoded = json.dumps(
        result,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        default=str,
    )
    if len(encoded) > _MAX_OBSERVABLE_CHARS:
        encoded = encoded[:_MAX_OBSERVABLE_CHARS - 32] + "\n[TRUNCATED]"
    observable = summary
    if result is not None:
        observable += "\n" + encoded
    is_error = (
        raw["status"] == "error"
        or raw["status"] in ICUHUB_TERMINAL_FAILURE_STATES
        or raw["status"] == ICUHUB_UNKNOWN_OUTCOME_STATE
        or raw.get("is_error") is True
    )
    payload: dict[str, Any] = {
        "text": summary + ("\n\n" + encoded if result is not None else ""),
        "tool": f"icuhub.{ctx.tool_name}",
        "status": raw["status"],
        "data": result,
        "source_provenance": provenance_stamp(ctx),
        "is_error": is_error,
        "pending_approval": raw["status"] == "pending_approval",
    }
    for key in (
        "error", "error_kind", "action_id", "correlation_id", "state",
        "outcome", "recovery", "automatic_replay",
    ):
        if key in raw:
            payload[key] = raw[key]
    return AdapterResult(
        payload_kind=PayloadKind.TEXT,
        payload=payload,
        observables_delta={obs_key_for(ctx): observable},
        summary=summary,
    )
