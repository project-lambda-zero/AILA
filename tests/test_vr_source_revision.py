"""Canonical VR source descriptors, clone polling, and generation fencing."""

from __future__ import annotations

import hashlib
import json
import zipfile
from pathlib import Path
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
    _stage_icuhub_source,
)
from aila.platform.services.icuhub import (
    IcuHubExecutionPrincipal,
    IcuHubSourceArchive,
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
        server_transition=True,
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
async def test_remote_git_ingestion_still_clones_then_indexes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bridge = _CloneBridge([{"status": "ready", "index_id": "index-git"}])
    service = _service(bridge)
    clone = AsyncMock(return_value={
        "path": "/data/vr-sources/git-clones/repo",
        "resolved_ref": "b" * 40,
    })
    monkeypatch.setattr(service, "_clone_repo", clone)
    monkeypatch.setattr(service, "_poll_audit_mcp", AsyncMock())
    monkeypatch.setattr(
        target_analysis,
        "_detect_primary_language_from_path",
        lambda _path: ("c", []),
    )
    descriptor = normalize_source_descriptor({
        "repo_url": "https://example.com/org/repo.git",
        "ref": "main",
    })
    handles, _language, _secondaries = await service._ingest_source_repo(
        "target-1",
        descriptor,
    )
    clone.assert_awaited_once_with("https://example.com/org/repo.git", "main")
    assert bridge.calls == [(
        "index_codebase",
        {"path": "/data/vr-sources/git-clones/repo"},
    )]
    assert handles["resolved_ref"] == "b" * 40


@pytest.mark.asyncio
async def test_archive_ingestion_preserves_upload_provenance(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    source_root = tmp_path / "target-1" / "1" / "src" / "project"
    source_root.mkdir(parents=True)
    descriptor = _archive_descriptor()
    descriptor["source_path"] = str(source_root)
    monkeypatch.setattr(
        target_analysis._cfg,
        "get_str",
        AsyncMock(return_value=str(tmp_path)),
    )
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
        descriptor,
    )
    assert language == "python"
    assert secondaries == ["c"]
    assert handles["source_origin"] == "archive"
    assert handles["source_archive_filename"] == "source.zip"
    assert handles["source_archive_sha256"] == "a" * 64
    assert Path(handles["source_staging_path"]) == source_root
    assert handles["mcp_path"] == handles["source_staging_path"]
    assert "repo_url" not in handles
    assert "resolved_ref" not in handles
    assert "icuhub_connection_id" not in handles


@pytest.mark.asyncio
@pytest.mark.parametrize("escape", ["traversal", "symlink"])
async def test_archive_containment_rejects_escape_before_index_dispatch(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    escape: str,
) -> None:
    generation_root = tmp_path / "target-1" / "1"
    source_parent = generation_root / "src"
    source_parent.mkdir(parents=True)
    outside = tmp_path / "outside"
    outside.mkdir()
    candidate = generation_root / ".." / ".." / "outside"
    if escape == "symlink":
        candidate = source_parent / "escape"
        try:
            candidate.symlink_to(outside, target_is_directory=True)
        except OSError as exc:
            pytest.skip(f"directory symlinks are unavailable: {exc}")
    descriptor = _archive_descriptor()
    descriptor["source_path"] = str(candidate)
    monkeypatch.setattr(
        target_analysis._cfg,
        "get_str",
        AsyncMock(return_value=str(tmp_path)),
    )
    bridge = _CloneBridge([])
    with pytest.raises(TargetAnalysisError, match="authorized target/source_generation"):
        await _service(bridge)._ingest_source_repo("target-1", descriptor)
    assert bridge.calls == []


@pytest.mark.asyncio
async def test_icuhub_containment_rejects_staging_escape_before_index_dispatch(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    (tmp_path / "target-1" / "1").mkdir(parents=True)
    outside = tmp_path / "outside"
    outside.mkdir()
    descriptor = normalize_source_descriptor({
        "icuhub_connection_id": "conn-1",
        "icuhub_repository": "org/repo",
    })
    monkeypatch.setattr(
        target_analysis,
        "_stage_icuhub_source",
        AsyncMock(return_value=(str(outside), "abc123", "d" * 64, 123)),
    )
    monkeypatch.setattr(
        target_analysis._cfg,
        "get_str",
        AsyncMock(return_value=str(tmp_path)),
    )
    bridge = _CloneBridge([])
    with pytest.raises(TargetAnalysisError, match="authorized target/source_generation"):
        await _service(bridge)._ingest_source_repo("target-1", descriptor)
    assert bridge.calls == []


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


def _source_archive_zip() -> tuple[bytes, str]:
    import io

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("repo/src/main.c", "int main(){}")
        archive.writestr("repo/README", "source")
    content = buffer.getvalue()
    return content, hashlib.sha256(content).hexdigest()


def _source_principal() -> IcuHubExecutionPrincipal:
    return IcuHubExecutionPrincipal(
        user_id="user-1",
        team_id="team-a",
        grant_id="grant-1",
        icuhub_subject="subject-1",
    )


@pytest.mark.asyncio
async def test_icuhub_ingestion_uses_staged_rest_content_and_records_provenance(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Any,
) -> None:
    descriptor = normalize_source_descriptor({
        "icuhub_connection_id": "conn-1",
        "icuhub_repository": "org/repo",
        "ref": "main",
    })
    digest = "d" * 64
    staged_path = str(tmp_path / "target-1" / "1" / "src" / "repo")
    Path(staged_path).mkdir(parents=True)
    monkeypatch.setattr(
        target_analysis._cfg,
        "get_str",
        AsyncMock(return_value=str(tmp_path)),
    )
    bridge = _CloneBridge([{"status": "ready", "index_id": "index-icuhub"}])
    service = _service(bridge)
    monkeypatch.setattr(
        target_analysis,
        "_stage_icuhub_source",
        AsyncMock(return_value=(staged_path, "abc123", digest, 123)),
    )
    monkeypatch.setattr(service, "_poll_audit_mcp", AsyncMock())
    monkeypatch.setattr(
        target_analysis,
        "_detect_primary_language_from_path",
        lambda _path: ("python", ["c"]),
    )

    handles, language, secondaries = await service._ingest_source_repo("target-1", descriptor)

    assert language == "python"
    assert secondaries == ["c"]
    assert bridge.calls == [("index_codebase", {"path": staged_path})]
    assert handles["audit_mcp_index_id"] == "index-icuhub"
    assert handles["mcp_path"] == staged_path
    assert handles["icuhub_resolved_ref"] == "abc123"
    assert handles["source_archive_sha256"] == digest
    assert handles["source_archive_size_bytes"] == 123
    assert handles["source_staging_path"] == staged_path
    assert "repo_url" not in handles
    assert "resolved_ref" not in handles


@pytest.mark.asyncio
async def test_icuhub_source_archive_stages_binary_rest_content_safely(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Any,
) -> None:
    content, digest = _source_archive_zip()
    calls: list[dict[str, Any]] = []
    principal = _source_principal()

    class _Client:
        async def source_archive(
            self,
            requested_principal: IcuHubExecutionPrincipal,
            connection_id: str,
            *,
            repository: str | None,
            ref: str | None,
        ) -> IcuHubSourceArchive:
            calls.append({
                "principal": requested_principal,
                "connection_id": connection_id,
                "repository": repository,
                "ref": ref,
            })
            return IcuHubSourceArchive(
                content=content,
                resolved_ref="abc123",
                sha256=digest,
                repository="org/repo",
            )

    async def get_int(key: str) -> int:
        return {
            "upload_max_bytes": len(content),
            "source_archive_max_uncompressed_bytes": 1024 * 1024,
            "source_archive_max_members": 100,
        }[key]

    monkeypatch.setattr(target_analysis, "IcuHubClient", _Client)
    monkeypatch.setattr(
        target_analysis,
        "current_icuhub_call_principal",
        AsyncMock(return_value=principal),
    )
    monkeypatch.setattr(target_analysis._cfg, "get_int", get_int)
    monkeypatch.setattr(
        target_analysis._cfg,
        "get_str",
        AsyncMock(return_value=str(tmp_path)),
    )

    descriptor = normalize_source_descriptor({
        "icuhub_connection_id": "conn-1",
        "icuhub_repository": "org/repo",
        "ref": "main",
    })
    path, resolved_ref, actual_digest, size = await _stage_icuhub_source(
        "target-1",
        descriptor,
    )
    assert calls == [{
        "principal": principal,
        "connection_id": "conn-1",
        "repository": "org/repo",
        "ref": "main",
    }]
    assert resolved_ref == "abc123"
    assert actual_digest == digest
    assert size == len(content)
    staged = Path(path)
    assert staged == tmp_path / "target-1" / "1" / "src" / "repo"
    assert (staged / "src" / "main.c").read_text() == "int main(){}"
    assert (staged / "README").read_text() == "source"

    restaged_path, _resolved_ref, _actual_digest, _size = await _stage_icuhub_source(
        "target-1",
        descriptor,
    )
    assert restaged_path == path
    assert (staged / "src" / "main.c").read_text() == "int main(){}"
    assert list((tmp_path / "target-1").glob(".icuhub-previous-*")) == []


@pytest.mark.asyncio
async def test_icuhub_source_archive_rejects_digest_mismatch_and_cleans_staging(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Any,
) -> None:
    content, _digest = _source_archive_zip()
    principal = _source_principal()

    class _Client:
        async def source_archive(self, *_args: Any, **_kwargs: Any) -> IcuHubSourceArchive:
            return IcuHubSourceArchive(
                content=content,
                resolved_ref="abc123",
                sha256="0" * 64,
                repository="org/repo",
            )

    async def get_int(key: str) -> int:
        return {
            "upload_max_bytes": len(content),
            "source_archive_max_uncompressed_bytes": 1024 * 1024,
            "source_archive_max_members": 100,
        }[key]

    monkeypatch.setattr(target_analysis, "IcuHubClient", _Client)
    monkeypatch.setattr(
        target_analysis,
        "current_icuhub_call_principal",
        AsyncMock(return_value=principal),
    )
    monkeypatch.setattr(target_analysis._cfg, "get_int", get_int)
    monkeypatch.setattr(
        target_analysis._cfg,
        "get_str",
        AsyncMock(return_value=str(tmp_path)),
    )
    with pytest.raises(TargetAnalysisError, match="digest"):
        await _stage_icuhub_source(
            "target-1",
            {"icuhub_connection_id": "conn-1"},
        )
    assert not (tmp_path / "target-1").exists()


@pytest.mark.asyncio
async def test_icuhub_source_ingestion_without_principal_is_rejected_without_rest_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    reached_client = False

    class _Client:
        async def source_archive(self, *_args: Any, **_kwargs: Any) -> IcuHubSourceArchive:
            nonlocal reached_client
            reached_client = True
            raise AssertionError("unauthorized source request reached ICUHUB")

    monkeypatch.setattr(target_analysis, "IcuHubClient", _Client)
    monkeypatch.setattr(
        target_analysis,
        "current_icuhub_call_principal",
        AsyncMock(return_value=None),
    )
    with pytest.raises(TargetAnalysisError, match="active personal grant"):
        await _stage_icuhub_source(
            "target-1",
            {"icuhub_connection_id": "conn-1"},
        )
    assert reached_client is False
