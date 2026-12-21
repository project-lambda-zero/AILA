"""Consumer tests for direct module-action identity, schemas, and outcomes."""
from __future__ import annotations

from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import FastAPI

from aila.modules.forensics.module import (
    ForensicsModule,
)
from aila.modules.forensics.module import (
    create_module as create_forensics_module,
)
from aila.modules.forensics.runtime import ForensicsRuntime
from aila.modules.vulnerability.module import (
    VulnerabilityModule,
)
from aila.modules.vulnerability.module import (
    create_module as create_vulnerability_module,
)
from aila.modules.vulnerability.runtime import VulnerabilityRuntime
from aila.platform.contracts.runtime import PlatformResponse
from aila.platform.mcp.icuhub_gateway import IcuHubMcpGateway
from aila.platform.modules.protocol import ModuleCapabilityProfile
from aila.platform.operations.errors import ModuleActionExecutionError
from aila.platform.operations.models import OperationContext
from aila.platform.operations.service import OperationService
from aila.platform.runtime import orchestrator as orch_mod
from aila.platform.runtime.orchestrator import AILAPlatform
from aila.platform.runtime.tools import ToolRegistry
from aila.platform.services.icuhub import (
    ICUHUB_EXECUTION_PRINCIPAL,
    IcuHubExecutionPrincipal,
)
from aila.platform.services.team_scope import current_team_context
from aila.platform.tasks import template as task_template
from aila.platform.tasks.context import TaskContext
from aila.platform.tools import Tool
from aila.storage.db_models import WorkflowRunRecord


class _Session:
    def __init__(self, records: list[WorkflowRunRecord]) -> None:
        self.records = records

    async def merge(self, record: WorkflowRunRecord) -> WorkflowRunRecord:
        self.records.append(record)
        return record

    async def commit(self) -> None:
        return None

    async def rollback(self) -> None:
        return None


class _RegistrySystemsTool(Tool):
    name = "system_registry"
    description = "Credential-bearing registry upsert and read tool."
    inputs = {
        "action": {"type": "string", "required": True},
        "integration": {"type": "object", "required": False},
    }

    def forward(self, **_kwargs: Any) -> dict[str, Any]:
        raise AssertionError("An excluded credential-management tool must not execute")


def _context(
    app: FastAPI,
    *,
    team_id: str | None,
    user_id: str = "user-1",
    role: str = "operator",
) -> OperationContext:
    return OperationContext(
        user_id=user_id,
        team_id=team_id,
        role=role,
        auth_type="user",
        asgi_app=app,
    )


def _forensics_analysis_payload() -> dict[str, Any]:
    return {
        "project_id": "project-1",
        "evidence_directory": "/evidence",
        "analyzer_os": "linux",
        "integration": {
            "name": "analyzer",
            "host": "analyzer.local",
            "username": "dfir",
            "password_secret_id": "secret-reference",
        },
    }


def _forensics_investigation_payload() -> dict[str, Any]:
    return {
        **_forensics_analysis_payload(),
        "investigation_id": "investigation-1",
        "question": "Which process created the persistence entry?",
    }


@pytest.fixture
def action_env(
    monkeypatch: pytest.MonkeyPatch,
) -> SimpleNamespace:
    vulnerability_module = cast(VulnerabilityModule, create_vulnerability_module())
    vulnerability_runtime = VulnerabilityRuntime(
        module_id=vulnerability_module.module_id,
        inventory=None,  # type: ignore[arg-type]
        advisory=None,  # type: ignore[arg-type]
        intel=None,  # type: ignore[arg-type]
        scoring=None,  # type: ignore[arg-type]
        synthesis=None,  # type: ignore[arg-type]
        workflow_model=None,  # type: ignore[arg-type]
        workflow_cache_ttl_hours=1,
        report_row_filter=lambda rows, _: rows,
        report_filter_keys=(),
        analyze_action_id=vulnerability_module.analyze_action_id,
        action_execution_modes=dict(vulnerability_module.action_execution_modes),
        capability_profiles=vulnerability_module.capability_profiles(),
    )
    forensics_module = cast(ForensicsModule, create_forensics_module())
    forensics_runtime = ForensicsRuntime(
        module_id=forensics_module.module_id,
        analyze_action_id=forensics_module.analyze_action_id,
        investigate_action_id=forensics_module.investigate_action_id,
        capability_profiles=forensics_module.capability_profiles(),
    )
    profiles = [
        *vulnerability_module.capability_profiles(),
        *forensics_module.capability_profiles(),
        ModuleCapabilityProfile(
            module_id="platform",
            action_id="platform.list_integrations",
            description="List registered integrations without a request payload.",
            tools=[],
            examples=["list integrations"],
            risk="read",
            required_role="reader",
        ),
    ]
    runtimes = {
        vulnerability_module.module_id: vulnerability_runtime,
        forensics_module.module_id: forensics_runtime,
    }
    module_registry = SimpleNamespace(
        modules=[],
        capability_profiles=lambda: profiles,
    )
    platform = AILAPlatform.__new__(AILAPlatform)
    platform_any = cast(Any, platform)
    platform.app_settings = SimpleNamespace()
    platform_any.settings = SimpleNamespace()
    platform.memory_store = MagicMock()
    platform.report_artifact_store = MagicMock()
    platform.progress_callback = None
    platform_any._runtime = SimpleNamespace(
        module_registry=module_registry,
        tool_registry=ToolRegistry(),
        require_module=lambda module_id: runtimes[module_id],
    )
    platform._initialized = True
    platform._init_lock = None
    platform.router = None

    records: list[WorkflowRunRecord] = []

    @asynccontextmanager
    async def session_scope(_settings: Any):
        yield _Session(records)

    monkeypatch.setattr(orch_mod, "async_session_scope", session_scope)
    monkeypatch.setattr(orch_mod, "build_emitter", lambda **_kwargs: MagicMock())
    monkeypatch.setattr(
        orch_mod, "_resolve_direct_module_principal", AsyncMock(return_value=None)
    )

    async def current_user_auth(
        _user_id: str, *, requested_team_id: str | None = None
    ) -> SimpleNamespace:
        return SimpleNamespace(
            team_id=requested_team_id,
            is_platform_admin=requested_team_id is None,
        )

    monkeypatch.setattr(
        "aila.api.auth.resolve_current_user_auth",
        current_user_auth,
        raising=False,
    )
    monkeypatch.setattr(
        task_template,
        "_load_task_identity",
        AsyncMock(side_effect=AssertionError("Direct dispatch queried a fabricated task id")),
    )
    monkeypatch.setattr(
        task_template,
        "_workflow_run_status",
        AsyncMock(return_value="completed"),
    )

    behavior = {"mode": "success"}
    task_calls: list[dict[str, Any]] = []

    async def run_dispatch(
        ctx: TaskContext,
        _definition: Any,
        kwargs: dict[str, Any],
    ) -> dict[str, Any]:
        task_calls.append(
            {
                "context": ctx,
                "team_context": current_team_context(),
                "kwargs": kwargs,
            }
        )
        if behavior["mode"] == "interrupted":
            raise RuntimeError("interrupted after the external attempt")
        if behavior["mode"] == "terminal_failure":
            return {"response": None, "error": "dispatcher_failed"}
        execution_mode = kwargs.get("execution_mode")
        if execution_mode is None:
            return {"status": "done", "team_id": ctx.team_id}
        if execution_mode == "report_findings":
            module_payload: dict[str, Any] = {
                "query_mode": "report_findings",
                "findings_count": 1,
                "findings": [{"team_id": ctx.team_id}],
            }
        else:
            module_payload = {
                "query_mode": "report_analyze",
                "summary": {"team_id": ctx.team_id},
            }
        response = PlatformResponse(
            run_id=ctx.task_id,
            action_id=str(kwargs["action_id"]),
            message="done",
            module_payload=module_payload,
            artifacts={},
        )
        return {"response": response.model_dump(mode="json")}

    monkeypatch.setattr(task_template, "_run_two_phase_dispatch", run_dispatch)
    app = FastAPI()
    service = OperationService(platform, app)
    return SimpleNamespace(
        app=app,
        service=service,
        platform=platform,
        behavior=behavior,
        task_calls=task_calls,
        records=records,
    )


@pytest.mark.asyncio
async def test_vulnerability_reader_never_falls_back_to_cross_team_admin(
    action_env: SimpleNamespace,
) -> None:
    for team_id in ("team-a", "team-b"):
        context = _context(
            action_env.app,
            team_id=team_id,
            user_id=f"reader-{team_id}",
            role="reader",
        )
        result = await action_env.service.invoke(
            "module:vulnerability.report_findings",
            {"payload": {}, "options": {}},
            context=context,
        )

        assert result.status == "completed"
        assert result.data["module_payload"]["findings"] == [{"team_id": team_id}]
        assert action_env.records[-1].team_id == team_id
        assert action_env.records[-1].status == "completed"

    assert len(action_env.task_calls) == 2
    for call, team_id in zip(action_env.task_calls, ("team-a", "team-b"), strict=True):
        task_context = call["context"]
        assert task_context.user_id == f"reader-{team_id}"
        assert task_context.team_id == team_id
        assert task_context.owner_user_id == f"reader-{team_id}"
        assert task_context.execution_user_id == f"reader-{team_id}"
        assert call["team_context"].team_id == team_id
        assert call["team_context"].is_admin is False


@pytest.mark.asyncio
@pytest.mark.parametrize("team_id", ["team-a", "team-b"])
async def test_representative_mutations_keep_the_exact_team_through_task_wrapper(
    action_env: SimpleNamespace,
    team_id: str,
) -> None:
    context = _context(
        action_env.app,
        team_id=team_id,
        user_id=f"operator-{team_id}",
    )
    for operation_id, arguments, expected_payload in (
        (
            "module:vulnerability.full_analysis",
            {"payload": {"target_names": ["host-a"]}, "options": {}},
            {"query_mode": "report_analyze", "summary": {"team_id": team_id}},
        ),
        (
            "module:forensics.analyze_evidence",
            {"payload": _forensics_analysis_payload(), "options": {}},
            {"status": "done", "team_id": team_id},
        ),
    ):
        proposal = await action_env.service.invoke(
            operation_id,
            arguments,
            context=context,
        )
        assert proposal.status == "awaiting_confirmation"
        result = await action_env.service.invoke(
            operation_id,
            arguments,
            context=context,
            confirmed=True,
            expected_fingerprint=proposal.proposal.fingerprint if proposal.proposal else None,
        )

        assert result.status == "completed"
        for key, value in expected_payload.items():
            assert result.data["module_payload"][key] == value
        assert action_env.records[-1].team_id == team_id
        assert action_env.records[-1].status == "completed"
        assert action_env.task_calls[-1]["context"].team_id == team_id
        assert action_env.task_calls[-1]["team_context"].is_admin is False


@pytest.mark.asyncio
async def test_absent_payload_and_options_models_emit_closed_empty_schemas(
    action_env: SimpleNamespace,
) -> None:
    context = _context(action_env.app, team_id="team-a")
    for operation_id in (
        "module:platform.list_integrations",
        "module:vulnerability.report_summary",
        "module:forensics.analyze_evidence",
    ):
        descriptor = await action_env.service.describe(operation_id, context=context)
        assert descriptor.input_schema["properties"]["options"] == {
            "type": "object",
            "additionalProperties": False,
            "maxProperties": 0,
        }

    list_descriptor = await action_env.service.describe(
        "module:platform.list_integrations",
        context=context,
    )
    assert list_descriptor.input_schema["properties"]["payload"] == {
        "type": "object",
        "additionalProperties": False,
        "maxProperties": 0,
    }

    invalid_calls = (
        (
            "module:platform.list_integrations",
            {"payload": {"unexpected": True}, "options": {}},
        ),
        (
            "module:vulnerability.report_summary",
            {"payload": {}, "options": {"refresh_intel": True}},
        ),
        (
            "module:forensics.analyze_evidence",
            {
                "payload": _forensics_analysis_payload(),
                "options": {"max_attempts": 4},
            },
        ),
    )
    for operation_id, arguments in invalid_calls:
        result = await action_env.service.invoke(
            operation_id,
            arguments,
            context=context,
        )
        assert result.status == "failed"
        assert result.error is not None and result.error.kind == "validation"
        assert result.proposal is None
    assert action_env.task_calls == []
    assert action_env.records == []


@pytest.mark.asyncio
@pytest.mark.parametrize("field", ["investigation_id", "question"])
async def test_whitespace_only_forensics_inputs_never_create_a_proposal(
    action_env: SimpleNamespace,
    field: str,
) -> None:
    payload = _forensics_investigation_payload()
    payload[field] = " \t\n"
    context = _context(action_env.app, team_id="team-a")

    descriptor = await action_env.service.describe(
        "module:forensics.investigate",
        context=context,
    )
    properties = descriptor.input_schema["properties"]["payload"]["properties"]
    assert properties[field]["pattern"] == r"\S"
    result = await action_env.service.invoke(
        "module:forensics.investigate",
        {"payload": payload, "options": {}},
        context=context,
    )

    assert result.status == "failed"
    assert result.error is not None and result.error.kind == "validation"
    assert result.proposal is None
    assert action_env.task_calls == []
    assert action_env.records == []


@pytest.mark.asyncio
async def test_local_validation_is_failed_in_result_and_run_record(
    action_env: SimpleNamespace,
) -> None:
    context = _context(action_env.app, team_id="team-a", role="reader")

    with pytest.raises(ModuleActionExecutionError) as raised:
        await action_env.platform.execute_action(
            "vulnerability.report_summary",
            {},
            {"refresh_intel": True},
            operation_context=context,
        )

    assert raised.value.status == "failed"
    assert action_env.records[-1].status == "failed"
    assert action_env.task_calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("behavior", "expected_status"),
    [("terminal_failure", "failed"), ("interrupted", "unknown")],
)
async def test_terminal_and_interrupted_mutations_match_their_run_records(
    action_env: SimpleNamespace,
    behavior: str,
    expected_status: str,
) -> None:
    context = _context(action_env.app, team_id="team-a")
    arguments = {"payload": {}, "options": {}}
    proposal = await action_env.service.invoke(
        "module:vulnerability.full_analysis",
        arguments,
        context=context,
    )
    action_env.behavior["mode"] = behavior

    result = await action_env.service.invoke(
        "module:vulnerability.full_analysis",
        arguments,
        context=context,
        confirmed=True,
        expected_fingerprint=proposal.proposal.fingerprint if proposal.proposal else None,
    )

    assert result.status == expected_status
    assert action_env.records[-1].status == expected_status


@pytest.mark.asyncio
async def test_registry_systems_is_explicitly_excluded_from_chat_discovery(
    action_env: SimpleNamespace,
) -> None:
    action_env.platform.runtime.tool_registry.register(
        "registry.systems",
        _RegistrySystemsTool(),
    )
    service = OperationService(action_env.platform, action_env.app)
    context = _context(action_env.app, team_id=None, role="admin")

    descriptors = await service.search("registry.systems", context=context, limit=100)

    assert not any(item.operation_id == "tool:registry.systems" for item in descriptors)
    assert any(
        item.source == "tool registry.systems"
        and item.reason == "credential_or_secret_management_payload"
        for item in service.coverage_report.exclusions
    )


@pytest.mark.asyncio
async def test_vulnerability_direct_action_receives_exact_personal_gateway(
    action_env: SimpleNamespace,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    principal = IcuHubExecutionPrincipal(
        user_id="user-1",
        team_id="team-a",
        grant_id="grant-vulnerability",
        icuhub_subject="subject-1",
    )
    monkeypatch.setattr(
        orch_mod,
        "_resolve_direct_module_principal",
        AsyncMock(return_value=principal),
    )
    received: list[Any] = []

    class _Runtime:
        async def handle(self, request: Any) -> PlatformResponse:
            received.append(request)
            assert isinstance(
                request.execution_context.icuhub_gateway, IcuHubMcpGateway
            )
            assert ICUHUB_EXECUTION_PRINCIPAL.get() == principal
            return PlatformResponse(
                run_id=request.run_id,
                action_id=request.action_id,
                message="completed",
            )

    action_env.platform.runtime.require_module = lambda module_id: _Runtime()
    response = await action_env.platform.execute_action(
        "vulnerability.report_summary",
        operation_context=_context(action_env.app, team_id="team-a"),
    )

    assert response.action_id == "vulnerability.report_summary"
    assert len(received) == 1
    assert received[0].run_state.route.selected_module == "vulnerability"
    assert ICUHUB_EXECUTION_PRINCIPAL.get() is None
