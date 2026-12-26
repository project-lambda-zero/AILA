from __future__ import annotations

import hashlib
import importlib
import io
import json
import zipfile
from pathlib import Path
from types import ModuleType
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from pydantic import SecretStr

from aila.modules.malware.agents.malware_researcher import _applicable_servers_for_kind
from aila.modules.malware.contracts import MalwareTargetCreate
from aila.modules.malware.contracts.target import TargetKind as MalwareTargetKind
from aila.modules.malware.services.mcp_registry import MODULE_CAPABILITIES
from aila.modules.vr.contracts import VRTargetCreate
from aila.modules.vr.contracts.target import TargetKind as VRTargetKind
from aila.platform.services import icuhub as icuhub_client_module
from aila.platform.services import icuhub_source
from aila.platform.services.icuhub import ICUHUBSettings

_RESOLVED_REF = "d" * 40


def _module(module_id: str) -> ModuleType:
    return importlib.import_module(f"aila.modules.{module_id}.services.target_analysis")


def _zip_bytes(members: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, content in members.items():
            archive.writestr(name, content)
    return buffer.getvalue()


def _service(module: ModuleType, audit_forward: AsyncMock) -> Any:
    audit = MagicMock()
    audit.forward = audit_forward
    return module.TargetAnalysisService(
        rea=MagicMock(),
        reverser_belt=MagicMock(),
        audit_mcp=audit,
        android_mcp=MagicMock(),
    )


def _patch_artifact_root(monkeypatch: pytest.MonkeyPatch, module: ModuleType, root: Path) -> None:
    async def resolve_root() -> Path:
        return root

    monkeypatch.setattr(module, "_resolve_artifact_root", resolve_root)


def _install_icuhub(
    monkeypatch: pytest.MonkeyPatch,
    archive_bytes: bytes,
    requests: list[httpx.Request],
    *,
    max_uncompressed_bytes: int = 1024 * 1024,
    max_members: int = 100,
) -> None:
    resolved = ICUHUBSettings(
        enabled=True,
        credential=SecretStr("worker-token"),
        credential_configured=True,
        source_archive_max_bytes=1024 * 1024,
        source_archive_max_uncompressed_bytes=max_uncompressed_bytes,
        source_archive_max_members=max_members,
    )

    async def resolve_settings() -> ICUHUBSettings:
        return resolved

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(
            200,
            content=archive_bytes,
            headers={
                "Content-Type": "application/zip",
                "Content-Disposition": 'attachment; filename="repository.zip"',
                "X-ICUHUB-Resolved-Ref": _RESOLVED_REF,
                "X-ICUHUB-Sha256": hashlib.sha256(archive_bytes).hexdigest(),
                "X-ICUHUB-Repository": "group/project",
            },
        )

    def build_client(_: ICUHUBSettings) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(handler))

    monkeypatch.setattr(icuhub_source, "resolve_icuhub_settings", resolve_settings)
    monkeypatch.setattr(icuhub_client_module, "build_icuhub_http_client", build_client)


@pytest.mark.asyncio
@pytest.mark.parametrize("module_id", ["vr", "malware"])
async def test_icuhub_archive_bytes_are_extracted_and_indexed(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    module_id: str,
) -> None:
    module = _module(module_id)
    _patch_artifact_root(monkeypatch, module, tmp_path / "artifacts")
    source_bytes = b"print('archive reached audit-mcp')\n"
    archive_bytes = _zip_bytes({"repository/src/sample.py": source_bytes})
    requests: list[httpx.Request] = []
    _install_icuhub(monkeypatch, archive_bytes, requests)
    indexed_paths: list[Path] = []

    async def forward(**kwargs: Any) -> dict[str, Any]:
        assert kwargs["action"] == "index_codebase"
        indexed_path = Path(kwargs["path"])
        indexed_paths.append(indexed_path)
        assert (indexed_path / "src" / "sample.py").read_bytes() == source_bytes
        return {"status": "ready", "index_id": f"idx-{module_id}"}

    audit_forward = AsyncMock(side_effect=forward)
    service = _service(module, audit_forward)
    monkeypatch.setattr(service, "_poll_audit_mcp", AsyncMock())

    handles, language, secondaries = await service._ingest_source_repo(  # noqa: SLF001
        "target-1",
        {
            "icuhub_connection_id": "connection-1",
            "icuhub_repository": "group/project",
            "ref": "main",
        },
    )

    assert len(indexed_paths) == 1
    assert handles["audit_mcp_index_id"] == f"idx-{module_id}"
    assert handles["mcp_path"] == str(indexed_paths[0])
    assert handles["source_origin"] == "icuhub"
    assert handles["icuhub_connection_id"] == "connection-1"
    assert handles["icuhub_repository"] == "group/project"
    assert handles["icuhub_requested_ref"] == "main"
    assert handles["icuhub_resolved_ref"] == _RESOLVED_REF
    assert handles["icuhub_archive_sha256"] == hashlib.sha256(archive_bytes).hexdigest()
    assert handles["icuhub_archive_size_bytes"] == len(archive_bytes)
    assert handles["ref"] == _RESOLVED_REF
    assert "repo_url" not in handles
    assert language == "python"
    assert secondaries == []
    assert json.loads(requests[0].content) == {"repository": "group/project", "ref": "main"}
    assert requests[0].headers["Authorization"] == "Bearer worker-token"
    staging_dir = indexed_paths[0].parent.parent
    assert list(staging_dir.glob(".icuhub-download-*")) == []
    assert list(staging_dir.rglob("*.partial")) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("module_id", ["vr", "malware"])
@pytest.mark.parametrize("limit_kind", ["uncompressed", "members"])
async def test_icuhub_ingestion_enforces_platform_archive_limits(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    module_id: str,
    limit_kind: str,
) -> None:
    module = _module(module_id)
    _patch_artifact_root(monkeypatch, module, tmp_path / "artifacts")
    archive_bytes = _zip_bytes({"repository/a.py": b"x" * 2048, "repository/b.py": b"y"})
    requests: list[httpx.Request] = []
    limits = (
        {"max_uncompressed_bytes": 1024, "max_members": 100}
        if limit_kind == "uncompressed"
        else {"max_uncompressed_bytes": 1024 * 1024, "max_members": 1}
    )
    _install_icuhub(monkeypatch, archive_bytes, requests, **limits)
    audit_forward = AsyncMock()
    service = _service(module, audit_forward)

    match = "uncompressed-size limit" if limit_kind == "uncompressed" else "member limit"
    with pytest.raises(module.TargetAnalysisError, match=match):
        await service._ingest_source_repo(  # noqa: SLF001
            "target-1", {"icuhub_connection_id": "connection-1"},
        )
    audit_forward.assert_not_awaited()
    assert not (tmp_path / "artifacts" / "target-1" / "icuhub-source" / "src").exists()
    assert list((tmp_path / "artifacts").rglob("*.partial")) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("module_id", ["vr", "malware"])
@pytest.mark.parametrize(
    ("descriptor", "match"),
    [
        ({}, "repo_url or icuhub_connection_id"),
        ({"icuhub_connection_id": " "}, "must be a non-empty string"),
        ({"icuhub_repository": "group/project"}, "icuhub_connection_id is required"),
        (
            {"repo_url": "https://git.invalid/repo.git", "icuhub_connection_id": "c1"},
            "mutually exclusive",
        ),
    ],
)
async def test_source_descriptor_validation(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    module_id: str,
    descriptor: dict[str, Any],
    match: str,
) -> None:
    module = _module(module_id)
    _patch_artifact_root(monkeypatch, module, tmp_path / "artifacts")
    service = _service(module, AsyncMock())
    with pytest.raises(module.TargetAnalysisError, match=match):
        await service._ingest_source_repo("target-1", descriptor)  # noqa: SLF001


@pytest.mark.asyncio
@pytest.mark.parametrize("module_id", ["vr", "malware"])
@pytest.mark.parametrize("remote_url", [False, True])
async def test_existing_repo_url_ingestion_remains_unchanged(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    module_id: str,
    remote_url: bool,
) -> None:
    module = _module(module_id)
    repo_dir = tmp_path / "repo"
    repo_dir.mkdir()
    (repo_dir / "main.py").write_text("print('existing flow')\n", encoding="utf-8")
    repo_url = "https://git.invalid/group/project.git" if remote_url else str(repo_dir)

    async def forward(**kwargs: Any) -> dict[str, Any]:
        if kwargs["action"] == "clone_repo":
            assert remote_url
            assert kwargs["repo_url"] == repo_url
            assert kwargs["ref"] == "v1"
            return {"status": "ready", "path": str(repo_dir)}
        assert kwargs["action"] == "index_codebase"
        assert kwargs["path"] == str(repo_dir)
        return {"status": "ready", "index_id": "idx-existing"}

    audit_forward = AsyncMock(side_effect=forward)
    service = _service(module, audit_forward)
    monkeypatch.setattr(service, "_poll_audit_mcp", AsyncMock())
    materialize = AsyncMock()
    monkeypatch.setattr(module, "materialize_icuhub_source_archive", materialize)

    handles, language, _ = await service._ingest_source_repo(  # noqa: SLF001
        "target-1", {"repo_url": repo_url, "ref": "v1"},
    )

    materialize.assert_not_awaited()
    assert handles["repo_url"] == repo_url
    assert handles["ref"] == "v1"
    assert handles["mcp_path"] == str(repo_dir)
    assert handles["audit_mcp_index_id"] == "idx-existing"
    assert "source_origin" not in handles
    assert language == "python"
    assert audit_forward.await_count == (2 if remote_url else 1)


def test_target_create_contracts_accept_icuhub_without_repo_url() -> None:
    descriptor = {"icuhub_connection_id": "c1", "icuhub_repository": "group/project"}
    vr = VRTargetCreate(
        workspace_id="w1", display_name="VR source", kind=VRTargetKind.SOURCE_REPO, descriptor=descriptor,
    )
    malware = MalwareTargetCreate(
        workspace_id="w1", display_name="Malware source", kind=MalwareTargetKind.SOURCE_REPO, descriptor=descriptor,
    )
    assert vr.descriptor["icuhub_connection_id"] == "c1"
    assert malware.kind.value == "source_repo"
    assert "repo_url" not in malware.descriptor
    assert _applicable_servers_for_kind("source_repo") == {"audit_mcp"}
    assert MODULE_CAPABILITIES["source_repo"] == ("source_audit",)
