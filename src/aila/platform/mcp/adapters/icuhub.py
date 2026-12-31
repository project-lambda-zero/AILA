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


_COVERAGE_FIELDS = (
    "complete",
    "reason",
    "vendor_calls",
    "vendor_returned",
    "records",
    "invalid_records",
    "unplaceable_records",
    "time_field",
    "manager_timezone",
    "derived_by",
)


def _dlp_projection(result: object) -> tuple[str, dict[str, Any]] | None:
    """Build a bounded, valid projection for ICUHUB's derived DLP results."""
    if not isinstance(result, dict):
        return None
    kind = result.get("kind")
    coverage = result.get("coverage")
    page = result.get("page")
    query_plan = result.get("query_plan")
    is_summary = kind == "icuhub.forcepoint.incident_summary.v1"
    is_incident_page = isinstance(coverage, dict) and isinstance(page, dict)
    if not (is_summary or is_incident_page):
        return None

    projection: dict[str, Any] = {}
    summary_parts: list[str] = []
    effective_start = result.get("effective_start")
    effective_end = result.get("effective_end")
    timezone = result.get("timezone")
    manager_timezone = result.get("manager_timezone")
    query_hash = result.get("query_hash")
    if isinstance(query_plan, dict):
        effective_start = query_plan.get("effective_start", effective_start)
        effective_end = query_plan.get("effective_end", effective_end)
        timezone = query_plan.get("timezone", timezone)
        manager_timezone = query_plan.get("manager_timezone", manager_timezone)
        query_hash = query_plan.get("query_hash", query_hash)
    for key, value in (
        ("kind", kind),
        ("effective_start", effective_start),
        ("effective_end", effective_end),
        ("timezone", timezone),
        ("manager_timezone", manager_timezone),
        ("query_hash", query_hash),
        ("snapshot_id", result.get("snapshot_id")),
        ("expires_at", result.get("expires_at")),
        ("generated_at", result.get("generated_at")),
    ):
        if value is not None:
            projection[key] = value
    if effective_start is not None or effective_end is not None:
        summary_parts.append(f"range=[{effective_start},{effective_end})")
    if manager_timezone is not None:
        summary_parts.append(f"manager_timezone={manager_timezone}")

    if isinstance(coverage, dict):
        coverage_projection = {
            key: coverage[key] for key in _COVERAGE_FIELDS if key in coverage
        }
        projection["coverage"] = coverage_projection
        for key in ("complete", "reason", "records"):
            if key in coverage:
                summary_parts.append(f"coverage.{key}={coverage[key]}")
    if is_summary:
        if "total" in result:
            projection["total"] = result["total"]
            summary_parts.append(f"total={result['total']}")
        groups = result.get("groups")
        if isinstance(groups, dict):
            compact_groups: dict[str, Any] = {}
            groups_truncated = len(groups) > 10
            for name, group in list(groups.items())[:10]:
                if not isinstance(group, dict):
                    continue
                buckets = group.get("buckets")
                compact_group: dict[str, Any] = {}
                if isinstance(buckets, list):
                    compact_group["buckets"] = [
                        {
                            key: bucket[key]
                            for key in ("label", "count")
                            if key in bucket
                        }
                        for bucket in buckets[:10]
                        if isinstance(bucket, dict)
                    ]
                    groups_truncated = groups_truncated or len(buckets) > 10
                if "other_count" in group:
                    compact_group["other_count"] = group["other_count"]
                compact_groups[name] = compact_group
            projection["groups"] = compact_groups
            if groups_truncated:
                projection["groups_truncated"] = True
    else:
        if not isinstance(page, dict):
            return None
        incidents = result.get("incidents")
        if isinstance(incidents, list):
            projection["returned_count"] = len(incidents)
            summary_parts.append(f"returned={len(incidents)}")
        page_projection = {
            key: page[key]
            for key in ("offset", "limit", "total", "next_offset")
            if key in page
        }
        projection["page"] = page_projection
        for key in ("offset", "limit", "total", "next_offset"):
            if key in page:
                summary_parts.append(f"{key}={page[key]}")
    return "; ".join(summary_parts), projection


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
    dlp = _dlp_projection(result)
    if dlp is not None:
        detail, projection = dlp
        if detail:
            summary += " -- " + detail
        encoded = json.dumps(
            projection,
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
            default=str,
        )
        if len(encoded) > _MAX_OBSERVABLE_CHARS:
            projection.pop("groups", None)
            projection["projection_truncated"] = True
            encoded = json.dumps(projection, sort_keys=True, separators=(",", ":"), default=str)
        if len(encoded) > _MAX_OBSERVABLE_CHARS:
            encoded = json.dumps({
                "projection_truncated": True,
                "snapshot_id": projection.get("snapshot_id"),
            })
    else:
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
