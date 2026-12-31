"""Canonical ICUHUB action-state contract at the agent boundary."""
from __future__ import annotations

import json
from typing import Any

import pytest

from aila.platform.mcp.adapters.base import AdapterContext
from aila.platform.mcp.adapters.icuhub import adapt_icuhub
from aila.platform.mcp.icuhub_gateway import _normalize_tool_result

pytestmark = pytest.mark.asyncio


def _write_spec() -> dict[str, Any]:
    return {
        "name": "connection.block",
        "inputSchema": {"type": "object"},
        "annotations": {"readOnlyHint": False, "destructiveHint": True},
    }


def _read_status_spec(name: str, output_schema: dict[str, Any]) -> dict[str, Any]:
    return {
        "name": name,
        "inputSchema": {"type": "object"},
        "outputSchema": output_schema,
        "annotations": {"readOnlyHint": True, "destructiveHint": False},
    }


def _status_record(state: str, suffix: str = "1") -> dict[str, Any]:
    return {
        "id": f"action-{suffix}",
        "connection_id": "connection-1",
        "action": "block_connection",
        "state": state,
        "classification": "destructive",
        "decision": "allow",
        "args_digest": "sha256:public-digest",
        "result": {"historical": state},
        "error_class": "vendor_failure" if state == "failed" else None,
        "correlation_id": f"correlation-{suffix}",
        "created_at": "2026-12-24T00:00:00Z",
        "updated_at": "2026-12-24T00:01:00Z",
        "plan": {
            "target_ref": "connection:production",
            "diff": {"blocked": {"before": False, "after": True}},
            "preconditions": {"revision": "7"},
            "plan_hash": "public-plan-hash",
            "changed": True,
        },
    }


def _status_record_schema() -> dict[str, Any]:
    return {
        "type": "object",
        "required": ["id", "state", "result", "created_at", "updated_at", "plan"],
        "properties": {
            "id": {"type": "string"},
            "state": {"type": "string"},
            "result": {"type": ["object", "null"]},
            "created_at": {"type": "string"},
            "updated_at": {"type": "string"},
            "plan": {"type": ["object", "null"]},
        },
    }


def _context(tool_name: str = "connection.block") -> AdapterContext:
    return AdapterContext(
        mcp_server_id="icuhub",
        tool_name=tool_name,
        investigation_id="investigation-1",
        branch_id="branch-1",
        call_id="call-1",
    )


@pytest.mark.parametrize(
    ("upstream_state", "canonical_state", "success", "is_error", "pending_approval"),
    [
        ("submitted", "pending", False, False, False),
        ("accepted_async", "accepted", False, False, False),
        ("pending_approval", "pending_approval", False, False, True),
        ("succeeded", "completed", True, False, False),
        ("no_op", "no_op", True, False, False),
        ("failed", "failed", False, True, False),
        ("cancelled", "cancelled", False, True, False),
        ("outcome_unknown", "outcome_unknown", False, True, False),
    ],
)
async def test_gateway_and_adapter_preserve_action_semantics(
    upstream_state: str,
    canonical_state: str,
    success: bool,
    is_error: bool,
    pending_approval: bool,
) -> None:
    normalized = await _normalize_tool_result(
        {
            "_mcp_structured": {
                "state": upstream_state,
                "action_id": "action-1",
                "correlation_id": "correlation-1",
                "result": {"public": "bounded"},
            },
        },
        _write_spec(),
    )

    assert normalized["status"] == canonical_state
    assert normalized["state"] == canonical_state
    assert normalized["is_error"] is is_error
    assert normalized["pending_approval"] is pending_approval
    assert (canonical_state in {"completed", "no_op"}) is success
    assert normalized["action_id"] == "action-1"
    assert normalized["result"] == {"public": "bounded"}

    adapted = adapt_icuhub(normalized, _context())
    assert adapted.payload["status"] == canonical_state
    assert adapted.payload["is_error"] is is_error
    assert adapted.payload["pending_approval"] is pending_approval
    assert adapted.payload["data"] == {"public": "bounded"}
    if canonical_state in {"pending", "accepted", "pending_approval"}:
        assert "not completed" in adapted.summary
        assert success is False
    if canonical_state == "outcome_unknown":
        assert normalized["outcome"] == "unknown"
        assert normalized["recovery"] == "reconcile"
        assert normalized["automatic_replay"] is False
        assert adapted.payload["automatic_replay"] is False
        assert "reconciliation" in adapted.summary


async def test_accepted_async_cannot_be_promoted_by_contradictory_completion() -> None:
    result = await _normalize_tool_result(
        {
            "status": "completed",
            "_mcp_structured": {"state": "accepted_async", "action_id": "action-async"},
        },
        _write_spec(),
    )

    assert result["status"] == "accepted"
    assert result["is_error"] is False
    assert result["pending_approval"] is False


async def test_transport_error_preserves_explicit_ambiguous_recovery() -> None:
    result = await _normalize_tool_result(
        {
            "status": "error",
            "_mcp_structured": {
                "state": "outcome_unknown",
                "action_id": "action-unknown",
                "result": {"vendor_ref": "public-reference"},
            },
        },
        _write_spec(),
    )

    assert result["status"] == "outcome_unknown"
    assert result["is_error"] is True
    assert result["outcome"] == "unknown"
    assert result["recovery"] == "reconcile"
    assert result["automatic_replay"] is False
    assert result["result"] == {"vendor_ref": "public-reference"}


@pytest.mark.parametrize("historical_state", ["failed", "pending"])
async def test_get_action_status_preserves_complete_historical_record(
    historical_state: str,
) -> None:
    record = _status_record(historical_state)
    spec = _read_status_spec("connection.get_action_status", _status_record_schema())

    normalized = await _normalize_tool_result(
        {"status": "ready", "_mcp_structured": record},
        spec,
    )

    assert normalized["status"] == "ready"
    assert normalized["state"] == "ready"
    assert normalized["is_error"] is False
    assert normalized["pending_approval"] is False
    assert normalized["result"] == record
    assert normalized["result"]["state"] == historical_state
    assert normalized["result"]["plan"]["plan_hash"] == "public-plan-hash"
    assert normalized["result"]["created_at"] == "2026-12-24T00:00:00Z"

    adapted = adapt_icuhub(normalized, _context("connection.get_action_status"))
    assert adapted.payload["status"] == "ready"
    assert adapted.payload["is_error"] is False
    assert adapted.payload["pending_approval"] is False
    assert adapted.payload["data"] == record
    assert adapted.summary.startswith("icuhub.connection.get_action_status: ready")


async def test_list_action_statuses_preserves_failed_and_pending_records() -> None:
    records = [_status_record("failed", "failed"), _status_record("pending", "pending")]
    structured = {"actions": records}
    spec = _read_status_spec(
        "connection.list_action_statuses",
        {
            "type": "object",
            "required": ["actions"],
            "properties": {
                "actions": {"type": "array", "items": _status_record_schema()},
            },
        },
    )

    normalized = await _normalize_tool_result({"_mcp_structured": structured}, spec)

    assert normalized["status"] == "ready"
    assert normalized["is_error"] is False
    assert normalized["pending_approval"] is False
    assert normalized["result"] == structured
    assert [item["state"] for item in normalized["result"]["actions"]] == ["failed", "pending"]
    assert normalized["result"]["actions"][0]["plan"]["preconditions"] == {"revision": "7"}
    assert normalized["result"]["actions"][1]["updated_at"] == "2026-12-24T00:01:00Z"

    adapted = adapt_icuhub(normalized, _context("connection.list_action_statuses"))
    assert adapted.payload["status"] == "ready"
    assert adapted.payload["is_error"] is False
    assert adapted.payload["data"] == structured


async def test_dlp_investigation_projects_resolved_range_coverage_and_next_page() -> None:
    result = {
        "kind": "icuhub.forcepoint.incident_investigation.v1",
        "query_plan": {
            "effective_start": "2026-12-30T00:00:00Z",
            "effective_end": "2026-12-31T00:00:00Z",
            "timezone": "America/New_York",
            "manager_timezone": "America/New_York",
            "query_hash": "query-hash",
            "vendor_window": {
                "from_date": "29/12/2026 18:59:59",
                "to_date": "30/12/2026 19:00:00",
            },
        },
        "coverage": {
            "complete": False,
            "reason": "query_cap_exhausted",
            "vendor_calls": 32,
            "vendor_returned": 50002,
            "records": 50000,
            "invalid_records": 2,
            "unplaceable_records": 0,
            "time_field": "incident_time",
            "manager_timezone": "America/New_York",
            "derived_by": "icuhub",
        },
        "snapshot_id": "snapshot-1",
        "expires_at": "2026-12-30T13:00:00Z",
        "incidents": [{"id": "1", "details": "full typed incident remains in data"}],
        "page": {"offset": 0, "limit": 1, "total": 50000, "next_offset": 1},
    }

    adapted = adapt_icuhub({"status": "ready", "result": result}, _context("dlp.investigate"))

    assert adapted.payload["data"] == result
    assert "2026-12-30T00:00:00Z" in adapted.summary
    assert "coverage.complete=False" in adapted.summary
    assert "returned=1" in adapted.summary
    assert "next_offset=1" in adapted.summary
    observable = next(iter(adapted.observables_delta.values()))
    projected = json.loads(observable.split("\n", 1)[1])
    assert projected["returned_count"] == 1
    assert projected["coverage"]["records"] == 50000
    assert projected["coverage"]["invalid_records"] == 2
    assert projected["expires_at"] == "2026-12-30T13:00:00Z"
    assert projected["query_hash"] == "query-hash"
    assert projected["page"] == {"offset": 0, "limit": 1, "total": 50000, "next_offset": 1}
    assert "incidents" not in projected
    assert "full typed incident remains in data" not in observable


async def test_dlp_summary_and_page_remain_compact_valid_json() -> None:
    summary_result = {
        "kind": "icuhub.forcepoint.incident_summary.v1",
        "query_plan": {
            "effective_start": "2026-12-01T00:00:00Z",
            "effective_end": "2026-12-02T00:00:00Z",
            "timezone": "UTC",
            "manager_timezone": "UTC",
        },
        "total": 2,
        "generated_at": "2026-12-30T12:30:00Z",
        "groups": {
            "severity": {
                "buckets": [{"label": "high", "count": 2}],
                "other_count": 0,
            },
        },
        "coverage": {"complete": True, "reason": None, "records": 2},
        "snapshot_id": "snapshot-summary",
        "expires_at": "2026-12-30T13:00:00Z",
        "query_hash": "query-hash",
    }
    summary = adapt_icuhub({"status": "ready", "result": summary_result}, _context("dlp.summary"))
    assert "total=2" in summary.summary
    assert "snapshot-summary" in summary.payload["text"]
    summary_projection = json.loads(summary.payload["text"].split("\n\n", 1)[1])
    assert summary_projection["groups"] == {
        "severity": {"buckets": [{"label": "high", "count": 2}], "other_count": 0}
    }
    assert summary_projection["generated_at"] == "2026-12-30T12:30:00Z"

    page_result = {
        "kind": "icuhub.forcepoint.incident_page.v1",
        "snapshot_id": "snapshot-page",
        "expires_at": "2026-12-30T13:00:00Z",
        "coverage": {"complete": True, "reason": None, "records": 2},
        "incidents": [{"id": "2"}],
        "page": {"offset": 1, "limit": 1, "total": 2, "next_offset": None},
    }
    page = adapt_icuhub({"status": "ready", "result": page_result}, _context("dlp.page"))
    page_projection = json.loads(page.payload["text"].split("\n\n", 1)[1])
    assert page_projection["snapshot_id"] == "snapshot-page"
    assert page_projection["page"]["next_offset"] is None
    assert page_projection["page"]["total"] == 2
    assert page_projection["coverage"]["complete"] is True
