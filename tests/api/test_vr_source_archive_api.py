"""End-to-end VR source archive upload and latest-generation scheduling tests."""

from __future__ import annotations

import io
import json
import tarfile
import types
import zipfile
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException, UploadFile
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from aila.api.auth import AuthContext, TeamContext
from aila.modules.vr import api_router as vr_api
from aila.modules.vr.contracts.target import TargetKind, VRTargetCreate
from aila.modules.vr.db_models import VRTargetRecord, VRWorkspaceRecord
from aila.modules.vr.services import target_analysis
from aila.modules.vr.services.stage_tracker import parse_stages
from aila.modules.vr.services.target_analysis import TargetAnalysisService
from aila.platform.contracts.target_stages import StageState
from aila.platform.services.team_scope import team_context_scope
from aila.storage.database import async_session_scope

_REQ = types.SimpleNamespace(app=types.SimpleNamespace(state=types.SimpleNamespace(platform=None)))


class _Queue:
    def __init__(self) -> None:
        self.submissions: list[dict[str, Any]] = []
        self.staging_root: Path | None = None

    async def submit(self, **kwargs: Any) -> types.SimpleNamespace:
        self.submissions.append(kwargs)
        return types.SimpleNamespace(task_id=f"task-{uuid4().hex}")


class _Bridge:
    async def forward(self, *, action: str, **_kwargs: Any) -> dict[str, Any]:
        assert action == "index_codebase"
        return {"status": "ready", "index_id": "archive-index"}


def _endpoint():
    for route in vr_api.create_vr_router().routes:
        if (
            getattr(route, "path", None) == "/targets/{target_id}/upload"
            and "POST" in getattr(route, "methods", set())
        ):
            return getattr(route, "endpoint")
    raise AssertionError("VR target upload route is not registered")


def _create_endpoint():
    for route in vr_api.create_vr_router().routes:
        if (
            getattr(route, "path", None) == "/targets"
            and "POST" in getattr(route, "methods", set())
        ):
            return getattr(route, "endpoint")
    raise AssertionError("VR target creation route is not registered")


def _auth(team: str) -> AuthContext:
    return AuthContext(
        user_id="archive-operator",
        role="operator",
        auth_type="user",
        team_id=team,
    )


async def _call(endpoint, target_id: str, name: str, payload: bytes, auth: AuthContext):
    upload = UploadFile(filename=name, file=io.BytesIO(payload))
    with team_context_scope(TeamContext.from_auth(auth)):
        return await endpoint(
            request=_REQ,
            target_id=target_id,
            file=upload,
            auth=auth,
        )


def _archive(name: str, members: dict[str, bytes]) -> bytes:
    output = io.BytesIO()
    if name.endswith(".zip"):
        with zipfile.ZipFile(output, "w") as archive:
            for member, data in members.items():
                archive.writestr(member, data)
    else:
        mode = "w:gz" if name.endswith((".tar.gz", ".tgz")) else "w"
        with tarfile.open(fileobj=output, mode=mode) as archive:
            for member, data in members.items():
                info = tarfile.TarInfo(member)
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
    return output.getvalue()


async def _seed_workspace(team: str) -> str:
    async with async_session_scope() as session:
        workspace = VRWorkspaceRecord(
            team_id=team,
            name="archive-test",
            slug=f"archive-{uuid4().hex[:8]}",
        )
        session.add(workspace)
        await session.commit()
        return workspace.id


async def _seed(
    team: str,
    descriptor: dict[str, Any],
    *,
    stage_state: StageState | None = None,
) -> str:
    workspace_id = await _seed_workspace(team)
    async with async_session_scope() as session:
        stages = parse_stages(None)
        if stage_state is not None:
            for stage_name, status_obj in stages.all_stages():
                status_obj.state = stage_state
                stages.set(stage_name, status_obj)
        target = VRTargetRecord(
            team_id=team,
            workspace_id=workspace_id,
            display_name="archive-target",
            kind="source_repo",
            descriptor_json=json.dumps(descriptor),
            mcp_handles_json=json.dumps({"audit_mcp_index_id": "stale-index"}),
            analysis_stages_json=stages.model_dump_json(),
        )
        session.add(target)
        await session.commit()
        return target.id


async def _target(target_id: str) -> VRTargetRecord:
    async with async_session_scope() as session:
        row = await session.get(VRTargetRecord, target_id)
        assert row is not None
        return row


@pytest.fixture
def queue(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> _Queue:
    recording = _Queue()
    recording.staging_root = tmp_path
    limits = {
        "upload_max_bytes": 1024 * 1024,
        "source_archive_max_uncompressed_bytes": 1024 * 1024,
        "source_archive_max_members": 100,
    }

    class _Config:
        async def get_str(self, key: str) -> str:
            assert key == "source_staging_dir"
            return str(tmp_path)

        async def get_int(self, key: str) -> int:
            return limits[key]

    monkeypatch.setattr(vr_api, "_cfg", _Config())
    monkeypatch.setattr(target_analysis, "_cfg", _Config())
    monkeypatch.setattr(
        "aila.api.deps.get_task_queue",
        lambda _module_id, _request: recording,
    )
    monkeypatch.setattr(
        "aila.modules.vr._task_queue.default_task_queue",
        lambda: recording,
    )
    return recording


@pytest.mark.usefixtures("test_db")
@pytest.mark.parametrize(
    "descriptor",
    [
        {
            "source_type": "archive",
            "source_archive_name": "source.zip",
            "source_archive_sha256": "a" * 64,
            "source_archive_size_bytes": 123,
            "source_path": "/srv/stolen-source",
        },
        {"source_type": "pending", "source_path": "/srv/stolen-source"},
        {"repo_url": "/srv/stolen-source"},
        {"repo_url": "file:///srv/stolen-source"},
    ],
    ids=["archive", "source_path", "local_git", "file_git"],
)
async def test_public_target_creation_rejects_server_staging_and_local_git(
    descriptor: dict[str, Any],
    queue: _Queue,
) -> None:
    team = f"team-{uuid4().hex[:8]}"
    workspace_id = await _seed_workspace(team)
    auth = _auth(team)
    body = VRTargetCreate(
        workspace_id=workspace_id,
        display_name="untrusted source",
        kind=TargetKind.SOURCE_REPO,
        descriptor=descriptor,
    )
    with team_context_scope(TeamContext.from_auth(auth)):
        with pytest.raises(HTTPException) as caught:
            await _create_endpoint()(
                request=_REQ,
                body=body,
                auth=auth,
            )
    assert caught.value.status_code == 422
    assert queue.submissions == []


@pytest.mark.usefixtures("test_db")
async def test_pending_public_target_still_accepts_trusted_upload(queue: _Queue) -> None:
    team = f"team-{uuid4().hex[:8]}"
    workspace_id = await _seed_workspace(team)
    auth = _auth(team)
    body = VRTargetCreate(
        workspace_id=workspace_id,
        display_name="pending source",
        kind=TargetKind.SOURCE_REPO,
        descriptor={},
    )
    with team_context_scope(TeamContext.from_auth(auth)):
        created = await _create_endpoint()(
            request=_REQ,
            body=body,
            auth=auth,
        )
    assert created.data.descriptor["source_type"] == "pending"
    assert created.meta == {"status": "awaiting_source_archive"}
    assert queue.submissions == []

    result = await _call(
        _endpoint(),
        created.data.id,
        "new.zip",
        _archive("new.zip", {"project/new.c": b"new"}),
        auth,
    )
    assert result.data["task_id"] is not None
    descriptor = json.loads((await _target(created.data.id)).descriptor_json)
    assert descriptor["source_type"] == "archive"
    assert descriptor["source_generation"] == 1
    assert queue.staging_root is not None
    assert Path(descriptor["source_path"]).is_relative_to(
        queue.staging_root / created.data.id / "1",
    )
    assert len(queue.submissions) == 1


@pytest.mark.usefixtures("test_db")
@pytest.mark.parametrize("suffix", [".zip", ".tar", ".tar.gz", ".tgz"])
@pytest.mark.parametrize("legacy_source", ["git", "icuhub"])
async def test_archive_formats_replace_legacy_sources_and_survive_ingestion(
    suffix: str,
    legacy_source: str,
    queue: _Queue,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    team = f"team-{uuid4().hex[:8]}"
    legacy = (
        {"repo_url": "https://example.com/old.git", "resolved_ref": "old-git"}
        if legacy_source == "git"
        else {
            "icuhub_connection_id": "legacy-connection",
            "icuhub_repository": "org/repo",
            "icuhub_resolved_ref": "old-icuhub",
        }
    )
    target_id = await _seed(team, legacy)
    filename = f"source{suffix}"
    result = await _call(
        _endpoint(),
        target_id,
        filename,
        _archive(filename, {"project/src/main.c": b"int main(){}"}),
        _auth(team),
    )
    assert result.data["task_id"] is not None
    assert result.data["source_generation"] == 2
    assert len(queue.submissions) == 1
    assert queue.submissions[0]["kwargs"] == {"target_id": target_id}

    row = await _target(target_id)
    descriptor = json.loads(row.descriptor_json)
    handles = json.loads(row.mcp_handles_json)
    assert descriptor["source_type"] == "archive"
    assert descriptor["source_archive_name"] == filename
    assert len(descriptor["source_archive_sha256"]) == 64
    assert descriptor["source_archive_size_bytes"] > 0
    assert "repo_url" not in descriptor
    assert "icuhub_connection_id" not in descriptor
    assert "icuhub_resolved_ref" not in descriptor
    assert "resolved_ref" not in descriptor
    source_root = Path(descriptor["source_path"])
    assert (source_root / "src" / "main.c").read_bytes() == b"int main(){}"
    assert handles["source_origin"] == "archive"
    assert handles["source_archive_filename"] == filename
    assert handles["source_generation"] == 2
    assert "audit_mcp_index_id" not in handles

    service = TargetAnalysisService(
        rea=object(),
        reverser_belt=object(),
        audit_mcp=_Bridge(),
        android_mcp=object(),
    )
    monkeypatch.setattr(service, "_poll_audit_mcp", AsyncMock())
    monkeypatch.setattr(
        target_analysis,
        "_detect_primary_language_from_path",
        lambda _path: ("c", []),
    )
    ingested, _language, _secondary = await service._ingest_source_repo(
        target_id,
        descriptor,
    )
    assert ingested["source_archive_filename"] == filename
    assert ingested["source_archive_sha256"] == descriptor["source_archive_sha256"]
    assert ingested["source_generation"] == 2
    assert ingested["audit_mcp_index_id"] == "archive-index"
    assert "repo_url" not in ingested
    assert "icuhub_connection_id" not in ingested


@pytest.mark.usefixtures("test_db")
async def test_traversal_is_rejected_before_row_or_queue_mutation(
    queue: _Queue,
) -> None:
    team = f"team-{uuid4().hex[:8]}"
    target_id = await _seed(team, {"repo_url": "https://example.com/old.git"})
    before = await _target(target_id)
    snapshot = (
        before.descriptor_json,
        before.mcp_handles_json,
        before.analysis_stages_json,
    )
    with pytest.raises(HTTPException) as caught:
        await _call(
            _endpoint(),
            target_id,
            "evil.zip",
            _archive("evil.zip", {"../escape.txt": b"bad"}),
            _auth(team),
        )
    assert caught.value.status_code == 400
    after = await _target(target_id)
    assert snapshot == (
        after.descriptor_json,
        after.mcp_handles_json,
        after.analysis_stages_json,
    )
    assert queue.submissions == []


@pytest.mark.usefixtures("test_db")
async def test_active_reupload_defers_then_worker_submits_latest_generation(
    queue: _Queue,
) -> None:
    team = f"team-{uuid4().hex[:8]}"
    target_id = await _seed(
        team,
        {"repo_url": "https://example.com/old.git"},
        stage_state=StageState.RUNNING,
    )
    result = await _call(
        _endpoint(),
        target_id,
        "new.zip",
        _archive("new.zip", {"project/new.c": b"new"}),
        _auth(team),
    )
    assert result.data["task_id"] is None
    assert result.data["follow_up"] == "after_active_ingestion"
    assert queue.submissions == []

    # The old StageTracker exits before reconciliation. Model that terminal
    # transition, then prove the latest generation gets its own continuation.
    row = await _target(target_id)
    stages = parse_stages(row.analysis_stages_json)
    for stage_name, status_obj in stages.all_stages():
        status_obj.state = StageState.FAILED
        stages.set(stage_name, status_obj)
    async with async_session_scope() as session:
        locked = await session.get(VRTargetRecord, target_id)
        assert locked is not None
        locked.analysis_stages_json = stages.model_dump_json()
        session.add(locked)
        await session.commit()

    service = TargetAnalysisService(
        rea=object(), reverser_belt=object(), audit_mcp=object(), android_mcp=object(),
    )
    assert await service._reconcile_source_generation(
        target_id,
        ingested_generation=1,
    )
    assert len(queue.submissions) == 1
    assert queue.submissions[0]["kwargs"] == {"target_id": target_id}
    assert queue.submissions[0]["bypass_dedup"] is True


@pytest.mark.usefixtures("test_db")
async def test_done_reupload_resets_stages_and_queues_immediately(queue: _Queue) -> None:
    team = f"team-{uuid4().hex[:8]}"
    target_id = await _seed(
        team,
        {"repo_url": "https://example.com/old.git"},
        stage_state=StageState.DONE,
    )
    result = await _call(
        _endpoint(),
        target_id,
        "new.zip",
        _archive("new.zip", {"project/new.c": b"new"}),
        _auth(team),
    )
    assert result.data["task_id"] is not None
    assert result.data["follow_up"] is None
    assert len(queue.submissions) == 1
    row = await _target(target_id)
    stages = parse_stages(row.analysis_stages_json)
    assert all(status_obj.state == StageState.PENDING for _name, status_obj in stages.all_stages())


@pytest.mark.usefixtures("test_db")
async def test_commit_failure_removes_only_unpublished_generation(
    queue: _Queue,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    team = f"team-{uuid4().hex[:8]}"
    assert queue.staging_root is not None
    previous_root = queue.staging_root / "previous-target" / "1" / "src" / "repo"
    previous_root.mkdir(parents=True)
    (previous_root / "old.c").write_bytes(b"old")
    previous_descriptor = {
        "source_type": "archive",
        "source_generation": 1,
        "source_archive_name": "old.zip",
        "source_archive_sha256": "a" * 64,
        "source_archive_size_bytes": 10,
        "source_path": str(previous_root),
    }
    target_id = await _seed(team, previous_descriptor)
    # Match the route's actual <staging>/<target>/1 layout while retaining the
    # descriptor snapshot as the publication rollback oracle.
    actual_previous = queue.staging_root / target_id / "1" / "src" / "repo"
    actual_previous.mkdir(parents=True)
    (actual_previous / "old.c").write_bytes(b"old")
    previous_descriptor["source_path"] = str(actual_previous)
    async with async_session_scope() as session:
        row = await session.get(VRTargetRecord, target_id)
        assert row is not None
        row.descriptor_json = json.dumps(previous_descriptor)
        session.add(row)
        await session.commit()

    original_commit = AsyncSession.commit
    failed = False

    async def fail_publication_commit(session: AsyncSession) -> None:
        nonlocal failed
        if not failed:
            failed = True
            raise SQLAlchemyError("injected publication commit failure")
        await original_commit(session)

    monkeypatch.setattr(AsyncSession, "commit", fail_publication_commit)
    with pytest.raises(HTTPException) as caught:
        await _call(
            _endpoint(),
            target_id,
            "new.zip",
            _archive("new.zip", {"repo/new.c": b"new"}),
            _auth(team),
        )
    assert caught.value.status_code == 503
    assert failed is True
    assert (actual_previous / "old.c").read_bytes() == b"old"
    assert not (queue.staging_root / target_id / "2").exists()
    assert list((queue.staging_root / target_id).glob(".upload-*")) == []
    row = await _target(target_id)
    assert json.loads(row.descriptor_json) == previous_descriptor
    assert queue.submissions == []


@pytest.mark.usefixtures("test_db")
async def test_queue_failure_is_503_failed_and_retry_reuses_target(
    queue: _Queue,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    team = f"team-{uuid4().hex[:8]}"
    target_id = await _seed(team, {"source_generation": 0})
    submit = AsyncMock(side_effect=RuntimeError("redis unavailable"))
    monkeypatch.setattr(queue, "submit", submit)

    with pytest.raises(HTTPException) as caught:
        await _call(
            _endpoint(),
            target_id,
            "new.zip",
            _archive("new.zip", {"repo/new.c": b"new"}),
            _auth(team),
        )
    assert caught.value.status_code == 503
    assert caught.value.detail["target_id"] == target_id
    row = await _target(target_id)
    assert row.analysis_state == "failed"
    assert "retry the upload or resume analysis" in row.analysis_state_message
    first_descriptor = json.loads(row.descriptor_json)
    assert first_descriptor["source_generation"] == 1
    assert Path(first_descriptor["source_path"]).is_dir()
    async with async_session_scope() as session:
        targets = (await session.exec(
            select(VRTargetRecord).where(VRTargetRecord.workspace_id == row.workspace_id),
        )).all()
        assert [target.id for target in targets] == [target_id]

    monkeypatch.setattr(queue, "submit", AsyncMock(
        return_value=types.SimpleNamespace(task_id="retry-task"),
    ))
    result = await _call(
        _endpoint(),
        target_id,
        "new.zip",
        _archive("new.zip", {"repo/new.c": b"new"}),
        _auth(team),
    )
    assert result.data["target_id"] == target_id
    assert result.data["task_id"] == "retry-task"
    assert result.data["source_generation"] == 2
    async with async_session_scope() as session:
        targets = (await session.exec(
            select(VRTargetRecord).where(VRTargetRecord.workspace_id == row.workspace_id),
        )).all()
        assert [target.id for target in targets] == [target_id]
