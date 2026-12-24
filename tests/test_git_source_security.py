"""Regression coverage for secret-safe direct-Git ingestion and CA startup."""
from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.testclient import TestClient
from pydantic import ValidationError

from aila.api.errors.handlers import validation_error_handler
from aila.modules.malware.contracts.target import (
    MalwareTargetCreate,
    MalwareTargetSummary,
    TargetKind,
)
from aila.modules.malware.services import target_analysis as malware_analysis
from aila.modules.malware.services.target_ingestion import (
    TargetIngestionService as MalwareTargetIngestionService,
)
from aila.modules.vr.reporting import pdf_report
from aila.modules.vr.services.target_ingestion import (
    TargetIngestionService as VRTargetIngestionService,
)
from aila.platform.exceptions import UpstreamError
from aila.platform.services.git_source import (
    GitSourceURLValidationError,
    normalize_git_clone_url,
    redact_git_source_text,
)


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("HTTPS://GitHub.COM/acme/widgets.git/", "https://github.com/acme/widgets.git"),
        ("git@Git.Example.Test:acme/widgets.git", "git@git.example.test:acme/widgets.git"),
        ("ssh://git@Git.Example.Test/acme/widgets.git", "ssh://git@git.example.test/acme/widgets.git"),
    ],
)
def test_valid_clone_url_controls(value: str, expected: str) -> None:
    assert normalize_git_clone_url(value) == expected


@pytest.mark.parametrize(
    "value",
    [
        "https://github.com/acme/widgets/blob/main/module.c",
        "https://gitlab.example.test/acme/widgets/-/tree/main/src",
        "https://git.example.test/projects/ACME/repos/widgets/browse",
        "https://git.example.test/scm/acme/widgets.git?private_token=supersecret",
    ],
)
def test_browse_forms_are_typed_and_secret_free(value: str) -> None:
    with pytest.raises(GitSourceURLValidationError) as caught:
        normalize_git_clone_url(value)
    assert caught.value.error_kind == "url_form_invalid"
    assert "supersecret" not in str(caught.value)


def test_malware_source_descriptor_validation_hides_secret_input() -> None:
    with pytest.raises(ValidationError) as caught:
        MalwareTargetCreate(
            workspace_id="workspace-1",
            display_name="private source",
            kind=TargetKind.PE_SAMPLE,
            descriptor={"repo_url": "https://user:contractsecret@example.test/acme/widgets.git"},
        )
    assert "contractsecret" not in str(caught.value)
    assert "contractsecret" not in repr(caught.value.errors())
    assert "credential_in_url" in str(caught.value)


def test_malware_legacy_summary_redacts_source_userinfo() -> None:
    summary = MalwareTargetSummary(
        id="target-1",
        workspace_id="workspace-1",
        display_name="legacy source",
        kind=TargetKind.PE_SAMPLE,
        status="active",
        analysis_state="pending",
        descriptor={"repo_url": "https://user:legacydbsecret@example.test/acme/widgets.git"},
    )
    assert "legacydbsecret" not in repr(summary.descriptor)
    assert "[REDACTED]" in str(summary.descriptor["repo_url"])


@pytest.mark.parametrize(
    ("repo_url", "expected"),
    [
        ("ssh://git@Git.Example.Test/acme/widgets.git", "ssh://git@git.example.test/acme/widgets.git"),
        ("git@Git.Example.Test:acme/widgets.git", "git@git.example.test:acme/widgets.git"),
    ],
)
def test_malware_source_descriptor_accepts_ssh_clone_forms(repo_url: str, expected: str) -> None:
    target = MalwareTargetCreate(
        workspace_id="workspace-1",
        display_name="private source",
        kind=TargetKind.PE_SAMPLE,
        descriptor={"repo_url": repo_url, "ref": "main"},
    )
    assert target.descriptor["repo_url"] == expected


def test_malware_validation_response_and_logs_do_not_echo_secret(caplog: pytest.LogCaptureFixture) -> None:
    app = FastAPI()
    app.add_exception_handler(RequestValidationError, validation_error_handler)
    persisted: list[dict[str, object]] = []

    @app.post("/targets")
    async def create_target(body: MalwareTargetCreate) -> dict[str, object]:
        persisted.append(body.model_dump(mode="json"))
        return {"status": "created"}

    client = TestClient(app)
    with caplog.at_level(logging.WARNING, logger="aila.api.errors.handlers"):
        response = client.post("/targets", json={
            "workspace_id": "workspace-1",
            "display_name": "private source",
            "kind": "pe_sample",
            "descriptor": {"repo_url": "https://user:apisecret@example.test/acme/widgets.git"},
        })
    assert response.status_code == 422
    assert "apisecret" not in response.text
    assert "apisecret" not in caplog.text
    assert persisted == []


def test_legacy_git_text_redaction_covers_urls_queries_and_auth() -> None:
    text = redact_git_source_text(
        "fatal: https://user:urlsecret@example.test/repo.git?token=querysecret "
        "Authorization: Bearer bearersecret",
    )
    assert "urlsecret" not in text
    assert "querysecret" not in text
    assert "bearersecret" not in text
    assert "[REDACTED]" in text


class _RecordingSSH:
    def __init__(self, error: Exception | None = None) -> None:
        self.commands: list[str] = []
        self.error = error

    async def run_command(
        self, integration: dict[str, object], command: str, timeout_seconds: float,
    ) -> str:
        del integration, timeout_seconds
        self.commands.append(command)
        if self.error is not None:
            raise self.error
        return ""


@pytest.mark.parametrize("service_class", [VRTargetIngestionService, MalwareTargetIngestionService])
async def test_workstation_git_uses_safe_explicit_fetch_for_all_refs(
    service_class: type[VRTargetIngestionService],
) -> None:
    ssh = _RecordingSSH()
    service = service_class(cast(Any, ssh))
    commit = "a" * 40
    target = await service.ingest_git_repo(
        {},
        "https://git.example.test/acme/widgets.git",
        commit,
    )
    assert target.endswith("/widgets")
    assert len(ssh.commands) == 1
    command = ssh.commands[0]
    assert f"fetch --depth=50 --no-tags origin {commit}" in command
    assert "checkout --detach --force FETCH_HEAD" in command
    assert "--branch" not in command
    assert "GIT_TERMINAL_PROMPT=0" in command
    assert "credential.useHttpPath=false" in command


@pytest.mark.parametrize("service_class", [VRTargetIngestionService, MalwareTargetIngestionService])
async def test_workstation_rejects_userinfo_before_ssh(service_class: type[VRTargetIngestionService]) -> None:
    ssh = _RecordingSSH()
    service = service_class(cast(Any, ssh))
    with pytest.raises(GitSourceURLValidationError) as caught:
        await service.ingest_git_repo({}, "https://user:workstationsecret@example.test/acme/widgets.git")
    assert caught.value.error_kind == "credential_in_url"
    assert "workstationsecret" not in str(caught.value)
    assert ssh.commands == []


@pytest.mark.parametrize("service_class", [VRTargetIngestionService, MalwareTargetIngestionService])
async def test_workstation_legacy_git_error_is_redacted(service_class: type[VRTargetIngestionService]) -> None:
    ssh = _RecordingSSH(
        UpstreamError("fatal: https://legacy:remotelegacysecret@example.test/acme/widgets.git"),
    )
    service = service_class(cast(Any, ssh))
    with pytest.raises(UpstreamError) as caught:
        await service.ingest_git_repo({}, "https://example.test/acme/widgets.git")
    assert "remotelegacysecret" not in str(caught.value)
    assert "[REDACTED]" in str(caught.value)


class _FakeAuditBridge:
    def __init__(self, clone_result: dict[str, object] | None = None) -> None:
        self.clone_result = clone_result or {
            "status": "ready",
            "path": "/data/vr-sources/git-clones/widgets@main",
            "repo_url": "https://git.example.test/acme/widgets.git",
            "ref": "main",
            "resolved_ref": "b" * 40,
        }
        self.calls: list[tuple[str, dict[str, object]]] = []
        self.poll_count = 0

    async def forward(self, *, action: str, **kwargs: object) -> dict[str, object]:
        self.calls.append((action, kwargs))
        if action == "clone_repo":
            return {"status": "pending", "task_id": "clone-task", "kind": "clone_repo"}
        if action == "poll_task":
            self.poll_count += 1
            if self.poll_count == 1:
                return {"status": "running", "task_id": "clone-task"}
            return {"status": "completed", "task_id": "clone-task", "result": self.clone_result}
        if action == "index_codebase":
            return {"status": "indexing", "index_id": "index-1"}
        if action == "poll_index":
            return {"status": "ready"}
        if action == "detect_languages":
            return {"primary_language": "python", "languages": ["python"]}
        raise AssertionError(f"unexpected action {action}")


async def test_malware_clone_pending_contract_and_resolved_ref(monkeypatch: pytest.MonkeyPatch) -> None:
    bridge = _FakeAuditBridge()
    service = malware_analysis.TargetAnalysisService(
        rea=object(), reverser_belt=object(), audit_mcp=bridge, android_mcp=object(),
    )
    monkeypatch.setattr(malware_analysis, "_POLL_INTERVAL_SECONDS", 0)
    monkeypatch.setattr(malware_analysis, "_detect_primary_language_from_path", lambda path: (None, []))

    async def timeout() -> float:
        return 10.0

    monkeypatch.setattr(malware_analysis, "_resolve_poll_timeout", timeout)
    descriptor: dict[str, object] = {
        "repo_url": "https://git.example.test/acme/widgets.git",
        "ref": "main",
    }
    handles, language, _ = await service._ingest_source_repo("target-1", descriptor)
    assert handles["repo_url"] == descriptor["repo_url"]
    assert handles["resolved_ref"] == "b" * 40
    assert handles["ref"] == "main"
    assert language == "python"
    assert [action for action, _ in bridge.calls].count("poll_task") == 2


async def test_malware_clone_error_is_redacted(monkeypatch: pytest.MonkeyPatch) -> None:
    bridge = _FakeAuditBridge({
        "status": "error",
        "error_kind": "git_failed",
        "error": "fatal: https://legacy:clonesecret@example.test/acme/widgets.git",
    })
    service = malware_analysis.TargetAnalysisService(
        rea=object(), reverser_belt=object(), audit_mcp=bridge, android_mcp=object(),
    )
    monkeypatch.setattr(malware_analysis, "_POLL_INTERVAL_SECONDS", 0)

    async def timeout() -> float:
        return 10.0

    monkeypatch.setattr(malware_analysis, "_resolve_poll_timeout", timeout)
    with pytest.raises(malware_analysis.TargetAnalysisError) as caught:
        await service._ingest_source_repo("target-1", {
            "repo_url": "https://example.test/acme/widgets.git",
            "ref": "main",
        })
    assert "clonesecret" not in str(caught.value)
    assert "git_failed" in str(caught.value)


def test_pdf_git_metadata_and_tool_summary_redact_legacy_urls(monkeypatch: pytest.MonkeyPatch) -> None:
    now = datetime.now(UTC)
    inv = SimpleNamespace(id="inv-1", created_at=now, stopped_at=now, updated_at=now)
    monkeypatch.setattr(pdf_report, "active_task_runtime_seconds", lambda investigation_id: 0.0)
    monkeypatch.setattr(pdf_report, "_audit_mcp_clone_dir", lambda: Path("/does/not/exist"))
    metadata = pdf_report._resolve_audit_metadata(cast(Any, inv), {
        "repo_url": "https://user:pdfsecret@example.test/acme/widgets.git",
        "ref": "main",
    })
    assert "pdfsecret" not in repr(metadata)

    message = SimpleNamespace(
        at_turn=1,
        payload_json=json.dumps({
            "command": json.dumps({
                "tool": "clone_repo",
                "args": {
                    "repo_url": "https://user:toolsecret@example.test/acme/widgets.git",
                    "header": "Authorization: Bearer toolbearersecret",
                },
            }),
        }),
    )
    summary = pdf_report._summarize_tool_calls(cast(Any, [message]))
    assert "toolsecret" not in repr(summary)
    assert "toolbearersecret" not in repr(summary)


def test_aila_image_entrypoint_persists_ca_and_git_without_instead_of() -> None:
    root = Path(__file__).resolve().parents[1]
    dockerfile = (root / "Dockerfile").read_text(encoding="utf-8")
    entrypoint = (root / "scripts" / "docker-entrypoint.sh").read_text(encoding="utf-8")
    assert 'ENTRYPOINT ["/app/scripts/docker-entrypoint.sh"]' in dockerfile
    assert "update-ca-certificates" in entrypoint
    assert "git config --system http.sslCAInfo" in entrypoint
    assert "credential.helper" in entrypoint
    assert "exec gosu aila aila" in entrypoint
    assert "insteadOf" not in dockerfile
    assert "insteadOf" not in entrypoint
