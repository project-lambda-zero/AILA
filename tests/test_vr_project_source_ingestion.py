"""VR project archive and patched build-from-source ingestion."""
from __future__ import annotations

import io
import json
import types
import zipfile
from collections.abc import Generator
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException, UploadFile
from sqlmodel import select
from starlette.requests import Request

from aila.api.limiter import limiter
from aila.modules.vr import api_router
from aila.modules.vr.contracts.project import InputSource, TargetIngestionSpec
from aila.modules.vr.db_models import (
    VRInvestigationRecord,
    VRProjectRecord,
    VRTargetRecord,
    VRWorkspaceRecord,
)
from aila.modules.vr.services import target_staging
from aila.platform.contracts.auth import AuthContext, TeamContext
from aila.platform.services.source_materialization import MaterializedSource
from aila.platform.services.team_scope import team_context_scope
from aila.storage.database import async_session_scope
from aila.storage.db_models import ManagedSystemRecord


@pytest.fixture(autouse=True)
def _reset_slowapi_limiter() -> Generator[None, None, None]:
    was_enabled = limiter.enabled
    limiter.enabled = False
    limiter.reset()
    try:
        yield
    finally:
        limiter.enabled = was_enabled
        limiter.reset()


def _archive(members: dict[str, bytes]) -> bytes:
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        for name, content in members.items():
            archive.writestr(name, content)
    return output.getvalue()


def _request() -> Request:
    return Request({
        "type": "http",
        "method": "POST",
        "path": "/projects/upload",
        "headers": [],
        "client": (f"test-{uuid4().hex}", 123),
        "server": ("testserver", 80),
        "app": types.SimpleNamespace(state=types.SimpleNamespace(platform=None)),
    })


def _auth(team: str) -> AuthContext:
    return AuthContext(user_id="project-user", role="operator", auth_type="user", team_id=team)


_ROUTER = api_router.create_vr_router()


def _endpoint(path: str):
    for route in _ROUTER.routes:
        if getattr(route, "path", None) == path and "POST" in getattr(route, "methods", set()):
            return getattr(route, "endpoint")
    raise AssertionError(f"route {path} missing")


class _Config:
    def __init__(self, root: Path) -> None:
        self.root = root

    async def get_str(self, key: str) -> str:
        assert key == "source_staging_dir"
        return str(self.root)

    async def get_int(self, _key: str) -> int:
        return 1024 * 1024


class _Queue:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    async def submit(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        return types.SimpleNamespace(task_id="task-1")


async def _seed(team: str) -> tuple[str, int]:
    async with async_session_scope() as session:
        workspace = VRWorkspaceRecord(  # type: ignore[call-arg]
            team_id=team,
            name="source project",
            slug=f"source-{uuid4().hex[:8]}",
        )
        system = ManagedSystemRecord(  # type: ignore[call-arg]
            team_id=team,
            name="analysis",
            host="127.0.0.1",
            username="operator",
        )
        session.add(workspace)
        session.add(system)
        await session.commit()
        assert system.id is not None
        return workspace.id, system.id


def _payload(workspace_id: str, system_id: int, *, icuhub: bool = False) -> dict[str, Any]:
    target: dict[str, Any] = {
        "input_source": "icuhub" if icuhub else "source_archive",
        "target_class": "native",
        "build_artifact": "build/vulnerable",
    }
    if icuhub:
        target.update({
            "icuhub_connection_id": "conn-1",
            "icuhub_repository": "owner/repo",
        })
    return {
        "name": "archive reproduction",
        "workspace_id": workspace_id,
        "target": target,
        "patched_target": {
            "input_source": "source_archive",
            "target_class": "native",
            "build_artifact": "build/patched",
        },
        "analysis_system_id": system_id,
    }


@pytest.mark.usefixtures("test_db")
async def test_patched_archive_without_patched_target_is_rejected(tmp_path: Path) -> None:
    team = f"team-{uuid4().hex[:8]}"
    workspace_id, system_id = await _seed(team)
    body = _payload(workspace_id, system_id)
    body["patched_target"] = None
    with pytest.raises(HTTPException, match="without its corresponding target") as caught:
        await _endpoint("/projects/upload")(
            request=_request(),
            payload=json.dumps(body),
            target_archive=UploadFile(
                filename="vulnerable.zip",
                file=io.BytesIO(_archive({"repo/vulnerable.c": b"old"})),
            ),
            patched_archive=UploadFile(
                filename="orphan.zip",
                file=io.BytesIO(_archive({"repo/patched.c": b"new"})),
            ),
            auth=_auth(team),
        )
    assert caught.value.status_code == 422
    assert list(tmp_path.iterdir()) == []


@pytest.mark.usefixtures("test_db")
async def test_multipart_project_persists_bounded_vulnerable_and_patched_archives(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    team = f"team-{uuid4().hex[:8]}"
    workspace_id, system_id = await _seed(team)
    auth = _auth(team)
    queue = _Queue()
    monkeypatch.setattr(api_router, "_cfg", _Config(tmp_path))
    monkeypatch.setattr(api_router, "_root_icuhub_grant", AsyncMock(return_value=None))
    monkeypatch.setattr("aila.api.deps.get_task_queue", lambda _module, _request: queue)

    with team_context_scope(TeamContext.from_auth(auth)):
        created = await _endpoint("/projects/upload")(
            request=_request(),
            payload=json.dumps(_payload(workspace_id, system_id)),
            target_archive=UploadFile(
                filename="vulnerable.zip",
                file=io.BytesIO(_archive({"repo/vulnerable.c": b"old"})),
            ),
            patched_archive=UploadFile(
                filename="patched.zip",
                file=io.BytesIO(_archive({"repo/patched.c": b"new"})),
            ),
            auth=auth,
        )
    assert created.data.target_id
    assert created.data.patched_target_id
    assert len(queue.calls) == 1

    async with async_session_scope() as session:
        targets = (await session.exec(select(VRTargetRecord))).all()
        assert len(targets) == 2
        for target in targets:
            descriptor = json.loads(target.descriptor_json)
            assert descriptor["source_type"] == "archive"
            assert descriptor["source_archive_size_bytes"] > 0
            assert len(descriptor["source_archive_sha256"]) == 64
            assert Path(descriptor["source_path"]).is_relative_to(tmp_path / target.id / "1")
        projects = (await session.exec(select(VRProjectRecord))).all()
        assert len(projects) == 1


@pytest.mark.usefixtures("test_db")
async def test_project_queue_failure_returns_503_and_existing_reenqueue_recovers(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    team = f"team-{uuid4().hex[:8]}"
    workspace_id, system_id = await _seed(team)
    auth = _auth(team)
    queue = _Queue()
    monkeypatch.setattr(api_router, "_cfg", _Config(tmp_path))
    monkeypatch.setattr(api_router, "_root_icuhub_grant", AsyncMock(return_value=None))
    monkeypatch.setattr("aila.api.deps.get_task_queue", lambda _module, _request: queue)
    original_submit = queue.submit
    submissions = 0

    async def fail_first_submit(**kwargs: Any) -> Any:
        nonlocal submissions
        submissions += 1
        if submissions == 1:
            raise RuntimeError("redis unavailable")
        return await original_submit(**kwargs)

    monkeypatch.setattr(queue, "submit", fail_first_submit)
    body = _payload(workspace_id, system_id)
    body["patched_target"] = None
    with team_context_scope(TeamContext.from_auth(auth)):
        with pytest.raises(HTTPException) as caught:
            await _endpoint("/projects/upload")(
                request=_request(),
                payload=json.dumps(body),
                target_archive=UploadFile(
                    filename="vulnerable.zip",
                    file=io.BytesIO(_archive({"repo/vulnerable.c": b"old"})),
                ),
                patched_archive=None,
                auth=auth,
            )
    assert caught.value.status_code == 503
    investigation_id = caught.value.detail["investigation_id"]
    assert caught.value.detail["retry"].endswith("/re-enqueue")

    async with async_session_scope() as session:
        investigation = await session.get(VRInvestigationRecord, investigation_id)
        assert investigation is not None
        assert investigation.status == "failed"
        assert investigation.auto_pilot is True
        project = await session.get(VRProjectRecord, investigation.project_id)
        assert project is not None
        assert project.status == "failed"
        target = await session.get(VRTargetRecord, project.target_id)
        assert target is not None
        descriptor = json.loads(target.descriptor_json)
        assert Path(descriptor["source_path"]).is_dir()

    with team_context_scope(TeamContext.from_auth(auth)):
        recovered = await _endpoint("/investigations/{investigation_id}/re-enqueue")(
            request=_request(),
            investigation_id=investigation_id,
            body=None,
            auth=auth,
        )
    assert recovered.data.status.value == "created"
    assert submissions == 2
    assert queue.calls[0]["kwargs"] == {"investigation_id": investigation_id}


@pytest.mark.usefixtures("test_db")
async def test_archive_failure_persists_no_project_or_target(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    team = f"team-{uuid4().hex[:8]}"
    workspace_id, system_id = await _seed(team)
    monkeypatch.setattr(api_router, "_cfg", _Config(tmp_path))
    with pytest.raises(HTTPException):
        await _endpoint("/projects/upload")(
            request=_request(),
            payload=json.dumps(_payload(workspace_id, system_id)),
            target_archive=UploadFile(
                filename="evil.zip",
                file=io.BytesIO(_archive({"../escape": b"bad"})),
            ),
            patched_archive=None,
            auth=_auth(team),
        )
    async with async_session_scope() as session:
        assert (await session.exec(select(VRTargetRecord))).all() == []
        assert (await session.exec(select(VRProjectRecord))).all() == []


@pytest.mark.usefixtures("test_db")
async def test_grant_failure_rolls_back_staged_project_archives_without_rows(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    team = f"team-{uuid4().hex[:8]}"
    workspace_id, system_id = await _seed(team)
    monkeypatch.setattr(api_router, "_cfg", _Config(tmp_path))
    monkeypatch.setattr(
        api_router,
        "_root_icuhub_grant",
        AsyncMock(side_effect=HTTPException(status_code=403, detail="grant inactive")),
    )
    with pytest.raises(HTTPException):
        await _endpoint("/projects/upload")(
            request=_request(),
            payload=json.dumps(_payload(workspace_id, system_id, icuhub=True)),
            target_archive=None,
            patched_archive=UploadFile(
                filename="patched.zip",
                file=io.BytesIO(_archive({"repo/patched.c": b"new"})),
            ),
            auth=_auth(team),
        )
    async with async_session_scope() as session:
        assert (await session.exec(select(VRTargetRecord))).all() == []
        assert (await session.exec(select(VRProjectRecord))).all() == []
    assert list(tmp_path.glob("*/1")) == []


def test_json_project_cannot_inject_archive_staging_path() -> None:
    spec = TargetIngestionSpec(
        input_source=InputSource.SOURCE_ARCHIVE,
        upload_filename="source.zip",
        upload_sha256="a" * 64,
        source_archive_size_bytes=10,
        source_path="/untrusted",
    )
    with pytest.raises(ValueError, match="multipart"):
        api_router._descriptor_from_spec(spec)


def test_project_icuhub_descriptor_is_canonical() -> None:
    spec = TargetIngestionSpec(
        input_source=InputSource.ICUHUB,
        icuhub_connection_id="conn-1",
        icuhub_repository="nested/group/project",
        vulnerable_ref="release/1.0",
        build_artifact="build/target",
    )
    descriptor = json.loads(api_router._descriptor_from_spec(spec))
    assert descriptor["source_type"] == "icuhub"
    assert descriptor["icuhub_connection_id"] == "conn-1"
    assert descriptor["icuhub_repository"] == "nested/group/project"
    assert descriptor["ref"] == "release/1.0"
    assert "repo_url" not in descriptor


class _BuildIngestion:
    def __init__(self) -> None:
        self.source: tuple[Path, str] | None = None
        self.build: tuple[str, str] | None = None

    async def ingest_source_tree(self, _integration: dict[str, Any], root: Path, key: str) -> str:
        self.source = (root, key)
        return "/remote/source"

    async def build_from_source(self, *, integration: dict[str, Any], source_dir: str, build_command: str) -> None:
        self.build = (source_dir, build_command)


@pytest.mark.asyncio
async def test_archive_build_from_source_uses_validated_tree(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    root = tmp_path / "target-1" / "1" / "src" / "repo"
    root.mkdir(parents=True)
    (root / "main.c").write_text("int main(){}")
    descriptor = {
        "source_type": "archive",
        "input_source": "source_archive",
        "source_generation": 1,
        "source_path": str(root),
        "build_artifact": "build/target",
        "build_command": "make",
    }
    snapshot = target_staging._TargetSnapshot("target-1", descriptor, None)
    spec = target_staging._primary_spec(snapshot)
    monkeypatch.setattr(target_staging._cfg, "get_str", AsyncMock(return_value=str(tmp_path)))
    ingestion = _BuildIngestion()
    path, _provenance = await target_staging._ingest(ingestion, {}, spec, descriptor)  # type: ignore[arg-type]
    assert path == "/remote/source/build/target"
    assert ingestion.source == (root, "target-1/1")
    assert ingestion.build == ("/remote/source", "make")


@pytest.mark.asyncio
async def test_project_icuhub_build_records_resolved_ref_without_git(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    root = tmp_path / "target-1" / "1" / "src" / "repo"
    root.mkdir(parents=True)
    staged = MaterializedSource(
        source_path=str(root),
        generation_dir=root.parents[1],
        archive_sha256="a" * 64,
        archive_size_bytes=100,
        resolved_ref="b" * 40,
    )
    monkeypatch.setattr(target_staging, "stage_icuhub_source_archive", AsyncMock(return_value=staged))
    monkeypatch.setattr(target_staging, "current_icuhub_call_principal", AsyncMock(return_value=object()))
    monkeypatch.setattr(target_staging._cfg, "get_str", AsyncMock(return_value=str(tmp_path)))
    monkeypatch.setattr(target_staging._cfg, "get_int", AsyncMock(return_value=1024 * 1024))
    descriptor = {
        "source_type": "icuhub",
        "input_source": "icuhub",
        "source_generation": 1,
        "icuhub_connection_id": "conn-1",
        "ref": "main",
        "build_artifact": "build/target",
    }
    snapshot = target_staging._TargetSnapshot("target-1", descriptor, None)
    spec = target_staging._primary_spec(snapshot)
    ingestion = _BuildIngestion()
    path, provenance = await target_staging._ingest(ingestion, {}, spec, descriptor)  # type: ignore[arg-type]
    assert path == "/remote/source/build/target"
    assert provenance["resolved_ref"] == "b" * 40
    assert provenance["source_archive_sha256"] == "a" * 64


@pytest.mark.asyncio
async def test_vulnerable_and_patched_icuhub_builds_allow_default_refs(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    descriptors = [
        {
            "source_type": "icuhub",
            "input_source": "icuhub",
            "source_generation": 1,
            "icuhub_connection_id": "conn-vulnerable",
            "icuhub_repository": "group/vulnerable",
            "build_artifact": "build/vulnerable",
            "build_command": "make vulnerable",
        },
        {
            "source_type": "icuhub",
            "input_source": "icuhub",
            "source_generation": 1,
            "icuhub_connection_id": "conn-patched",
            "icuhub_repository": "nested/group/patched",
            "build_artifact": "build/patched",
            "build_command": "make patched",
        },
    ]

    async def materialize(target_id: str, descriptor: dict[str, Any], **_kwargs: Any) -> MaterializedSource:
        root = tmp_path / target_id / "1" / "src" / "repo"
        root.mkdir(parents=True, exist_ok=True)
        return MaterializedSource(
            source_path=str(root),
            generation_dir=root.parents[1],
            archive_sha256="a" * 64,
            archive_size_bytes=100,
            resolved_ref="d" * 40,
            repository=descriptor["icuhub_repository"],
        )

    stage = AsyncMock(side_effect=materialize)
    monkeypatch.setattr(target_staging, "stage_icuhub_source_archive", stage)
    monkeypatch.setattr(target_staging, "current_icuhub_call_principal", AsyncMock(return_value=object()))
    monkeypatch.setattr(target_staging._cfg, "get_str", AsyncMock(return_value=str(tmp_path)))
    monkeypatch.setattr(target_staging._cfg, "get_int", AsyncMock(return_value=1024 * 1024))

    primary_snapshot = target_staging._TargetSnapshot("target-vulnerable", descriptors[0], None)
    patched_snapshot = target_staging._TargetSnapshot("target-patched", descriptors[1], None)
    primary = target_staging._primary_spec(primary_snapshot)
    patched = target_staging._patched_spec(patched_snapshot, primary)
    assert patched is not None
    assert primary.ref is None
    assert patched.ref is None
    assert (patched.icuhub_connection_id, patched.icuhub_repository) == (
        "conn-patched",
        "nested/group/patched",
    )

    ingestion = _BuildIngestion()
    primary_path, _ = await target_staging._ingest(ingestion, {}, primary, descriptors[0])  # type: ignore[arg-type]
    patched_path, _ = await target_staging._ingest(ingestion, {}, patched, descriptors[1])  # type: ignore[arg-type]
    assert primary_path == "/remote/source/build/vulnerable"
    assert patched_path == "/remote/source/build/patched"
    assert [call.args[1]["icuhub_connection_id"] for call in stage.await_args_list] == [
        "conn-vulnerable",
        "conn-patched",
    ]
    assert all("ref" not in call.args[1] for call in stage.await_args_list)
