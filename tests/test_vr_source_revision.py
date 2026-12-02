"""Canonical VR source descriptors, clone polling, and generation fencing."""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest

from aila.modules.vr.contracts.target import (
    normalize_source_descriptor,
    public_target_descriptor,
    source_descriptor_generation,
)
from aila.modules.vr.services import target_analysis
from aila.modules.vr.services.target_analysis import (
    TargetAnalysisError,
    TargetAnalysisService,
)


def _archive_descriptor(generation: int = 1) -> dict[str, Any]:
    return normalize_source_descriptor(
        {
            "repo_url": "https://example.com/old.git",
            "resolved_ref": "old-sha",
            "icuhub_connection_id": "old-connection",
            "icuhub_resolved_ref": "old-icuhub-sha",
        },
        source_type="archive",
        generation=generation,
        archive={
            "source_archive_name": "source.zip",
            "source_archive_sha256": "a" * 64,
            "source_archive_size_bytes": 123,
            "source_path": "/data/vr-sources/target/1/src/project",
        },
    )


def _service(bridge: Any) -> TargetAnalysisService:
    return TargetAnalysisService(
        rea=object(),
        reverser_belt=object(),
        audit_mcp=bridge,
        android_mcp=object(),
    )


def test_archive_transition_removes_git_and_icuhub_state() -> None:
    descriptor = _archive_descriptor()
    for key in (
        "repo_url",
        "ref",
        "resolved_ref",
        "icuhub_connection_id",
        "icuhub_repository",
        "icuhub_requested_ref",
        "icuhub_resolved_ref",
    ):
        assert key not in descriptor
    assert descriptor["source_type"] == "archive"
    assert source_descriptor_generation(descriptor) == 1
    assert len(descriptor["source_fingerprint"]) == 64


def test_git_userinfo_is_rejected_and_legacy_public_values_are_redacted() -> None:
    with pytest.raises(ValueError, match="userinfo"):
        normalize_source_descriptor(
            {"repo_url": "https://user:secret@example.com/org/repo.git"},
        )
    with pytest.raises(ValueError, match="query string"):
        normalize_source_descriptor({
            "repo_url": "https://example.com/org/repo.git?token=secret",
        })
    public = public_target_descriptor({
        "repo_url": "https://user:secret@example.com/org/repo.git",
        "source_path": "/private/staging/path",
    })
    assert "secret" not in public["repo_url"]
    assert "source_path" not in public


class _CloneBridge:
    def __init__(self, responses: list[dict[str, Any]]) -> None:
        self._responses = responses
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def forward(self, *, action: str, **kwargs: Any) -> dict[str, Any]:
        self.calls.append((action, kwargs))
        return self._responses.pop(0)


@pytest.mark.asyncio
async def test_clone_polls_pending_running_and_unwraps_completed_result(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bridge = _CloneBridge([
        {"status": "pending", "task_id": "clone-1"},
        {"status": "running", "task_id": "clone-1"},
        {
            "status": "completed",
            "result": {
                "status": "ready",
                "path": "/data/vr-sources/git-clones/repo",
                "resolved_ref": "b" * 40,
            },
        },
    ])
    monkeypatch.setattr(
        target_analysis._cfg,
        "get_float",
        AsyncMock(return_value=10.0),
    )
    monkeypatch.setattr(target_analysis.asyncio, "sleep", AsyncMock())
    result = await _service(bridge)._clone_repo(
        "https://example.com/org/repo.git",
        "main",
    )
    assert result["path"] == "/data/vr-sources/git-clones/repo"
    assert [call[0] for call in bridge.calls] == [
        "clone_repo",
        "poll_task",
        "poll_task",
    ]
    assert bridge.calls[-1][1] == {"task_id": "clone-1"}


@pytest.mark.asyncio
async def test_clone_error_is_typed_and_secret_free(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bridge = _CloneBridge([{
        "status": "error",
        "error_kind": "authentication_failed",
        "error": "clone https://user:secret@example.com/org/repo.git failed",
    }])
    monkeypatch.setattr(
        target_analysis._cfg,
        "get_float",
        AsyncMock(return_value=10.0),
    )
    with pytest.raises(TargetAnalysisError) as caught:
        await _service(bridge)._clone_repo(
            "https://example.com/org/repo.git",
            "main",
        )
    message = str(caught.value)
    assert "authentication_failed" in message
    assert "secret" not in message
    assert "[REDACTED]" in message


@pytest.mark.asyncio
async def test_archive_ingestion_preserves_upload_provenance(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bridge = _CloneBridge([{"status": "ready", "index_id": "index-1"}])
    service = _service(bridge)
    monkeypatch.setattr(service, "_poll_audit_mcp", AsyncMock())
    monkeypatch.setattr(
        target_analysis,
        "_detect_primary_language_from_path",
        lambda _path: ("python", ["c"]),
    )
    handles, language, secondaries = await service._ingest_source_repo(
        "target-1",
        _archive_descriptor(),
    )
    assert language == "python"
    assert secondaries == ["c"]
    assert handles["source_origin"] == "archive"
    assert handles["source_archive_filename"] == "source.zip"
    assert handles["source_archive_sha256"] == "a" * 64
    assert handles["source_staging_path"].endswith("/src/project")
    assert handles["mcp_path"] == handles["source_staging_path"]
    assert "repo_url" not in handles
    assert "resolved_ref" not in handles
    assert "icuhub_connection_id" not in handles


@pytest.mark.asyncio
async def test_ingestion_reloads_latest_descriptor_after_stage_entry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    old = normalize_source_descriptor({"repo_url": "https://example.com/old.git"})
    latest = _archive_descriptor(generation=2)
    rows = [
        SimpleNamespace(
            kind="source_repo",
            descriptor_json=json.dumps(old),
            mcp_handles_json="{}",
            primary_language=None,
        ),
        SimpleNamespace(
            kind="source_repo",
            descriptor_json=json.dumps(latest),
            mcp_handles_json="{}",
            primary_language=None,
        ),
        SimpleNamespace(
            kind="source_repo",
            descriptor_json=json.dumps(latest),
            mcp_handles_json="{}",
            primary_language=None,
        ),
    ]

    class _Tracker:
        def __init__(self, *_args: Any, **_kwargs: Any) -> None:
            self.output: dict[str, Any] = {}

        async def __aenter__(self) -> _Tracker:
            return self

        async def __aexit__(self, *_args: Any) -> None:
            return None

        def record_output(self, **kwargs: Any) -> None:
            self.output.update(kwargs)

    service = _service(object())
    monkeypatch.setattr(target_analysis, "StageTracker", _Tracker)
    monkeypatch.setattr(service, "_load", AsyncMock(side_effect=rows))
    ingest = AsyncMock(return_value=({}, None, []))
    monkeypatch.setattr(service, "_ingest_source_repo", ingest)
    monkeypatch.setattr(service, "_skip_inapplicable_stages", AsyncMock())
    monkeypatch.setattr(service, "_reconcile_source_generation", AsyncMock(return_value=False))

    await service.analyze("target-1")
    assert ingest.await_args is not None
    ingested_descriptor = ingest.await_args.args[1]
    assert source_descriptor_generation(ingested_descriptor) == 2
    assert ingested_descriptor["source_type"] == "archive"
