"""Provider contracts and bounded source materialization regression matrix."""
from __future__ import annotations

import io
import zipfile
from pathlib import Path

import pytest

from aila.modules.vr.contracts.target import normalize_source_descriptor
from aila.platform.services.icuhub import IcuHubConnectionMetadata
from aila.platform.services.source_materialization import (
    SourceMaterializationError,
    SourceSelectionError,
    normalize_icuhub_repository,
    stage_source_archive_content,
    validate_icuhub_source_selection,
)


def _connection(kind: str, *, status: str = "active") -> IcuHubConnectionMetadata:
    return IcuHubConnectionMetadata(
        connection_id="conn-1",
        kind=kind,
        slug="source",
        display_name="Source",
        status=status,
        allowed_operations=["source_archive"],
    )


@pytest.mark.parametrize(
    ("kind", "repository"),
    [
        ("github", "owner/repo"),
        ("github_enterprise_server", "owner/repo"),
        ("gitlab", "group/project"),
        ("gitlab", "nested/group/project"),
        ("gitlab_self_managed", "nested/group/project"),
        ("bitbucket_cloud", "workspace/repo"),
    ],
)
def test_provider_repository_shapes(kind: str, repository: str) -> None:
    descriptor = validate_icuhub_source_selection(
        {
            "source_type": "icuhub",
            "icuhub_connection_id": "conn-1",
            "icuhub_repository": repository,
            "ref": "main",
        },
        [_connection(kind)],
    )
    assert descriptor["icuhub_repository"] == repository


def test_generic_git_omits_repository() -> None:
    descriptor = validate_icuhub_source_selection(
        {"source_type": "icuhub", "icuhub_connection_id": "conn-1"},
        [_connection("generic_git")],
    )
    assert "icuhub_repository" not in descriptor
    assert normalize_icuhub_repository(None, "generic_git") is None
    with pytest.raises(SourceSelectionError, match="omit"):
        normalize_icuhub_repository("owner/repo", "generic_git")


@pytest.mark.parametrize(
    ("kind", "repository"),
    [
        ("github", "nested/owner/repo"),
        ("github_enterprise_server", "owner"),
        ("gitlab", "project"),
        ("gitlab_self_managed", "project"),
        ("bitbucket_cloud", "workspace/nested/repo"),
        ("github", "owner/repo%2Fother"),
        ("gitlab", "group//project"),
    ],
)
def test_invalid_provider_repository_shapes(kind: str, repository: str) -> None:
    with pytest.raises(SourceSelectionError):
        validate_icuhub_source_selection(
            {
                "source_type": "icuhub",
                "icuhub_connection_id": "conn-1",
                "icuhub_repository": repository,
            },
            [_connection(kind)],
        )


@pytest.mark.parametrize("status", ["paused", "disabled", "pending"])
def test_only_active_connections_are_selectable(status: str) -> None:
    with pytest.raises(SourceSelectionError, match="not active"):
        validate_icuhub_source_selection(
            {"icuhub_connection_id": "conn-1", "icuhub_repository": "owner/repo"},
            [_connection("github", status=status)],
        )


def test_unselected_connection_fails_closed() -> None:
    with pytest.raises(SourceSelectionError, match="not selected"):
        validate_icuhub_source_selection(
            {"icuhub_connection_id": "foreign", "icuhub_repository": "owner/repo"},
            [_connection("github")],
        )


@pytest.mark.parametrize(
    "ref",
    [
        "main:other",
        "refs/heads/main@{upstream}",
        "main..other",
        "main^1",
        "-upload-pack=evil",
        "main\nnext",
        " main",
        "main ",
        "é",
        "a" * 256,
        "refs/heads/.hidden",
        "refs/heads/main.lock",
    ],
)
def test_icuhub_refs_are_rejected_before_descriptor_persistence(ref: str) -> None:
    with pytest.raises(ValueError):
        normalize_source_descriptor({
            "source_type": "icuhub",
            "icuhub_connection_id": "conn-1",
            "icuhub_repository": "owner/repo",
            "ref": ref,
        })


def _zip(members: dict[str, bytes]) -> bytes:
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        for name, content in members.items():
            archive.writestr(name, content)
    return output.getvalue()


@pytest.mark.asyncio
async def test_shared_archive_staging_computes_digest_and_unwraps_root(tmp_path: Path) -> None:
    content = _zip({"repo/src/main.c": b"int main(){}"})
    staged = await stage_source_archive_content(
        content,
        "source.zip",
        staging_root=tmp_path,
        target_id="target-1",
        generation=1,
        max_archive_bytes=len(content),
        max_uncompressed_bytes=1024,
        max_members=10,
    )
    assert staged.archive_sha256
    assert staged.archive_size_bytes == len(content)
    assert Path(staged.source_path) == tmp_path / "target-1" / "1" / "src" / "repo"
    assert (Path(staged.source_path) / "src" / "main.c").is_file()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("content", "max_bytes", "max_uncompressed", "max_members"),
    [
        (_zip({"repo/../escape": b"x"}), 1024 * 1024, 1024, 10),
        (_zip({"repo/big": b"x" * 2048}), 1024 * 1024, 1024, 10),
        (_zip({f"repo/{index}": b"x" for index in range(4)}), 1024 * 1024, 1024, 2),
        (_zip({"repo/file": b"x"}), 1, 1024, 10),
    ],
    ids=["traversal", "uncompressed-cap", "member-cap", "archive-cap"],
)
async def test_shared_archive_failures_leave_no_materialized_source(
    tmp_path: Path,
    content: bytes,
    max_bytes: int,
    max_uncompressed: int,
    max_members: int,
) -> None:
    with pytest.raises(SourceMaterializationError):
        await stage_source_archive_content(
            content,
            "source.zip",
            staging_root=tmp_path,
            target_id="target-1",
            generation=1,
            max_archive_bytes=max_bytes,
            max_uncompressed_bytes=max_uncompressed,
            max_members=max_members,
        )
    assert not (tmp_path / "target-1" / "1").exists()
    assert list(tmp_path.glob("target-1/.source-*")) == []
