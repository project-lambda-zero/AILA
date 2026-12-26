"""Forensics runtime payload and complete tool-discovery contract tests."""
from __future__ import annotations

from importlib import import_module
from pkgutil import iter_modules
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError

from aila.modules.forensics import tools as forensics_tools
from aila.modules.forensics.contracts import (
    AnalyzerOS,
    ForensicsAnalysisPayload,
    ForensicsIntegration,
    ForensicsInvestigationPayload,
    ForensicsOptions,
)
from aila.modules.forensics.module import ForensicsModule, create_module
from aila.modules.forensics.runtime import ForensicsRuntime
from aila.modules.forensics.tool_catalog import iter_tool_specs
from aila.modules.forensics.tool_keys import all_tool_keys
from aila.platform.contracts.runtime import RunState
from aila.platform.modules import ModuleExecutionContext, ModuleRequest


def _integration() -> dict[str, Any]:
    return {
        "name": "analyzer",
        "host": "analyzer.local",
        "username": "dfir",
        "port": 22,
        "password_secret_id": "secret-reference",
        "private_key_path": None,
    }


def _common_payload() -> dict[str, Any]:
    return {
        "project_id": "project-1",
        "analyzer_os": "linux",
        "integration": _integration(),
    }


def _analysis_payload(**overrides: Any) -> dict[str, Any]:
    payload = {
        **_common_payload(),
        "evidence_directory": "/cases/project-1",
    }
    payload.update(overrides)
    return payload


def _investigation_payload(**overrides: Any) -> dict[str, Any]:
    payload = {
        **_common_payload(),
        "investigation_id": "investigation-1",
        "question": "Which process created the persistence entry?",
    }
    payload.update(overrides)
    return payload


def _request(action_id: str, payload: dict[str, Any], options: dict[str, Any] | None = None) -> ModuleRequest:
    return ModuleRequest(
        session=None,  # type: ignore[arg-type]
        run_id="run-1",
        action_id=action_id,
        run_state=RunState(run_id="run-1", query="investigate forensic evidence"),
        execution_context=ModuleExecutionContext(
            memory_store=None,  # type: ignore[arg-type]
            report_artifact_store=None,  # type: ignore[arg-type]
        ),
        payload=payload,
        options=options or {},
    )


def _runtime() -> ForensicsRuntime:
    return ForensicsRuntime(
        module_id="forensics",
        analyze_action_id="forensics.analyze_evidence",
        investigate_action_id="forensics.investigate",
        capability_profiles=[],
    )


def test_payloads_accept_every_field_the_runtime_reads() -> None:
    analysis = ForensicsAnalysisPayload.model_validate(_analysis_payload())
    investigation = ForensicsInvestigationPayload.model_validate(_investigation_payload())

    assert analysis.project_id == "project-1"
    assert analysis.evidence_directory == "/cases/project-1"
    assert analysis.analyzer_os is AnalyzerOS.LINUX
    assert isinstance(analysis.integration, ForensicsIntegration)
    assert analysis.integration.port == 22
    assert set(ForensicsAnalysisPayload.model_fields) == {
        "project_id",
        "evidence_directory",
        "analyzer_os",
        "integration",
    }
    assert investigation.investigation_id == "investigation-1"
    assert investigation.question == "Which process created the persistence entry?"
    assert set(ForensicsInvestigationPayload.model_fields) == {
        "project_id",
        "investigation_id",
        "question",
        "analyzer_os",
        "integration",
    }


def test_payloads_reject_unknown_fields_and_inline_passwords() -> None:
    with pytest.raises(ValidationError):
        ForensicsAnalysisPayload.model_validate(_analysis_payload(unknown="rejected"))
    with pytest.raises(ValidationError):
        ForensicsInvestigationPayload.model_validate(
            _investigation_payload(evidence_directory="/not-an-investigation-input")
        )

    integration = {**_integration(), "password": "must-not-be-inlined"}
    with pytest.raises(ValidationError):
        ForensicsInvestigationPayload.model_validate(
            _investigation_payload(integration=integration)
        )


def test_profiles_publish_the_runtime_models() -> None:
    module = cast(ForensicsModule, create_module())

    profiles = module.capability_profiles()
    assert len(profiles) == 2
    by_id = {profile.action_id: profile for profile in profiles}
    assert by_id["forensics.analyze_evidence"].options_model is None
    assert by_id["forensics.analyze_evidence"].payload_model is ForensicsAnalysisPayload
    assert by_id["forensics.investigate"].options_model is ForensicsOptions
    assert by_id["forensics.investigate"].payload_model is ForensicsInvestigationPayload
    assert all(profile.include_in_chat for profile in profiles)
    assert all(profile.risk == "sensitive" for profile in profiles)
    assert all(profile.required_role == "operator" for profile in profiles)


@pytest.mark.asyncio
async def test_analysis_uses_validated_connection_path_and_os(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    run_analysis = AsyncMock(return_value={"status": "done"})
    monkeypatch.setattr(
        "aila.modules.forensics.workflow.task.run_forensics_analysis",
        run_analysis,
    )

    response = await _runtime().handle(
        _request("forensics.analyze_evidence", _analysis_payload(analyzer_os="windows"))
    )

    assert response.module_payload == {"status": "done"}
    assert run_analysis.await_args is not None
    kwargs = run_analysis.await_args.kwargs
    assert kwargs["project_id"] == "project-1"
    assert kwargs["evidence_directory"] == "/cases/project-1"
    assert kwargs["analyzer_os"] == "windows"
    assert kwargs["integration"]["host"] == "analyzer.local"
    assert kwargs["integration"]["password_secret_id"] == "secret-reference"
    assert "private_key_path" not in kwargs["integration"]
    assert "password" not in kwargs["integration"]


@pytest.mark.asyncio
async def test_analysis_rejects_investigation_only_options() -> None:
    with pytest.raises(ValueError, match="does not accept options"):
        await _runtime().handle(
            _request(
                "forensics.analyze_evidence",
                _analysis_payload(),
                {"max_attempts": 4},
            )
        )


@pytest.mark.asyncio
async def test_investigation_uses_validated_identity_and_question(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    run_investigation = AsyncMock(return_value={"answer": "answer"})
    monkeypatch.setattr(
        "aila.modules.forensics.workflow.task.run_forensics_investigation",
        run_investigation,
    )

    await _runtime().handle(
        _request(
            "forensics.investigate",
            _investigation_payload(),
            {"max_attempts": 4},
        )
    )

    assert run_investigation.await_args is not None
    kwargs = run_investigation.await_args.kwargs
    assert kwargs["investigation_id"] == "investigation-1"
    assert kwargs["project_id"] == "project-1"
    assert kwargs["question"] == "Which process created the persistence entry?"
    assert kwargs["max_attempts"] == 4
    assert kwargs["analyzer_os"] == "linux"


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("investigation_id", ""),
        ("investigation_id", " \t\n"),
        ("question", ""),
        ("question", " \t\n"),
    ],
)
def test_investigation_contract_rejects_blank_identity_and_question(
    field: str,
    value: str,
) -> None:
    with pytest.raises(ValidationError):
        ForensicsInvestigationPayload.model_validate(
            _investigation_payload(**{field: value})
        )

    fields = ForensicsInvestigationPayload.model_json_schema()["properties"]
    assert fields["investigation_id"]["pattern"] == r"\S"
    assert fields["question"]["pattern"] == r"\S"


def test_every_declared_tool_is_discovered_and_exported() -> None:
    declared_keys: set[str] = set()
    for module_info in iter_modules(forensics_tools.__path__):
        if module_info.ispkg or module_info.name.startswith("_"):
            continue
        module = import_module(f"{forensics_tools.__name__}.{module_info.name}")
        alias = getattr(module, "TOOL_ALIAS", None)
        if alias is not None:
            declared_keys.add(f"forensics.{alias}")

    discovered_keys = {spec.key() for spec in iter_tool_specs()}
    assert declared_keys
    assert discovered_keys == declared_keys
    assert set(all_tool_keys()) == declared_keys

    module = cast(ForensicsModule, create_module())
    assert declared_keys <= set(module.required_tools())
    for profile in module.capability_profiles():
        assert declared_keys <= set(profile.tools)
