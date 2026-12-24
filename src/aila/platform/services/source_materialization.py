"""Provider validation and bounded local source materialization.

Modules supply their own staging roots and limits. ICUHUB bytes are fetched only
with the caller's exact personal principal and are never routed through Git or
MCP JSON payloads.
"""
from __future__ import annotations

import hashlib
import shutil
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import uuid4

from aila.platform.services.icuhub import (
    IcuHubClient,
    IcuHubConnectionMetadata,
    IcuHubExecutionPrincipal,
    IcuHubPrincipalError,
    IcuHubRequestError,
    IcuHubUnavailableError,
)
from aila.platform.services.runtime import run_blocking_io
from aila.platform.services.source_archive import SourceArchiveError, extract_source_archive

__all__ = [
    "MaterializedSource",
    "SOURCE_CONTROL_KINDS",
    "SourceMaterializationError",
    "SourceSelectionError",
    "normalize_icuhub_ref",
    "normalize_icuhub_repository",
    "resolve_staged_source",
    "stage_icuhub_source_archive",
    "stage_source_archive_content",
    "validate_icuhub_source_selection",
    "validate_selected_icuhub_source",
]

SOURCE_CONTROL_KINDS = frozenset({
    "github",
    "github_enterprise_server",
    "gitlab",
    "gitlab_self_managed",
    "bitbucket_cloud",
    "generic_git",
})


class SourceSelectionError(ValueError):
    """The selected grant connection or source identity is not executable."""


class SourceMaterializationError(RuntimeError):
    """A source archive could not be fetched, verified, or staged safely."""


@dataclass(frozen=True, slots=True)
class MaterializedSource:
    """Nonsecret provenance and the effective extracted source root."""

    source_path: str
    generation_dir: Path
    archive_sha256: str
    archive_size_bytes: int
    resolved_ref: str | None = None
    repository: str | None = None


def normalize_icuhub_ref(ref: Any) -> str | None:
    """Apply ICUHUB's public ASCII, length, and non-refspec rules before storage."""
    if ref is None:
        return None
    if not isinstance(ref, str):
        raise SourceSelectionError("ICUHUB ref must be a string")
    value = ref.strip()
    if not value:
        return None
    if len(value) > 255 or not value.isascii():
        raise SourceSelectionError("ICUHUB ref must be ASCII and at most 255 characters")
    if value != ref or any(ord(char) < 32 or ord(char) == 127 or char.isspace() for char in value):
        raise SourceSelectionError("ICUHUB ref must not contain whitespace or control characters")
    if value.startswith(("-", "/")) or value.endswith(("/", ".")) or value == "@":
        raise SourceSelectionError("ICUHUB ref is not a valid Git ref")
    if any(token in value for token in ("\\", ":", "?", "*", "[", "~", "^", "..", "@{")):
        raise SourceSelectionError("ICUHUB ref contains forbidden Git ref or refspec syntax")
    if any(not part or part.startswith(".") or part.lower().endswith(".lock") for part in value.split("/")):
        raise SourceSelectionError("ICUHUB ref contains an invalid path component")
    return value


def normalize_icuhub_repository(repository: Any, kind: str) -> str | None:
    """Validate the unencoded repository path required by one provider kind."""
    if kind == "generic_git":
        if repository is not None:
            raise SourceSelectionError("generic_git uses its configured repository; omit icuhub_repository")
        return None
    if kind not in SOURCE_CONTROL_KINDS:
        raise SourceSelectionError("ICUHUB connection is not a supported source-control provider")
    if not isinstance(repository, str) or not repository:
        raise SourceSelectionError(f"{kind} source ingestion requires icuhub_repository")
    if len(repository) > 1024 or not repository.isascii() or any(
        ord(char) < 32 or ord(char) == 127 for char in repository
    ):
        raise SourceSelectionError("ICUHUB repository must be ASCII without control characters")
    if any(char in repository for char in ("\\", "?", "#", "%")) or any(
        char.isspace() for char in repository
    ):
        raise SourceSelectionError("ICUHUB repository must be an unencoded path without whitespace or URL delimiters")
    parts = repository.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise SourceSelectionError("ICUHUB repository contains an invalid path component")
    if kind in {"github", "github_enterprise_server", "bitbucket_cloud"} and len(parts) != 2:
        label = "owner/repo" if kind != "bitbucket_cloud" else "workspace/repo"
        raise SourceSelectionError(f"{kind} repository must use {label}")
    if kind in {"gitlab", "gitlab_self_managed"} and len(parts) < 2:
        raise SourceSelectionError(f"{kind} repository must use group/project")
    return repository


def validate_icuhub_source_selection(
    descriptor: Mapping[str, Any],
    connections: Sequence[IcuHubConnectionMetadata],
) -> dict[str, Any]:
    """Validate an exact grant-selected active connection and canonicalize its fields."""
    normalized = dict(descriptor)
    connection_id = normalized.get("icuhub_connection_id")
    if not isinstance(connection_id, str) or not connection_id or len(connection_id) > 128:
        raise SourceSelectionError("icuhub_connection_id must be a non-empty string of at most 128 characters")
    connection = next((item for item in connections if item.connection_id == connection_id), None)
    if connection is None:
        raise SourceSelectionError("ICUHUB connection is not selected by the active personal grant")
    if connection.status != "active":
        raise SourceSelectionError("ICUHUB source connection is not active")
    if connection.allowed_operations is not None and "source_archive" not in connection.allowed_operations:
        raise SourceSelectionError("ICUHUB source connection does not allow source_archive")
    normalized["icuhub_repository"] = normalize_icuhub_repository(
        normalized.get("icuhub_repository"), connection.kind,
    )
    if normalized["icuhub_repository"] is None:
        normalized.pop("icuhub_repository")
    if normalized.get("ref") is not None:
        normalized["ref"] = normalize_icuhub_ref(normalized["ref"])
    return normalized


async def validate_selected_icuhub_source(
    descriptor: Mapping[str, Any],
    principal: IcuHubExecutionPrincipal,
    *,
    client: IcuHubClient | None = None,
) -> dict[str, Any]:
    """Validate against the live connections selected by this exact grant."""
    connections = await (client or IcuHubClient()).list_connections(principal)
    return validate_icuhub_source_selection(descriptor, connections)


def _validate_staging_identity(staging_root: Path, target_id: str, generation: int) -> None:
    if not staging_root.is_absolute():
        raise SourceMaterializationError("source staging root must be an absolute shared path")
    if not target_id or Path(target_id).parts != (target_id,) or target_id in {".", ".."}:
        raise SourceMaterializationError("staged source target id must be one path segment")
    if generation < 1:
        raise SourceMaterializationError("source generation must be a positive integer")


async def stage_source_archive_content(
    content: bytes,
    archive_name: str,
    *,
    staging_root: Path,
    target_id: str,
    generation: int,
    max_archive_bytes: int,
    max_uncompressed_bytes: int,
    max_members: int,
    resolved_ref: str | None = None,
    repository: str | None = None,
) -> MaterializedSource:
    """Verify, extract, and atomically publish one source generation."""
    staging_root = Path(staging_root).expanduser().resolve()
    _validate_staging_identity(staging_root, target_id, generation)
    if len(content) > max_archive_bytes:
        raise SourceMaterializationError("source archive exceeds the configured byte limit")
    archive_sha256 = hashlib.sha256(content).hexdigest()
    candidate_dir = staging_root / target_id / f".source-{uuid4().hex}"
    safe_name = Path(archive_name).name
    archive_path = candidate_dir / safe_name
    extraction_dir = candidate_dir / "src"
    final_generation_dir = staging_root / target_id / str(generation)
    final_extraction = final_generation_dir / "src"
    backup_dir: Path | None = None
    previous_moved = False
    final_created = False
    try:
        await run_blocking_io(archive_path.parent.mkdir, parents=True, exist_ok=True)
        await run_blocking_io(archive_path.write_bytes, content)
        extracted_root = await run_blocking_io(
            extract_source_archive,
            archive_path,
            extraction_dir,
            max_uncompressed_bytes=max_uncompressed_bytes,
            max_members=max_members,
        )
        source_relative_root = extracted_root.relative_to(extraction_dir)
        await run_blocking_io(final_generation_dir.parent.mkdir, parents=True, exist_ok=True)
        target_root = final_generation_dir.parent.resolve(strict=True)
        if target_root != staging_root / target_id:
            raise ValueError("source staging target directory escapes the staging root")
        if final_generation_dir.exists() or final_generation_dir.is_symlink():
            resolved_final = final_generation_dir.resolve(strict=True)
            if (
                final_generation_dir.is_symlink()
                or resolved_final.parent != target_root
                or resolved_final.name != str(generation)
                or not resolved_final.is_dir()
            ):
                raise ValueError("source staging generation escapes its target directory")
            backup_dir = target_root / f".source-previous-{uuid4().hex}"
            await run_blocking_io(final_generation_dir.rename, backup_dir)
            previous_moved = True
        await run_blocking_io(final_generation_dir.mkdir, exist_ok=False)
        final_created = True
        await run_blocking_io(extraction_dir.rename, final_extraction)
    except (SourceArchiveError, OSError, ValueError) as exc:
        await run_blocking_io(shutil.rmtree, candidate_dir, ignore_errors=True)
        if final_created:
            await run_blocking_io(shutil.rmtree, final_generation_dir, ignore_errors=True)
        if previous_moved and backup_dir is not None:
            await run_blocking_io(backup_dir.rename, final_generation_dir)
        raise SourceMaterializationError(f"source archive staging failed: {exc}") from exc
    await run_blocking_io(shutil.rmtree, candidate_dir, ignore_errors=True)
    if backup_dir is not None:
        await run_blocking_io(shutil.rmtree, backup_dir, ignore_errors=True)
    return MaterializedSource(
        source_path=str((final_extraction / source_relative_root).resolve()),
        generation_dir=final_generation_dir,
        archive_sha256=archive_sha256,
        archive_size_bytes=len(content),
        resolved_ref=resolved_ref,
        repository=repository,
    )


async def stage_icuhub_source_archive(
    target_id: str,
    descriptor: Mapping[str, Any],
    *,
    principal: IcuHubExecutionPrincipal | None,
    staging_root: Path,
    generation: int,
    max_archive_bytes: int,
    max_uncompressed_bytes: int,
    max_members: int,
    client: IcuHubClient | None = None,
) -> MaterializedSource:
    """Fetch and stage one ICUHUB archive without any direct-Git fallback."""
    if principal is None:
        raise SourceMaterializationError(
            "ICUHUB source ingestion requires the execution user's active personal grant",
        )
    try:
        archive = await (client or IcuHubClient()).source_archive(
            principal,
            str(descriptor["icuhub_connection_id"]),
            repository=descriptor.get("icuhub_repository"),
            ref=descriptor.get("ref"),
        )
    except (IcuHubPrincipalError, IcuHubRequestError, IcuHubUnavailableError) as exc:
        raise SourceMaterializationError(
            f"ICUHUB source archive request failed ({type(exc).__name__})",
        ) from exc
    actual_sha256 = hashlib.sha256(archive.content).hexdigest()
    if archive.sha256 and archive.sha256.lower() != actual_sha256:
        raise SourceMaterializationError("ICUHUB source archive digest does not match its response metadata")
    return await stage_source_archive_content(
        archive.content,
        f"icuhub-{actual_sha256[:16]}.zip",
        staging_root=staging_root,
        target_id=target_id,
        generation=generation,
        max_archive_bytes=max_archive_bytes,
        max_uncompressed_bytes=max_uncompressed_bytes,
        max_members=max_members,
        resolved_ref=archive.resolved_ref,
        repository=archive.repository,
    )


async def resolve_staged_source(
    staging_root: Path,
    target_id: str,
    descriptor: Mapping[str, Any],
    source_path: str,
) -> str:
    """Resolve a source inside its exact generation, rejecting links and escapes."""
    staging_root = Path(staging_root).expanduser()
    generation = descriptor.get("source_generation", 1)
    _validate_staging_identity(staging_root, target_id, generation)
    try:
        resolved_root = staging_root.resolve(strict=True)
        target_root = (resolved_root / target_id).resolve(strict=True)
        if target_root != resolved_root / target_id:
            raise SourceMaterializationError("staged source target directory escapes the staging root")
        generation_root = (target_root / str(generation)).resolve(strict=True)
        if generation_root.parent != target_root or generation_root.name != str(generation):
            raise SourceMaterializationError("staged source generation directory escapes its target")
        resolved_source = Path(source_path).resolve(strict=True)
        resolved_source.relative_to(generation_root)
    except SourceMaterializationError:
        raise
    except (OSError, RuntimeError, ValueError) as exc:
        raise SourceMaterializationError(
            "staged source path must exist inside the authorized target/source_generation directory",
        ) from exc
    return str(resolved_source)
