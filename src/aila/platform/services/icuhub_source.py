"""Materialize ICUHUB source selections through bounded download and extraction."""
from __future__ import annotations

import asyncio
import tempfile
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from aila.platform.contracts.icuhub import SourceArchiveRequest
from aila.platform.services.icuhub import ICUHUBClient, resolve_icuhub_settings
from aila.platform.services.source_archive import extract_source_archive

__all__ = ["MaterializedICUHUBSource", "materialize_icuhub_source_archive"]


@dataclass(frozen=True)
class MaterializedICUHUBSource:
    connection_id: str
    repository: str
    requested_ref: str | None
    resolved_ref: str
    archive_sha256: str
    archive_size_bytes: int
    source_root: Path


def _optional_text(descriptor: Mapping[str, Any], key: str) -> str | None:
    value = descriptor.get(key)
    if value is None:
        return None
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"descriptor.{key} must be a non-empty string when provided")
    return value.strip()


async def materialize_icuhub_source_archive(
    descriptor: Mapping[str, Any],
    *,
    staging_dir: Path,
) -> MaterializedICUHUBSource:
    """Download, verify, and extract the source selected by a target descriptor."""
    connection_id = _optional_text(descriptor, "icuhub_connection_id")
    repository = _optional_text(descriptor, "icuhub_repository")
    requested_ref = _optional_text(descriptor, "ref") or _optional_text(descriptor, "branch")
    if connection_id is None:
        raise ValueError("descriptor.icuhub_connection_id is required for an ICUHUB source")
    if descriptor.get("repo_url"):
        raise ValueError("descriptor.repo_url and descriptor.icuhub_connection_id are mutually exclusive")

    settings = await resolve_icuhub_settings()
    if not settings.enabled:
        raise RuntimeError("ICUHUB integration is disabled")
    if not settings.credential_configured:
        raise RuntimeError("ICUHUB bearer credential is not configured")

    staging_dir = Path(staging_dir)
    staging_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".icuhub-download-", dir=staging_dir) as temporary_dir:
        async with ICUHUBClient(settings) as client:
            archive = await client.download_source_archive(
                connection_id,
                SourceArchiveRequest(repository=repository, ref=requested_ref),
                destination_dir=Path(temporary_dir),
            )
        source_root = await asyncio.to_thread(
            extract_source_archive,
            archive.archive_path,
            staging_dir / "src",
            max_uncompressed_bytes=settings.source_archive_max_uncompressed_bytes,
            max_members=settings.source_archive_max_members,
        )

    # Only the compressed download is reclaimed. The extracted root must stay
    # at the indexed path for audit-mcp's read_lines filesystem fallback.
    return MaterializedICUHUBSource(
        connection_id=connection_id,
        repository=archive.repository,
        requested_ref=requested_ref,
        resolved_ref=archive.resolved_ref,
        archive_sha256=archive.sha256,
        archive_size_bytes=archive.size_bytes,
        source_root=source_root,
    )
