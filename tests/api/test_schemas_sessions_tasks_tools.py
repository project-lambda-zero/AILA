"""Schema-level unit tests for sessions, tasks, and tools schemas -- Phase 79 FILE-22/23/24.

Tests validate:
- SessionMessageResponse.role Literal["user","assistant"] constraint
- SessionCreateRequest/SessionMessageRequest field defaults and validation
- TaskResponse.status Literal 7-value constraint
- TaskSubmitResponse.status Literal["submitted"] default
- ScanSubmissionRequest field validation and AnalyzePayload alignment
- ToolDetailResponse.inputs JSON schema round-trip
- extra="forbid" inherited from APIModel on all schemas
"""
from __future__ import annotations

from datetime import UTC, datetime

import pytest
from pydantic import ValidationError

from aila.api.schemas.sessions import (
    LayoutAction,
    LayoutContext,
    SessionCreateRequest,
    SessionMessageRequest,
    SessionMessageResponse,
    SessionResponse,
)
from aila.api.schemas.tasks import (
    ScanSubmissionRequest,
    TaskResponse,
    TaskSubmitResponse,
)
from aila.api.schemas.tools import (
    ToolDetailResponse,
    ToolInvokeRequest,
    ToolInvokeResponse,
    ToolSummaryResponse,
)

NOW = datetime.now(UTC)


# ---------------------------------------------------------------------------
# SessionMessageResponse -- role Literal (FILE-22)
# ---------------------------------------------------------------------------


class TestSessionMessageResponseRole:
    """SessionMessageResponse.role must be Literal['user','assistant']."""

    @pytest.mark.parametrize("role", ["user", "assistant"])
    def test_valid_roles_accepted(self, role: str) -> None:
        """Both valid message roles are accepted."""
        msg = SessionMessageResponse(
            message_id="m1",
            role=role,
            content="hello",
            created_at=NOW,
        )
        assert msg.role == role

    @pytest.mark.parametrize("bad_role", ["system", "bot", "admin", "tool", ""])
    def test_invalid_roles_rejected(self, bad_role: str) -> None:
        """Invalid role values are rejected with ValidationError."""
        with pytest.raises(ValidationError):
            SessionMessageResponse(
                message_id="m1",
                role=bad_role,
                content="hello",
                created_at=NOW,
            )


    def test_extra_fields_rejected(self) -> None:
        """extra='forbid' inherited from APIModel rejects unknown fields."""
        with pytest.raises(ValidationError, match="extra_forbidden"):
            SessionMessageResponse(
                message_id="m1",
                role="user",
                content="hello",
                created_at=NOW,
                unknown_field="x",
            )


# ---------------------------------------------------------------------------
# SessionCreateRequest / SessionMessageRequest (FILE-22)
# ---------------------------------------------------------------------------


class TestSessionCreateRequest:
    """SessionCreateRequest field validation."""


    def test_extra_fields_rejected(self) -> None:
        """extra='forbid' rejects unknown fields."""
        with pytest.raises(ValidationError, match="extra_forbidden"):
            SessionCreateRequest(title="ok", secret="nope")


class TestSessionMessageRequest:
    """SessionMessageRequest field validation."""

    def test_valid_content(self) -> None:
        """Non-empty content is accepted."""
        req = SessionMessageRequest(content="hello")
        assert req.content == "hello"
        assert req.layout_context is None

    def test_empty_content_rejected(self) -> None:
        """Empty content string is rejected (min_length=1)."""
        with pytest.raises(ValidationError, match="String should have at least 1 character"):
            SessionMessageRequest(content="")

    def test_missing_content_rejected(self) -> None:
        """Missing content field is rejected."""
        with pytest.raises(ValidationError):
            SessionMessageRequest()


class TestLayoutContracts:
    """Layout request/directive shape, bounds, and action requirements."""

    @staticmethod
    def context_payload() -> dict[str, object]:
        return {
            "workstream_id": "workstream-vr",
            "module_id": "vr",
            "active_pane_id": "pane-main",
            "panes": [{
                "id": "pane-main",
                "kind": "page",
                "title": "Investigation",
                "module_id": "vr",
                "registry_key": "vr:xray",
                "section": "overview",
                "investigation_id": "investigation-1",
                "branch_id": "branch-1",
                "pinned": True,
            }],
        }

    @staticmethod
    def page_payload() -> dict[str, object]:
        return {
            "kind": "page",
            "title": "Targets",
            "module_id": "vr",
            "registry_key": "vr:targets",
        }

    def test_request_accepts_complete_optional_layout_context(self) -> None:
        req = SessionMessageRequest(
            content="show this investigation",
            layout_context=self.context_payload(),
        )
        assert req.layout_context is not None
        assert req.layout_context.workstream_id == "workstream-vr"
        assert req.layout_context.active_pane_id == "pane-main"
        assert req.layout_context.panes[0].branch_id == "branch-1"
        assert req.layout_context.panes[0].pinned is True

    def test_layout_context_round_trips_through_public_schema(self) -> None:
        context = LayoutContext.model_validate(self.context_payload())
        assert context.model_dump(mode="json") == self.context_payload()

    def test_layout_context_pane_count_is_bounded(self) -> None:
        payload = self.context_payload()
        payload["panes"] = [{
            "id": f"pane-{index}",
            "kind": "orchestrator",
            "title": "Pane",
            "module_id": "vr",
            "pinned": False,
        } for index in range(65)]
        with pytest.raises(ValidationError):
            LayoutContext.model_validate(payload)

    @pytest.mark.parametrize("action", ["open", "split"])
    def test_open_and_split_require_pane(self, action: str) -> None:
        with pytest.raises(ValidationError, match="requires pane"):
            LayoutAction(id="directive-1", action=action)

    @pytest.mark.parametrize("action", ["focus", "close"])
    def test_focus_and_close_require_pane_id(self, action: str) -> None:
        with pytest.raises(ValidationError, match="requires pane_id"):
            LayoutAction(id="directive-1", action=action)

    @pytest.mark.parametrize("pane_ids", [None, []])
    def test_arrange_requires_nonempty_pane_ids(self, pane_ids: list[str] | None) -> None:
        with pytest.raises(ValidationError, match="nonempty pane_ids"):
            LayoutAction(id="directive-1", action="arrange", pane_ids=pane_ids)

    def test_arrange_requires_unique_pane_ids(self) -> None:
        with pytest.raises(ValidationError, match="unique pane_ids"):
            LayoutAction(
                id="directive-1",
                action="arrange",
                pane_ids=["pane-main", "pane-main"],
            )

    def test_arrange_pane_id_count_is_bounded(self) -> None:
        with pytest.raises(ValidationError):
            LayoutAction(
                id="directive-1",
                action="arrange",
                pane_ids=[f"pane-{index}" for index in range(65)],
            )

    def test_arrange_accepts_full_visible_pane_order(self) -> None:
        action = LayoutAction(
            id="directive-1",
            action="arrange",
            pane_ids=["pane-targets", "pane-main"],
        )
        assert action.pane_ids == ["pane-targets", "pane-main"]

    def test_split_carries_source_pane_id(self) -> None:
        action = LayoutAction(
            id="directive-1",
            action="split",
            pane_id="pane-main",
            pane=self.page_payload(),
        )
        assert action.pane_id == "pane-main"

    def test_pane_ids_are_only_valid_for_arrange(self) -> None:
        with pytest.raises(ValidationError, match="only valid for arrange"):
            LayoutAction(
                id="directive-1",
                action="focus",
                pane_id="pane-main",
                pane_ids=["pane-main"],
            )

    @pytest.mark.parametrize("action", ["navigate", "open_url", "execute"])
    def test_unknown_action_types_are_rejected(self, action: str) -> None:
        with pytest.raises(ValidationError):
            LayoutAction(id="directive-1", action=action)

    @pytest.mark.parametrize(
        "registry_key",
        ["https://example.invalid", "javascript:alert(1)", "vr/targets", "vr:targets?x=1"],
    )
    def test_unsafe_registry_key_shapes_are_rejected(self, registry_key: str) -> None:
        pane = {**self.page_payload(), "registry_key": registry_key}
        with pytest.raises(ValidationError):
            LayoutAction(id="directive-1", action="open", pane=pane)

    @pytest.mark.parametrize("registry_key", ["xray", "vr:targets", "wizard:intake"])
    def test_safe_registry_key_shapes_are_accepted(self, registry_key: str) -> None:
        pane = {**self.page_payload(), "registry_key": registry_key}
        action = LayoutAction(id="directive-1", action="open", pane=pane)
        assert action.pane is not None
        assert action.pane.registry_key == registry_key

    def test_directive_field_lengths_are_bounded(self) -> None:
        with pytest.raises(ValidationError):
            LayoutAction(
                id="x" * 129,
                action="arrange",
                pane_ids=["pane-main"],
            )
        with pytest.raises(ValidationError):
            LayoutAction(
                id="directive-1",
                action="open",
                pane={**self.page_payload(), "title": "x" * 201},
            )

    def test_arbitrary_execution_fields_are_rejected(self) -> None:
        with pytest.raises(ValidationError, match="extra_forbidden"):
            LayoutAction(
                id="directive-1",
                action="focus",
                pane_id="pane-main",
                url="https://example.invalid",
            )


class TestSessionResponse:
    """SessionResponse required fields."""


    def test_missing_field_rejected(self) -> None:
        """Missing required field raises ValidationError."""
        with pytest.raises(ValidationError):
            SessionResponse(session_id="s1", user_id="u1", title="Test")


# ---------------------------------------------------------------------------
# TaskResponse -- status Literal (FILE-23)
# ---------------------------------------------------------------------------


TASK_KWARGS = {
    "task_id": "t1",
    "track": "vulnerability",
    "user_id": "u1",
    "group_id": "admin",
    "fn_path": "aila.platform.runtime.handle",
    "fn_module": "vulnerability",
    "created_at": NOW,
    "has_checkpoint": False,
}


class TestTaskResponseStatus:
    """TaskResponse.status Literal 7-value constraint."""

    @pytest.mark.parametrize(
        "status",
        ["queued", "waiting", "running", "paused", "done", "failed", "cancelled"],
    )
    def test_valid_statuses_accepted(self, status: str) -> None:
        """All 7 valid lifecycle statuses are accepted."""
        resp = TaskResponse(status=status, **TASK_KWARGS)
        assert resp.status == status

    @pytest.mark.parametrize("bad_status", ["pending", "started", "complete", "error", ""])
    def test_invalid_statuses_rejected(self, bad_status: str) -> None:
        """Invalid status values are rejected with ValidationError."""
        with pytest.raises(ValidationError):
            TaskResponse(status=bad_status, **TASK_KWARGS)

    def test_optional_fields_nullable(self) -> None:
        """started_at, completed_at, heartbeat_at, error default to None."""
        resp = TaskResponse(status="queued", **TASK_KWARGS)
        assert resp.started_at is None
        assert resp.completed_at is None
        assert resp.heartbeat_at is None
        assert resp.error is None
        # #144: ``result_path`` was dropped from the response.
        assert not hasattr(resp, "result_path")

    def test_extra_fields_rejected(self) -> None:
        """extra='forbid' rejects unknown fields."""
        with pytest.raises(ValidationError, match="extra_forbidden"):
            TaskResponse(status="queued", bogus="x", **TASK_KWARGS)


# ---------------------------------------------------------------------------
# TaskSubmitResponse (FILE-23)
# ---------------------------------------------------------------------------


class TestTaskSubmitResponse:
    """TaskSubmitResponse.status defaults to 'submitted'."""

    def test_default_status(self) -> None:
        """Status defaults to 'submitted' when omitted."""
        resp = TaskSubmitResponse(run_id="run-abc")
        assert resp.status == "submitted"

    def test_only_submitted_accepted(self) -> None:
        """Only 'submitted' is accepted by Literal constraint."""
        with pytest.raises(ValidationError):
            TaskSubmitResponse(run_id="run-abc", status="pending")

    def test_extra_fields_rejected(self) -> None:
        """extra='forbid' rejects unknown fields."""
        with pytest.raises(ValidationError, match="extra_forbidden"):
            TaskSubmitResponse(run_id="run-abc", extra="nope")


# ---------------------------------------------------------------------------
# ScanSubmissionRequest -- AnalyzePayload alignment (FILE-23)
# ---------------------------------------------------------------------------


class TestScanSubmissionRequest:
    """ScanSubmissionRequest matches AnalyzePayload contract."""

    def test_valid_request(self) -> None:
        """Full request with query_text and targets accepted."""
        req = ScanSubmissionRequest(
            query_text="scan web01 for vulnerabilities",
            targets=["web01", "db01"],
        )
        assert req.query_text == "scan web01 for vulnerabilities"
        assert req.targets == ["web01", "db01"]

    def test_targets_defaults_to_empty_list(self) -> None:
        """targets defaults to empty list (maps to AnalyzePayload.target_names=[] -> full fleet)."""
        req = ScanSubmissionRequest(query_text="scan all")
        assert req.targets == []

    def test_empty_query_text_rejected(self) -> None:
        """Empty query_text is rejected (min_length=1)."""
        with pytest.raises(ValidationError, match="String should have at least 1 character"):
            ScanSubmissionRequest(query_text="")

    def test_missing_query_text_rejected(self) -> None:
        """Missing query_text field is rejected."""
        with pytest.raises(ValidationError):
            ScanSubmissionRequest(targets=["web01"])

    def test_extra_fields_rejected(self) -> None:
        """extra='forbid' rejects unknown fields."""
        with pytest.raises(ValidationError, match="extra_forbidden"):
            ScanSubmissionRequest(query_text="scan", module_id="vuln")


# ---------------------------------------------------------------------------
# ToolDetailResponse -- inputs JSON schema (FILE-24)
# ---------------------------------------------------------------------------


TOOL_BASE = {
    "tool_key": "vuln.query_cves",
    "name": "Query CVEs",
    "description": "Search CVE database",
    "module_id": "vulnerability",
}


class TestToolDetailResponseInputs:
    """ToolDetailResponse.inputs carries tool input JSON Schema."""

    def test_inputs_round_trips_json_schema(self) -> None:
        """A realistic JSON Schema dict round-trips through the model."""
        schema = {
            "type": "object",
            "properties": {
                "host": {"type": "string", "description": "Target hostname"},
                "severity": {
                    "type": "string",
                    "enum": ["LOW", "MEDIUM", "HIGH", "CRITICAL"],
                },
                "limit": {"type": "integer", "minimum": 1, "maximum": 1000},
            },
            "required": ["host"],
        }
        detail = ToolDetailResponse(inputs=schema, output_type="list[dict]", **TOOL_BASE)
        assert detail.inputs["type"] == "object"
        assert detail.inputs["properties"]["host"]["type"] == "string"
        assert detail.inputs["required"] == ["host"]

    def test_inputs_defaults_to_empty_dict(self) -> None:
        """inputs defaults to empty dict when tool has no input schema."""
        detail = ToolDetailResponse(**TOOL_BASE)
        assert detail.inputs == {}

    def test_output_type_defaults_to_string(self) -> None:
        """output_type defaults to 'string'."""
        detail = ToolDetailResponse(**TOOL_BASE)
        assert detail.output_type == "string"


    def test_extra_fields_rejected(self) -> None:
        """extra='forbid' rejects unknown fields."""
        with pytest.raises(ValidationError, match="extra_forbidden"):
            ToolDetailResponse(secret="nope", **TOOL_BASE)


class TestToolSummaryResponse:
    """ToolSummaryResponse required fields."""

    def test_valid_summary(self) -> None:
        """All required fields accepted."""
        summary = ToolSummaryResponse(**TOOL_BASE)
        assert summary.tool_key == "vuln.query_cves"
        assert summary.module_id == "vulnerability"

    def test_missing_field_rejected(self) -> None:
        """Missing required field raises ValidationError."""
        with pytest.raises(ValidationError):
            ToolSummaryResponse(tool_key="k", name="n", description="d")


class TestToolInvokeRequestResponse:
    """ToolInvokeRequest and ToolInvokeResponse validation."""

    def test_invoke_request_defaults_empty_kwargs(self) -> None:
        """ToolInvokeRequest.kwargs defaults to empty dict."""
        req = ToolInvokeRequest()
        assert req.kwargs == {}

    def test_invoke_response_success(self) -> None:
        """Successful invocation has result and no error."""
        resp = ToolInvokeResponse(
            tool_key="vuln.query_cves",
            result={"cve_id": "CVE-2023-12345"},
        )
        assert resp.error is None
        assert resp.result["cve_id"] == "CVE-2023-12345"


    def test_invoke_response_extra_rejected(self) -> None:
        """extra='forbid' rejects unknown fields on ToolInvokeResponse."""
        with pytest.raises(ValidationError, match="extra_forbidden"):
            ToolInvokeResponse(tool_key="k", unknown="x")
