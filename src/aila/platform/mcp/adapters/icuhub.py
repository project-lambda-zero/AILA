"""Typed, secret-safe ICUHUB MCP results for reasoning agents."""
from __future__ import annotations

import json
from typing import Any

from aila.platform.contracts.mcp_payload import PayloadKind
from aila.platform.mcp.icuhub_safety import redact_icuhub_sensitive

from ._shared import obs_key_for, provenance_stamp
from .base import AdapterContext, AdapterResult

__all__ = ["adapt_icuhub"]

_MAX_OBSERVABLE_CHARS = 8 * 1024


def _summary(raw: dict[str, Any], ctx: AdapterContext) -> str:
    tool = f"icuhub.{ctx.tool_name}"
    status = raw.get("status")
    if status in {"pending", "pending_approval", "queued", "running"}:
        action_id = raw.get("action_id")
        suffix = f" action_id={action_id}" if isinstance(action_id, str) else ""
        if status == "pending_approval":
            return f"{tool}: pending_approval -- not completed; operator approval is required.{suffix}"
        return f"{tool}: {status} -- not completed.{suffix}"
    if status == "error" or raw.get("is_error"):
        error = str(raw.get("error") or "ICUHUB operation failed")[:2000]
        return f"{tool}: error -- {error}"
    state = raw.get("state")
    suffix = f", state={state}" if isinstance(state, str) else ""
    return f"{tool}: ready{suffix}"


def adapt_icuhub(raw: dict[str, Any], ctx: AdapterContext) -> AdapterResult:
    """Project ready/error/pending states without persisting credentials."""
    raw = redact_icuhub_sensitive(raw)
    status = raw.get("status")
    if status not in ("ready", "error", "pending", "pending_approval", "queued", "running"):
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
    payload: dict[str, Any] = {
        "text": summary + ("\n\n" + encoded if result is not None else ""),
        "tool": f"icuhub.{ctx.tool_name}",
        "status": raw["status"],
        "data": result,
        "source_provenance": provenance_stamp(ctx),
        "is_error": raw["status"] == "error",
        "pending_approval": raw["status"] == "pending_approval",
    }
    for key in ("error", "error_kind", "action_id", "correlation_id", "state"):
        if key in raw:
            payload[key] = raw[key]
    return AdapterResult(
        payload_kind=PayloadKind.TEXT,
        payload=payload,
        observables_delta={obs_key_for(ctx): observable},
        summary=summary,
    )
