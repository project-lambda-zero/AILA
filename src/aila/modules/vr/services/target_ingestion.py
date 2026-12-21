"""Target ingestion -- transfer uploaded files, clone repos, download URLs.

Responsible for getting the target onto the analysis workstation and
returning the workstation-side path. Does NOT upload to IDA MCP -- that
is the setup state handler's job after ingestion completes.
"""
from __future__ import annotations

import hashlib
import logging
import shlex
from pathlib import Path
from typing import Any

from aila.platform.exceptions import AILAError
from aila.platform.services.git_source import (
    git_repository_name,
    normalize_git_clone_url,
    normalize_git_ref,
    redact_git_source_text,
)
from aila.platform.services.ssh import SSHService

__all__ = ["TargetIngestionService"]

_log = logging.getLogger(__name__)

# Workstation-side staging directory for transferred targets, cloned repos,
# and curl-downloaded files. The setup state handler reads from here when
# uploading the binary to the IDA MCP.
_WORKSTATION_UPLOAD_DIR = "/tmp/aila_vr_targets"


class TargetIngestionService:
    """Get a target from input_source onto the analysis workstation filesystem."""

    def __init__(self, ssh: SSHService) -> None:
        self._ssh = ssh

    async def ingest_upload(
        self,
        integration: dict[str, Any],
        local_path: Path,
        filename: str,
    ) -> str:
        """SCP an uploaded file from the AILA server to the analysis workstation.

        Returns the remote path where the file now lives.
        """
        remote_dir = _WORKSTATION_UPLOAD_DIR
        await self._ssh.run_command(
            integration,
            f"mkdir -p {remote_dir}",
            timeout_seconds=10.0,
        )
        remote_path = f"{remote_dir}/{filename}"
        await self._ssh.upload_file(integration, local_path, remote_path)
        _log.info("ingest_upload: transferred %s -> %s", filename, remote_path)
        return remote_path

    async def ingest_source_tree(
        self,
        integration: dict[str, Any],
        local_root: Path,
        source_key: str,
    ) -> str:
        """Transfer an already validated extraction tree without remote extraction."""
        root = local_root.resolve(strict=True)
        if not root.is_dir():
            raise ValueError("validated source root must be a directory")
        if not source_key or any(part in {"", ".", ".."} for part in source_key.split("/")):
            raise ValueError("source_key must contain safe path segments")
        remote_dir = f"{_WORKSTATION_UPLOAD_DIR}/sources/{source_key}"
        await self._ssh.run_command(
            integration,
            f"mkdir -p {shlex.quote(remote_dir)}",
            timeout_seconds=10.0,
        )
        for local_file in sorted(path for path in root.rglob("*") if path.is_file()):
            relative = local_file.relative_to(root).as_posix()
            remote_path = f"{remote_dir}/{relative}"
            remote_parent = remote_path.rsplit("/", 1)[0]
            await self._ssh.run_command(
                integration,
                f"mkdir -p {shlex.quote(remote_parent)}",
                timeout_seconds=10.0,
            )
            await self._ssh.upload_file(integration, local_file, remote_path)
        return remote_dir

    async def ingest_git_repo(
        self,
        integration: dict[str, Any],
        repo_url: str,
        vulnerable_ref: str | None = None,
        *,
        clone_dir: str | None = None,
    ) -> str:
        """Fetch a branch/tag/commit using workstation-owned Git credentials.

        The URL and ref are validated before shell rendering; every path and
        argument is shell-quoted. HTTPS credentials and CA trust come from the
        workstation's persistent Git configuration, never this tool's kwargs.
        Fresh and cached checkouts use the same fetch + detached FETCH_HEAD
        path, including full 40-hex commits.
        """
        normalized_url = normalize_git_clone_url(repo_url)
        requested_ref = normalize_git_ref(vulnerable_ref) or "HEAD"
        repo_name = git_repository_name(normalized_url)
        base_dir = clone_dir or f"{_WORKSTATION_UPLOAD_DIR}/repos"
        target_dir = f"{base_dir}/{repo_name}"
        git = "git -c credential.useHttpPath=false"
        q_url = shlex.quote(normalized_url)
        q_target = shlex.quote(target_dir)
        q_ref = shlex.quote(requested_ref)
        command = (
            "export GIT_TERMINAL_PROMPT=0; "
            f"mkdir -p {shlex.quote(base_dir)} && "
            f"if test -d {shlex.quote(target_dir + '/.git')}; then "
            f"{git} -C {q_target} remote set-url origin {q_url}; "
            f"else git init --quiet {q_target} && "
            f"{git} -C {q_target} remote add origin {q_url}; fi && "
            f"{git} -C {q_target} fetch --depth=50 --no-tags origin {q_ref} && "
            f"{git} -C {q_target} checkout --detach --force FETCH_HEAD"
        )
        try:
            await self._ssh.run_command(integration, command, timeout_seconds=120.0)
        except AILAError as exc:
            raise type(exc)(redact_git_source_text(str(exc))) from None
        except (OSError, RuntimeError) as exc:
            raise RuntimeError(redact_git_source_text(str(exc))) from None

        _log.info(
            "ingest_git_repo: checked out %s (ref=%s) -> %s",
            normalized_url,
            requested_ref,
            target_dir,
        )
        return target_dir

    async def ingest_http_url(
        self,
        integration: dict[str, Any],
        download_url: str,
        filename: str | None = None,
    ) -> str:
        """Download a file from a URL on the workstation. Returns the remote path.

        Uses ``curl -fSL`` to fail fast on HTTP errors, follow redirects, and
        surface error output. Caps the transfer at 5 minutes.
        """
        remote_dir = _WORKSTATION_UPLOAD_DIR
        if not filename:
            filename = download_url.rstrip("/").split("/")[-1].split("?")[0] or "target"
        remote_path = f"{remote_dir}/{filename}"

        download_cmd = (
            f"mkdir -p {remote_dir} && "
            f"curl -fSL --max-time 300 -o {remote_path} '{download_url}'"
        )
        await self._ssh.run_command(integration, download_cmd, timeout_seconds=310.0)
        _log.info("ingest_http_url: downloaded %s -> %s", download_url, remote_path)
        return remote_path

    async def build_from_source(
        self,
        integration: dict[str, Any],
        source_dir: str,
        build_command: str,
    ) -> None:
        """Run a build command in the source directory on the workstation."""
        cmd = f"cd {source_dir} && {build_command}"
        await self._ssh.run_command(integration, cmd, timeout_seconds=600.0)
        _log.info("build_from_source: ran '%s' in %s", build_command, source_dir)

    @staticmethod
    def compute_sha256(file_path: Path) -> str:
        """Compute SHA256 of a local file (before transfer) for integrity verification."""
        h = hashlib.sha256()
        with file_path.open("rb") as f:
            for chunk in iter(lambda: f.read(65536), b""):
                h.update(chunk)
        return h.hexdigest()
