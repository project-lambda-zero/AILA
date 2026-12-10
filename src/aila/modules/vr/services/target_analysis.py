"""TargetAnalysisService -- backend-only ingestion of an operator-created target.

The operator submits descriptors that contain ONLY what they actually
know (a repo URL, a file path, a kernel version). This service reads
the descriptor, calls the right MCP bridge to bind the artifact,
and stores the resulting internal handles in
``vr_targets._mcp_handles_json`` for downstream enrichment + ranking.

Per-kind dispatch:

  source_repo:      audit_mcp.index_codebase(repo_url, ref) → poll_index → store index_id
  native_binary:    rea.open_binary(binary_path) → store target_path
  kernel_image:     rea.open_binary(image_path) → store target_path
  kernel_module:    rea.open_binary(ko_path) → store target_path
  hypervisor_image: rea.open_binary(binary_path) → store target_path
  apk / ipa / jar / dotnet_assembly: rea.open_binary(path) → store target_path
  cve / protocol_capture / crash_input / patch_diff:
                    No ingestion needed -- capability_profile builds from descriptor alone.

Binary kinds open by ABSOLUTE LOCAL PATH: REA imports + auto-analyzes on
open and there is no upload / poll-analysis cycle. After ingestion the
service auto-detects primary_language when the operator didn't supply
one (audit_mcp.detect_languages or rea.binary_overview).
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import shutil
from collections.abc import Mapping
from pathlib import Path
from typing import Any
from uuid import uuid4

from sqlmodel import select as _select

from aila.modules.vr.contracts.target import (
    TargetKind,
    normalize_source_descriptor,
    source_descriptor_generation,
)
from aila.modules.vr.db_models import VRTargetRecord
from aila.modules.vr.services.mcp_call_logger import record_call
from aila.modules.vr.services.stage_tracker import (
    StageAlreadyDoneError,
    StageInFlightError,
    StageTracker,
    load_target_stages,
    parse_stages,
    save_target_stages,
)
from aila.platform.config_base import ModuleConfigReader
from aila.platform.contracts import utc_now
from aila.platform.contracts.target_stages import (
    StageName,
    StageState,
    StageStatus,
)
from aila.platform.mcp.factory import make_bridge
from aila.platform.mcp.icuhub_gateway import current_icuhub_call_principal
from aila.platform.services.git_source import redact_git_source_text
from aila.platform.services.icuhub import (
    IcuHubClient,
    IcuHubPrincipalError,
    IcuHubRequestError,
    IcuHubUnavailableError,
)
from aila.platform.services.runtime import run_blocking_io
from aila.platform.services.source_archive import (
    SourceArchiveError,
    extract_source_archive,
)
from aila.platform.services.stage_tracker import _apply_stages_to_row
from aila.platform.uow import UnitOfWork

__all__ = [
    "TargetAnalysisError",
    "TargetAnalysisService",
    "source_transition_handles",
    # fix §268, §269 -- consumers in api_router / reporting / agents
    # call these to resolve the artifact-file pointer back to its
    # full JSON payload.
    "load_target_artifact_payload",
]

_log = logging.getLogger(__name__)

_POLL_INTERVAL_SECONDS = 3.0
# fix \u00a7241 -- operator-overridable poll timeout. Default 14400 (4h)
# fits the chromium / firefox / android-mcp ingestion envelope; large
# monorepos (chromium ~30min observed, mainline kernel possibly more)
# benefit from an extension knob. Resolved at USE site via
# ConfigRegistry (namespace=vr, key=ingestion_poll_timeout_s); the
# schema field enforces ge=60.0 so a bad override cannot fall to 0.
# PUT /config or the AILA_VR_INGESTION_POLL_TIMEOUT_S env var picks
# up on the next call without a worker restart.


# fix §268 -- artifact-file storage for the heavy android-mcp
# static-summary output. The full payload (40KB-2MB) used to live
# inline in ``mcp_handles_json`` where every read of the row paid the
# parse cost. They now live in a content-addressed JSON file under
# ``{target_artifact_dir}/{target_id}/{name}.json``; only a small
# digest + pointer is kept inline so API projections and the MASVS
# dispatcher stay cheap. Root defaults to ``~/.aila/vr_target_artifacts``
# (same shape as ANDROID_MCP_UPLOAD_DIR's ``~/.android-mcp/uploads``)
# when the ``vr.target_artifact_dir`` config key is empty; a non-empty
# override lands via ``PUT /config/vr/target_artifact_dir`` or the
# ``AILA_VR_TARGET_ARTIFACT_DIR`` env var.
_cfg = ModuleConfigReader("vr")


async def _resolve_artifact_root() -> Path:
    raw = (await _cfg.get_str("target_artifact_dir")).strip()
    if raw:
        return Path(raw).expanduser()
    return Path.home() / ".aila" / "vr_target_artifacts"


async def _resolve_source_staging_root() -> Path:
    raw = (await _cfg.get_str("source_staging_dir")).strip()
    if not raw:
        raise TargetAnalysisError("vr.source_staging_dir must be an absolute shared path")
    return Path(raw).expanduser()


async def _resolve_contained_staged_source(
    target_id: str,
    descriptor: Mapping[str, Any],
    source_path: str,
) -> str:
    """Resolve an archive/ICUHUB path inside its exact source generation.

    Both the generation directory and the candidate are resolved strictly so
    traversal, missing paths, and symlinks cannot redirect indexing elsewhere.
    """
    staging_root = await _resolve_source_staging_root()
    if not staging_root.is_absolute():
        raise TargetAnalysisError("vr.source_staging_dir must be an absolute shared path")
    generation = source_descriptor_generation(descriptor)
    if not target_id or Path(target_id).parts != (target_id,) or target_id in {".", ".."}:
        raise TargetAnalysisError("Staged source target id must be one path segment")
    try:
        resolved_root = staging_root.resolve(strict=True)
        target_root = (resolved_root / target_id).resolve(strict=True)
        if target_root != resolved_root / target_id:
            raise TargetAnalysisError("Staged source target directory escapes the staging root")
        generation_root = (target_root / str(generation)).resolve(strict=True)
        if generation_root.parent != target_root or generation_root.name != str(generation):
            raise TargetAnalysisError("Staged source generation directory escapes its target")
        resolved_source = Path(source_path).resolve(strict=True)
        resolved_source.relative_to(generation_root)
    except TargetAnalysisError:
        raise
    except (OSError, RuntimeError, ValueError) as exc:
        raise TargetAnalysisError(
            "Staged source path must exist inside the authorized target/source_generation directory",
        ) from exc
    return str(resolved_source)


async def _stage_icuhub_source(
    target_id: str,
    descriptor: Mapping[str, Any],
) -> tuple[str, str | None, str, int]:
    """Download binary content through typed REST and extract it locally.

    ICUHUB source bytes never become an MCP JSON argument or result. The typed
    client uses the current execution principal and its explicit grant; AILA
    stores only the resulting staging path and nonsecret source provenance.
    """
    principal = await current_icuhub_call_principal()
    if principal is None:
        raise TargetAnalysisError(
            "ICUHUB source ingestion requires the execution user's active personal grant",
        )
    try:
        archive = await IcuHubClient().source_archive(
            principal,
            descriptor["icuhub_connection_id"],
            repository=descriptor.get("icuhub_repository"),
            ref=descriptor.get("ref"),
        )
    except (IcuHubPrincipalError, IcuHubRequestError, IcuHubUnavailableError) as exc:
        raise TargetAnalysisError(
            f"ICUHUB source archive request failed ({type(exc).__name__})",
        ) from exc
    content = archive.content
    max_bytes = await _cfg.get_int("upload_max_bytes")
    if len(content) > max_bytes:
        raise TargetAnalysisError("ICUHUB source archive exceeds the configured byte limit")
    actual_sha256 = hashlib.sha256(content).hexdigest()
    if archive.sha256 and archive.sha256.lower() != actual_sha256:
        raise TargetAnalysisError("ICUHUB source archive digest does not match its response metadata")

    staging_root = await _resolve_source_staging_root()
    if not staging_root.is_absolute():
        raise TargetAnalysisError("vr.source_staging_dir must be an absolute shared path")
    staging_root = staging_root.resolve()
    generation = source_descriptor_generation(descriptor)
    candidate_dir = staging_root / target_id / f".icuhub-{uuid4().hex}"
    archive_path = candidate_dir / f"icuhub-{actual_sha256[:16]}.zip"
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
            max_uncompressed_bytes=await _cfg.get_int(
                "source_archive_max_uncompressed_bytes",
            ),
            max_members=await _cfg.get_int("source_archive_max_members"),
        )
        source_relative_root = extracted_root.relative_to(extraction_dir)
        await run_blocking_io(
            final_generation_dir.parent.mkdir,
            parents=True,
            exist_ok=True,
        )
        target_root = final_generation_dir.parent.resolve(strict=True)
        if target_root != staging_root / target_id:
            raise ValueError("ICUHUB staging target directory escapes the staging root")
        if final_generation_dir.exists() or final_generation_dir.is_symlink():
            resolved_final = final_generation_dir.resolve(strict=True)
            if (
                final_generation_dir.is_symlink()
                or resolved_final.parent != target_root
                or resolved_final.name != str(generation)
                or not resolved_final.is_dir()
            ):
                raise ValueError("ICUHUB staging generation escapes its target directory")
            backup_dir = target_root / f".icuhub-previous-{uuid4().hex}"
            await run_blocking_io(final_generation_dir.rename, backup_dir)
            previous_moved = True
        await run_blocking_io(final_generation_dir.mkdir, exist_ok=False)
        final_created = True
        await run_blocking_io(extraction_dir.rename, final_extraction)
    except (SourceArchiveError, OSError, ValueError) as exc:
        await run_blocking_io(shutil.rmtree, candidate_dir, ignore_errors=True)
        if final_created:
            await run_blocking_io(
                shutil.rmtree,
                final_generation_dir,
                ignore_errors=True,
            )
        if previous_moved and backup_dir is not None:
            await run_blocking_io(backup_dir.rename, final_generation_dir)
        raise TargetAnalysisError(
            f"ICUHUB source archive staging failed: {exc}",
        ) from exc
    await run_blocking_io(shutil.rmtree, candidate_dir, ignore_errors=True)
    if backup_dir is not None:
        await run_blocking_io(shutil.rmtree, backup_dir, ignore_errors=True)
    return (
        str((final_extraction / source_relative_root).resolve()),
        archive.resolved_ref,
        actual_sha256,
        len(content),
    )


def source_transition_handles(descriptor: Mapping[str, Any]) -> dict[str, Any]:
    """Build secret-free provenance for a new source generation.

    This deliberately excludes every ingestion result from the prior source.
    The worker adds index ids, resolved refs, and MCP paths only after it has
    verified that the descriptor generation is still current.
    """
    source_type = descriptor.get("source_type")
    handles: dict[str, Any] = {
        "source_type": source_type,
        "source_origin": source_type,
        "source_generation": source_descriptor_generation(descriptor),
        "source_fingerprint": descriptor.get("source_fingerprint"),
    }
    if source_type == "archive":
        handles.update({
            "source_staging_path": descriptor.get("source_path"),
            "source_archive_filename": descriptor.get("source_archive_name"),
            "source_archive_sha256": descriptor.get("source_archive_sha256"),
            "source_archive_size_bytes": descriptor.get("source_archive_size_bytes"),
            "uploaded_filename": descriptor.get("source_archive_name"),
            "uploaded_sha256": descriptor.get("source_archive_sha256"),
        })
    elif source_type == "git":
        handles["repo_url"] = descriptor.get("repo_url")
        if descriptor.get("ref") is not None:
            handles["requested_ref"] = descriptor["ref"]
    elif source_type == "icuhub":
        handles["icuhub_connection_id"] = descriptor.get("icuhub_connection_id")
        if descriptor.get("icuhub_repository") is not None:
            handles["icuhub_repository"] = descriptor["icuhub_repository"]
        if descriptor.get("ref") is not None:
            handles["icuhub_requested_ref"] = descriptor["ref"]
    return handles


async def _resolve_android_mcp_workdir() -> Path:
    return Path(await _cfg.get_str("android_mcp_workdir")).expanduser()


def _write_target_artifact(
    root: Path, target_id: str, name: str, payload: Mapping[str, Any],
) -> dict[str, Any]:
    """Persist a JSON payload to the per-target artifact dir.

    Writes ``{root}/{target_id}/{name}.json`` and returns a pointer
    dict (``_artifact_path``, ``_artifact_sha256``, ``_artifact_size``,
    ``_artifact_written_at``) suitable to embed in
    ``mcp_handles_json``. Callers merge the pointer with any
    pre-computed digest fields they want available without round-
    tripping to disk.

    The write goes through a temp file in the same directory + rename
    so a crash mid-write can never leave a half-written JSON behind
    that a future ``_load_target_artifact_payload`` would choke on.
    """
    target_dir = root / target_id
    target_dir.mkdir(parents=True, exist_ok=True)
    artifact_path = target_dir / f"{name}.json"
    body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    body_bytes = body.encode("utf-8")
    sha = hashlib.sha256(body_bytes).hexdigest()
    tmp_path = target_dir / f".{name}.json.tmp"
    tmp_path.write_bytes(body_bytes)
    os.replace(tmp_path, artifact_path)
    return {
        "_artifact_path": str(artifact_path.resolve()),
        "_artifact_sha256": sha,
        "_artifact_size": len(body_bytes),
        "_artifact_written_at": utc_now().isoformat(),
    }


def _load_target_artifact_payload(
    handle_value: Any,
) -> Mapping[str, Any]:
    """Resolve an inline handle reference to its full JSON payload.

    ``handle_value`` is the value stored under a heavy android-mcp
    key (``android_mcp_static_summary``). Two shapes are supported:

    * **Pointer form** (current): a dict carrying ``_artifact_path``
      plus any pre-computed digest fields. The JSON file at
      ``_artifact_path`` is read and parsed; on read failure (file
      missing / corrupt JSON / unreadable) the inline dict is
      returned as a graceful fallback so renderers still get the
      digest fields they can render.
    * **Legacy inline form**: a dict that already holds the full
      payload. Returned as-is. Covers rows ingested before the
      §268 cutover.

    Non-mapping input returns an empty mapping.
    """
    if not isinstance(handle_value, Mapping):
        return {}
    artifact_path = handle_value.get("_artifact_path")
    if not isinstance(artifact_path, str) or not artifact_path:
        return handle_value
    try:
        with open(artifact_path, encoding="utf-8") as fh:
            payload = json.load(fh)
    except (OSError, ValueError) as exc:
        _log.warning(
            "vr.target_analysis: failed to load artifact %s: %s -- "
            "falling back to inline digest",
            artifact_path, exc,
        )
        return handle_value
    if isinstance(payload, Mapping):
        return payload
    _log.warning(
        "vr.target_analysis: artifact %s decoded as %s, not Mapping -- "
        "falling back to inline digest",
        artifact_path, type(payload).__name__,
    )
    return handle_value


def _static_summary_digest_fields(payload: Mapping[str, Any]) -> dict[str, Any]:
    """Extract the small inline digest from the composed static summary.

    Carries the scalars an api_router / masvs-seed call would project
    plus pre-computed list counts so the projection layer never has
    to ``len()`` a 200-entry permission list on every request.
    """
    digest: dict[str, Any] = {}
    for key in (
        "package", "version_name", "version_code",
        "min_sdk", "target_sdk", "compile_sdk",
        "application_class", "main_activity",
        "signing_scheme",
    ):
        value = payload.get(key)
        if value is not None:
            digest[key] = value
    for key in (
        "permissions", "dangerous_permissions",
        "exported_activities", "exported_services",
        "exported_receivers", "exported_providers",
        "native_libs", "certificates",
    ):
        value = payload.get(key)
        if isinstance(value, list):
            digest[f"{key}_count"] = len(value)
    # Pass through the in-repo native-analysis + SBOM sub-summaries so the
    # apk_static seed builder can render them for NATIVE / SBOM checks.
    # native_analysis is already bounded (lib + symbol caps in
    # native_analysis.py); the SBOM component list is trimmed here so the
    # inline digest carried in mcp_handles_json stays small.
    native = payload.get("native_analysis")
    if isinstance(native, dict):
        digest["native_analysis"] = native
    sbom = payload.get("sbom")
    if isinstance(sbom, dict):
        trimmed = dict(sbom)
        comps = trimmed.get("components")
        if isinstance(comps, list) and len(comps) > 60:
            trimmed["components"] = comps[:60]
            trimmed["truncated"] = True
        digest["sbom"] = trimmed
    return digest


# Public re-export so api_router / reporting / agents can resolve
# pointer-form handles without reaching into a `_`-prefixed symbol.
load_target_artifact_payload = _load_target_artifact_payload


# File extension → language identifier used in capability_profile +
# tool-filter (must match the keys in mcp_adapters.known_tools.
# LANGUAGE_UNRELIABLE_TOOLS for the suppression logic to fire).
_EXT_TO_LANGUAGE: dict[str, str] = {
    # C / C++
    ".c": "c", ".h": "c",
    ".cc": "cpp", ".cpp": "cpp", ".cxx": "cpp", ".c++": "cpp",
    ".hpp": "cpp", ".hxx": "cpp", ".hh": "cpp", ".h++": "cpp",
    ".inl": "cpp", ".ipp": "cpp", ".tcc": "cpp",
    # JS / TS
    ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript",
    ".jsx": "javascript",
    ".ts": "typescript", ".tsx": "typescript",
    # Other heavy hitters
    ".py": "python",
    ".rs": "rust",
    ".go": "go",
    ".java": "java",
    ".kt": "kotlin", ".kts": "kotlin",
    ".swift": "swift",
    ".m": "objective-c", ".mm": "objective-c",
    ".cs": "csharp",
    ".scala": "scala",
    ".rb": "ruby",
    ".php": "php",
    ".pl": "perl",
    ".lua": "lua",
    ".dart": "dart",
    ".ex": "elixir", ".exs": "elixir",
    ".erl": "erlang",
    ".hs": "haskell",
    ".ml": "ocaml",
    ".zig": "zig",
    ".v": "v",
    ".nim": "nim",
    ".cr": "crystal",
}

# Directories to skip when sampling -- build artifacts, vendored deps,
# minified bundles, and test fixtures distort language counts in ways
# that don't reflect what an operator is actually trying to audit.
_SKIP_DIR_NAMES: frozenset[str] = frozenset({
    ".git", ".hg", ".svn",
    "node_modules", "vendor", "third_party", "third-party", "extern",
    "build", "dist", "out", "target", "bin", "obj",
    ".cache", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache",
    ".venv", "venv", "env",
    ".idea", ".vscode",
})


def _detect_primary_language_from_path(
    repo_path: str,
) -> tuple[str | None, list[str]]:
    """Walk ``repo_path`` and rank source languages by total byte size.

    Returns ``(primary, secondaries)`` where ``primary`` is the
    language with the largest source-code footprint (None if no source
    files found) and ``secondaries`` is the remaining languages in
    descending byte order.

    We weight by BYTES, not file count: 100k tiny test fixtures shouldn't
    outvote 10k heavy implementation files. Skips known build / vendored
    / cache directories -- auditing a tree shouldn't be skewed by the
    minified jquery shipped under third_party/.

    Returns (None, []) when the path doesn't exist or AILA can't read
    it (remote MCP setup). Caller should fall back to whatever signal
    is available in that case.
    """

    if not repo_path or not os.path.isdir(repo_path):
        return None, []

    bytes_per_lang: dict[str, int] = {}
    try:
        for root, dirs, files in os.walk(repo_path):
            # Mutate dirs in-place to prune the traversal.
            dirs[:] = [d for d in dirs if d not in _SKIP_DIR_NAMES and not d.startswith(".")]
            for name in files:
                # Lowercased extension, including the dot.
                ext = os.path.splitext(name)[1].lower()
                lang = _EXT_TO_LANGUAGE.get(ext)
                if lang is None:
                    continue
                try:
                    size = os.path.getsize(os.path.join(root, name))
                except OSError:
                    continue
                bytes_per_lang[lang] = bytes_per_lang.get(lang, 0) + size
    except OSError as exc:
        _log.warning(
            "language detection: walk failed for %s: %s -- falling back",
            repo_path, exc,
        )
        return None, []

    if not bytes_per_lang:
        return None, []

    ranked = sorted(bytes_per_lang.items(), key=lambda kv: kv[1], reverse=True)
    primary = ranked[0][0]
    secondaries = [lang for lang, _ in ranked[1:]]
    _log.info(
        "language detection: %s primary=%s (%.1f MiB) secondaries=%s",
        repo_path, primary, ranked[0][1] / (1024 * 1024),
        [(lang, f"{bytes_ // (1024 * 1024)}MiB") for lang, bytes_ in ranked[1:6]],
    )
    return primary, secondaries
# Kinds that need NO ingestion -- descriptor alone drives capability profile.
_NO_INGEST_KINDS: frozenset[TargetKind] = frozenset({
    TargetKind.CVE,
    TargetKind.PROTOCOL_CAPTURE,
    TargetKind.CRASH_INPUT,
    TargetKind.PATCH_DIFF,
})

_NO_INGEST_STAGES: frozenset[StageName] = frozenset({
    StageName.INGESTION,
    StageName.CAPABILITY_PROFILE,
})

# Per-kind applicable stage sets (PRD §C-20). Source-repo / binary
# kinds run the legacy INGESTION / CAPABILITY_PROFILE /
# FUNCTION_RANKING trio. No-ingest kinds (CVE, crash input, patch diff)
# run only INGESTION + CAPABILITY_PROFILE (they are not rankable).
# Android APKs run the five android-mcp stages instead. Stages NOT
# in the kind's applicable set are pre-marked DONE-skipped by
# ``_skip_inapplicable_stages`` at analyze() entry, so
# ``roll_up_overall_state`` (which requires every stage at DONE
# before returning READY) converges once the applicable subset runs.
_LEGACY_STAGES: frozenset[StageName] = frozenset({
    StageName.INGESTION,
    StageName.CAPABILITY_PROFILE,
    StageName.FUNCTION_RANKING,
})
_ANDROID_STAGES: frozenset[StageName] = frozenset({
    StageName.APK_DECODE,
    StageName.JADX_DECOMPILE,
    StageName.REACT_NATIVE_EXTRACT,
    StageName.INDEX_DECOMPILED,
    StageName.STATIC_SUMMARY,
})


def _applicable_stages_for(kind: TargetKind) -> frozenset[StageName]:
    """Return the stage set that applies to a given target kind."""
    if kind == TargetKind.ANDROID_APK:
        return _ANDROID_STAGES
    if kind in _NO_INGEST_KINDS:
        return _NO_INGEST_STAGES
    return _LEGACY_STAGES


class TargetAnalysisError(Exception):
    """Raised when ingestion cannot proceed (bad descriptor, MCP unreachable)."""


class _SourceRevisionSupersededError(Exception):
    """The descriptor advanced while an older source was being ingested."""


# ─── React Native unification helpers ─────────────────────────────────
# ``_build_unified_staging`` accepts the android-mcp workdir as an
# argument; the async caller resolves it via
# ``_resolve_android_mcp_workdir`` (config-registry-backed) so a PUT
# /config override lands without a worker restart.


def _hash_path_for_cache(apk_path: str) -> str:
    """Cache-key the APK path itself when no SHA was persisted on the
    handle row. Used as a fallback for the unified staging dir name."""
    return hashlib.sha256(apk_path.encode("utf-8")).hexdigest()[:16]


def _build_unified_staging(
    workdir: Path,
    apk_sha: str,
    java_dir: str | None,
    react_dir: str | None,
    apktool_dir: str | None = None,
) -> str:
    """Create the unified staging tree at
    ``~/.android-mcp/work/apk-unified-<sha>/`` with junction/symlink
    entries pointing at the jadx Java output, the RN decompile output,
    and the apktool extract (manifest + res/ + smali). Returns the
    absolute staging path.

    Idempotent -- running twice on the same APK rebuilds the staging
    layout against the current source dirs (which may have moved if
    the operator force-rebuilt any of them).

    Junction strategy: on Windows uses ``os.symlink`` first (succeeds
    when developer mode is on), then falls back to
    ``ctypes.CreateSymbolicLinkW`` with the ALLOW_UNPRIVILEGED flag,
    finally to ``shutil.copytree``. All three leave the original tree
    in place; only the link entry consumes filesystem state. On POSIX
    ``os.symlink`` always succeeds without admin.
    """
    staging = workdir / f"apk-unified-{apk_sha[:16]}"
    if staging.exists():
        # Tear down prior entries WITHOUT recursing into them. A junction
        # child must be removed as a link (os.rmdir drops the junction,
        # not its target); shutil.rmtree would descend the junction and
        # delete the REAL jadx / apktool tree it points at.
        import shutil as _shutil
        for child in staging.iterdir():
            try:
                if child.is_symlink():
                    child.unlink()
                else:
                    os.rmdir(child)  # junction link, or empty dir
            except OSError:
                # Real (copied) directory -- no reparse point back into
                # the source, so a recursive delete is safe here.
                _shutil.rmtree(child, ignore_errors=True)
    staging.mkdir(parents=True, exist_ok=True)
    if java_dir:
        _link_dir(Path(java_dir), staging / "java")
    if react_dir:
        _link_dir(Path(react_dir), staging / "react")
    if apktool_dir:
        # apktool tree contains AndroidManifest.xml, res/, smali -- not
        # source-code per audit-mcp's FastIndexer (XML/smali ignored
        # by extension) but read_lines needs them in scope for
        # manifest-driven MSTG-ARCH audits.
        _link_dir(Path(apktool_dir), staging / "apktool")
    return str(staging)


def _link_dir(source: Path, target: Path) -> None:
    """Cross-platform directory junction.

    Windows uses a directory junction (via the winapi CreateJunction
    primitive), NOT a directory symlink: the indexer's directory walk
    descends into junctions but skips directory symlinks, so a symlink
    would hide the whole source tree. Junctions also need neither admin
    rights nor developer mode. If junction creation fails the code falls
    back to a bulk copy, which is slower once but always walkable. On
    POSIX a plain symlink is walked fine and is used directly.
    """
    if not source.exists():
        return
    if os.name == "nt":
        # Windows: create a JUNCTION, never a directory symlink. The
        # indexer's recursive directory walk treats a junction as an
        # ordinary folder and descends into it, but skips a directory
        # symlink -- a symlinked source tree yields ZERO files to the
        # indexer, which then reports no supported languages. Junctions
        # need neither admin rights nor developer mode.
        try:
            import _winapi
            _winapi.CreateJunction(str(source), str(target))
            return
        except (OSError, ValueError, AttributeError, ImportError) as exc:
            _log.warning(
                "unified-staging junction %s -> %s failed (%s); "
                "falling back to copy", target, source, type(exc).__name__,
            )
    else:
        try:
            os.symlink(source, target, target_is_directory=True)
            return
        except (OSError, NotImplementedError):
            pass
    # Last-resort: copy. Slower but always walkable by the indexer.
    import shutil as _shutil
    _shutil.copytree(source, target, symlinks=False, dirs_exist_ok=False)


# Maps file extensions to audit-mcp / trailmark language names. Mirrors
# trailmark's FastIndexer._build_ext_map (java, kotlin, javascript,
# typescript, c, cpp, objc, swift). Listed here so we don't have to
# the indexer module just to ask "what language is .kt?". Add new
# entries as audit-mcp grows its supported set.
_STAGING_EXT_TO_LANG: dict[str, str] = {
    ".java": "java",
    ".kt": "kotlin",
    ".kts": "kotlin",
    ".js": "javascript",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".jsx": "javascript",
    ".ts": "typescript",
    ".tsx": "typescript",
    ".c": "c",
    ".h": "c",
    ".cpp": "cpp",
    ".hpp": "cpp",
    ".cc": "cpp",
    ".hh": "cpp",
    ".cxx": "cpp",
    ".m": "objc",
    ".mm": "objc",
    ".swift": "swift",
    ".go": "go",
    ".rs": "rust",
}

# Directory names to skip during the extension probe -- mirrors the
# FastIndexer's own skip list so we don't claim "we have ruby" because
# some vendored gem shipped a .rb under node_modules/.
_STAGING_SKIP_DIRS: frozenset[str] = frozenset({
    ".git", ".svn", "node_modules", "vendor", "venv", ".venv",
    "__pycache__", "build", "out", "dist", "target",
    ".tox", ".mypy_cache",
})

# Early-exit once every supported language has been seen -- we don't
# need to enumerate every file just to build a set. An APK staging
# easily holds 100k+ files; pure os.walk over a tree that deep is
# only a few seconds but bailing as soon as we've covered the full
# set keeps the common case sub-second.
_STAGING_PROBE_MAX_LANGS: int = len(set(_STAGING_EXT_TO_LANG.values()))


def _detect_staging_languages(staging: Path) -> list[str]:
    """Walk ``staging`` and return the audit-mcp language names whose
    file extensions are present.

    Used to build the explicit ``language=...`` argument for
    ``audit_mcp.index_codebase``. Skipping ``auto`` (which lets
    trailmark's ``detect_languages`` majority-vote minority languages
    out -- an APK's RN bundle slices lose to its Java class count and
    get dropped) means every language we actually have on disk gets
    indexed. Walks the full tree by default and returns the union of
    languages present; bails early once every supported language has
    been seen at least once so the common Java+Kotlin+JS APK case
    stays sub-second.
    """
    if not staging.exists():
        return []
    seen: set[str] = set()
    for dirpath, dirnames, filenames in os.walk(staging):
        dirnames[:] = [
            d for d in dirnames
            if d not in _STAGING_SKIP_DIRS and not d.startswith(".")
        ]
        for fn in filenames:
            ext = os.path.splitext(fn)[1].lower()
            lang = _STAGING_EXT_TO_LANG.get(ext)
            if lang is not None:
                seen.add(lang)
        if len(seen) >= _STAGING_PROBE_MAX_LANGS:
            return sorted(seen)
    return sorted(seen)


class TargetAnalysisService:
    """Pair-write: vr_targets row + per-kind MCP ingestion call."""

    def __init__(
        self,
        rea: Any | None = None,
        reverser_belt: Any | None = None,
        audit_mcp: Any | None = None,
        android_mcp: Any | None = None,
    ) -> None:
        self._rea = rea or make_bridge("rea", module_id="vr", recorder=record_call)
        self._reverser_belt = reverser_belt or make_bridge(
            "reverser_belt", module_id="vr", recorder=record_call,
        )
        self._audit_mcp = audit_mcp or make_bridge("audit_mcp", module_id="vr", recorder=record_call)
        self._android_mcp = android_mcp or make_bridge("android_mcp", module_id="vr", recorder=record_call)

    async def analyze(self, target_id: str) -> bool:
        """Run ingestion and report whether a newer source needs a follow-up.

        Source generations are re-read after taking the ingestion stage lock
        and again after stage commit. An upload racing either window therefore
        cannot leave old handles marked DONE without a latest-source follow-up.

        Dispatches by target kind:

        * ``android_apk`` → drives the android-mcp stages
          (APK_DECODE / JADX_DECOMPILE / INDEX_DECOMPILED /
          STATIC_SUMMARY)
          sequentially, each under its own StageTracker. See
          :meth:`_analyze_android_apk`.
        * All other kinds → run the legacy INGESTION stage (clone /
          index via audit-mcp, or open-by-local-path via rea).

        Stages that don't apply to the kind are pre-marked DONE-skipped
        at entry so ``roll_up_overall_state`` converges on READY once
        the applicable stages all finish. Idempotent: stages already
        DONE / RUNNING / FAILED are left alone.

        Wraps the per-stage work in StageTracker so:

        * Re-running an already-ingested target is a no-op.
        * Concurrent invocations on the same row refuse the second one
          (StageInFlightError) rather than racing.
        * On any uncaught exception the stage is marked FAILED with
          the error message; the operator can resume via
          POST /vr/targets/:id/resume-analysis.
        """
        target = await self._load(target_id)
        kind = TargetKind(target.kind)
        applicable = _applicable_stages_for(kind)

        # Pre-mark inapplicable stages as DONE-skipped so the rollup
        # converges once the applicable stages complete. This is
        # idempotent -- only touches stages still at PENDING with
        # attempts == 0 (i.e. untouched on a fresh target row).
        await self._skip_inapplicable_stages(target_id, applicable)

        if kind == TargetKind.ANDROID_APK:
            # fix §242 -- mirror the legacy ingestion path's exception
            # contract so android targets follow the same operator-
            # resume flow on stage state collisions. Without this, a
            # StageAlreadyDoneError / StageInFlightError raised from
            # any of the five android stages propagated raw into the
            # ARQ task: the worker logged ERROR + marked the task
            # failed, leaving the operator to dig through logs instead
            # of seeing the harmless idempotency log line.
            try:
                await self._analyze_android_apk(target_id)
            except StageAlreadyDoneError:
                _log.info(
                    "vr.target_analysis: target %s android stage already done -- skip",
                    target_id,
                )
            except StageInFlightError:
                _log.info(
                    "vr.target_analysis: target %s android stage in flight -- skip",
                    target_id,
                )
            return False

        # Legacy INGESTION flow -- source_repo / binary kinds / CVE etc.
        poll_timeout_s = await _cfg.get_float("ingestion_poll_timeout_s")
        source_generation: int | None = None
        try:
            async with StageTracker(
                target_id,
                StageName.INGESTION,
                stage_timeout_s=poll_timeout_s,
            ) as tracker:
                # D303.3: queued kwargs deliberately carry only target_id.
                # Re-read after taking ownership so descriptor edits and source
                # re-uploads made while queued are the ones actually ingested.
                target = await self._load(target_id)
                descriptor = json.loads(target.descriptor_json or "{}")
                current_handles = json.loads(target.mcp_handles_json or "{}")

                if kind in _NO_INGEST_KINDS:
                    tracker.record_output(mcp_handles_json=json.dumps({}))
                    return False

                handles: dict[str, Any]
                language: str | None
                secondaries: list[str]
                if kind == TargetKind.SOURCE_REPO:
                    try:
                        descriptor = normalize_source_descriptor(descriptor, server_transition=True)
                        source_generation = source_descriptor_generation(descriptor)
                    except ValueError as exc:
                        raise TargetAnalysisError(
                            f"Invalid source_repo descriptor: {exc}",
                        ) from exc
                    handles, language, secondaries = await self._ingest_source_repo(
                        target_id,
                        descriptor,
                    )
                elif kind in {
                    TargetKind.NATIVE_BINARY,
                    TargetKind.KERNEL_IMAGE,
                    TargetKind.KERNEL_MODULE,
                    TargetKind.HYPERVISOR_IMAGE,
                    TargetKind.IPA,
                    TargetKind.JAR,
                    TargetKind.DOTNET_ASSEMBLY,
                }:
                    handles, language = await self._ingest_binary(
                        kind, descriptor, current_handles,
                    )
                    secondaries = []
                else:
                    raise TargetAnalysisError(
                        f"target kind {kind.value!r} has no ingestion path",
                    )

                record = await self._load(target_id)
                if kind == TargetKind.SOURCE_REPO:
                    latest_descriptor = normalize_source_descriptor(
                        json.loads(record.descriptor_json or "{}"),
                        server_transition=True,
                    )
                    if source_descriptor_generation(latest_descriptor) != source_generation:
                        raise _SourceRevisionSupersededError

                # Persist work-product only if this is still the latest source.
                extras: dict[str, Any] = {"mcp_handles_json": json.dumps(handles)}
                if language and not record.primary_language:
                    extras["primary_language"] = language
                if secondaries:
                    extras["secondary_languages_json"] = json.dumps(secondaries)
                tracker.record_output(**extras)
        except _SourceRevisionSupersededError:
            _log.info(
                "vr.target_analysis: target %s source advanced during ingestion",
                target_id,
            )
        except StageAlreadyDoneError:
            _log.info("vr.target_analysis: target %s already ingested -- skip", target_id)
        except StageInFlightError:
            _log.info("vr.target_analysis: target %s ingestion in flight -- skip", target_id)
            return False

        if kind == TargetKind.SOURCE_REPO:
            return await self._reconcile_source_generation(
                target_id,
                ingested_generation=source_generation,
            )
        return False

    async def _reconcile_source_generation(
        self,
        target_id: str,
        *,
        ingested_generation: int | None,
    ) -> bool:
        """Reset stale source results and request one latest-generation run."""
        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _select(VRTargetRecord)
                .where(VRTargetRecord.id == target_id)
                .with_for_update(),
            )).first()
            if row is None:
                raise TargetAnalysisError(f"target {target_id} not found")
            descriptor = normalize_source_descriptor(
                json.loads(row.descriptor_json or "{}"),
                server_transition=True,
            )
            latest_generation = source_descriptor_generation(descriptor)
            handles = json.loads(row.mcp_handles_json or "{}")
            handles_generation = handles.get("source_generation")
            if ingested_generation is None:
                ingested_generation = (
                    handles_generation if isinstance(handles_generation, int) else None
                )
            if (
                ingested_generation == latest_generation
                and handles_generation == latest_generation
            ):
                return False

            stages = parse_stages(row.analysis_stages_json)
            for _stage_name, status_obj in stages.all_stages():
                if status_obj.state == StageState.RUNNING:
                    continue
                status_obj.state = StageState.PENDING
                status_obj.error = None
                status_obj.started_at = None
                status_obj.completed_at = None
                stages.set(_stage_name, status_obj)
            if not any(
                status_obj.state == StageState.RUNNING
                for _stage_name, status_obj in stages.all_stages()
            ):
                row.analysis_started_at = None
            row.analysis_completed_at = None
            _apply_stages_to_row(
                row,
                stages,
                {"mcp_handles_json": json.dumps(source_transition_handles(descriptor))},
            )
            uow.session.add(row)
            await uow.commit()
            team_id = row.team_id

        # The old task is still RUNNING at this point. VR explicitly bypasses
        # self-dedup for this continuation; kwargs still contain only the
        # target id so the next worker resolves the newest descriptor itself.
        from aila.modules.vr._task_queue import default_task_queue
        from aila.modules.vr.workflow.task import run_target_analysis

        await default_task_queue().submit(
            track="vr",
            fn=run_target_analysis,
            kwargs={"target_id": target_id},
            group_id="system",
            team_id=team_id,
            bypass_dedup=True,
        )
        return True

    # ─── stage gating ───────────────────────────────────────────────────

    async def _skip_inapplicable_stages(
        self,
        target_id: str,
        applicable: frozenset[StageName],
    ) -> None:
        """Mark stages NOT in ``applicable`` as DONE if not actively running.

        ``roll_up_overall_state`` requires every StageName entry to be
        DONE before returning READY. Targets only run a subset of stages
        relevant to their kind, so the inapplicable ones get marked
        DONE-skipped here. Idempotent: stages already DONE without errors
        are left untouched; RUNNING stages are left alone so an active
        worker is never raced. PENDING or historically FAILED inapplicable
        stages are resolved to DONE-skipped so roll_up_overall_state can
        converge cleanly.

        Skipped stages carry ``started_at=None`` and ``error=None`` so
        operators can distinguish them from stages that genuinely ran.
        """
        stages = await load_target_stages(target_id)
        now = utc_now()
        mutated = False
        for stage_name, status in stages.all_stages():
            if stage_name in applicable:
                continue
            if status.state == StageState.RUNNING:
                continue
            if status.state == StageState.DONE and status.error is None:
                continue
            stages.set(stage_name, StageStatus(
                state=StageState.DONE,
                started_at=status.started_at,
                completed_at=now,
                attempts=status.attempts,
                error=None,
            ))
            mutated = True
        if mutated:
            await save_target_stages(target_id, stages)

    # ─── android_apk staged ingestion (PRD §C-20) ──────────────────────

    async def _analyze_android_apk(self, target_id: str) -> None:
        """Drive the android-mcp + audit-mcp ingestion stages.

        fix §240 -- wall-clock optimisation: the stages that take an
        APK path as their sole input are independent (apktool, jadx,
        react-native extract run against the same file with disjoint
        output keys) so we fan them out via ``asyncio.gather``.
        INDEX_DECOMPILED and STATIC_SUMMARY depend on APK_DECODE /
        JADX_DECOMPILE outputs and run in group 2.

        On a typical APK:
          - APK_DECODE        ~30s   (apktool)
          - JADX_DECOMPILE    5-15min
          - STATIC_SUMMARY    ~30s   (in-repo: manifest + signing + native + sbom)
          - INDEX_DECOMPILED  varies (audit-mcp index of jadx output)

        Sequential wall-clock: ~50min worst case.
        Group-parallel: ~max(group_1) + index = ~30min worst case.

        Concurrent ``mcp_handles_json`` writes are race-protected by a
        per-worker SELECT FOR UPDATE merge (see ``_merge_handles_locked``):
        each worker grabs the row lock briefly to merge its disjoint keys
        into the latest snapshot, so parallel completions can't overwrite
        each other.

        Stops on the first hard failure -- the failing stage is left at
        FAILED by its tracker, downstream stages stay at PENDING until
        the operator resumes. A stage already DONE on a re-run is logged
        and the chain proceeds (idempotent).
        """
        # GROUP 1: android-mcp decode stages run SEQUENTIALLY. Each of
        # apktool / jadx / react_native_extract spawns a heavy JVM
        # subprocess on the single android-mcp host. Firing them
        # concurrently caused CPU / RAM / disk contention that pushed
        # every stage past its timeout, and a timed-out android-mcp call
        # leaves an unkillable worker thread behind (the async runtime
        # cannot kill a thread), which accumulates and saturates the
        # pool. Running them one at a time gives each full machine
        # resources and finishes faster in practice than the contended
        # fan-out. A hard failure still stops the chain (the tracker
        # re-raises), matching the prior stop-on-first-failure contract.
        await self._run_android_stage(
            target_id, StageName.APK_DECODE, self._android_apk_decode,
        )
        await self._run_android_stage(
            target_id, StageName.JADX_DECOMPILE, self._android_jadx_decompile,
        )
        await self._run_android_stage(
            target_id, StageName.REACT_NATIVE_EXTRACT,
            self._android_react_native_extract,
        )
        # GROUP 2: stages that consume group-1 outputs. INDEX_DECOMPILED
        # unifies the jadx Java tree + the React Native decompile into ONE
        # audit-mcp index. STATIC_SUMMARY is composed in-repo and reads
        # APK_DECODE's decoded AndroidManifest.xml (plus signing / native
        # / SBOM straight from the APK), so it moved out of group 1 to
        # here where the apktool output is guaranteed present. The two are
        # independent, so fan them out.
        await asyncio.gather(
            self._run_android_stage(
                target_id, StageName.INDEX_DECOMPILED,
                self._android_index_decompiled,
            ),
            self._run_android_stage(
                target_id, StageName.STATIC_SUMMARY,
                self._android_static_summary,
            ),
        )

    async def _merge_handles_locked(
        self,
        target_id: str,
        new_keys: dict[str, Any],
    ) -> None:
        """Atomically merge ``new_keys`` into the target row's
        ``mcp_handles_json``.

        fix §240 -- parallel android stages must not overwrite each
        other's contributions. Each worker calls this AFTER its MCP
        action returns and BEFORE the StageTracker commits DONE. The
        SELECT FOR UPDATE serialises the read-modify-write across
        concurrent stages so disjoint keys (apktool's
        ``android_mcp_decoded_dir``, jadx's ``android_mcp_decompiled_dir``,
        etc.) all survive into the final row.

        Trade-off vs §322 (persist-work-product-in-same-commit-as-DONE):
        this introduces a small crash window between the merge commit
        and the tracker's DONE commit. If a crash lands in that window,
        the row carries the worker's keys but the stage stays RUNNING;
        the stage reaper times it out → FAILED, and the next operator-
        resume re-runs the stage (idempotent because android MCP
        actions are content-addressed and re-run with force=True).
        """
        if not new_keys:
            return
        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _select(VRTargetRecord)
                .where(VRTargetRecord.id == target_id)
                .with_for_update(),
            )).first()
            if row is None:
                raise TargetAnalysisError(
                    f"target {target_id} vanished during handles merge",
                )
            merged = json.loads(row.mcp_handles_json or "{}")
            merged.update(new_keys)
            row.mcp_handles_json = json.dumps(merged)
            uow.session.add(row)
            await uow.commit()

    async def _run_android_stage(
        self,
        target_id: str,
        stage: StageName,
        worker: Any,
    ) -> None:
        """Wrap one android stage in a StageTracker.

        The ``worker`` callable receives ``(target_id, descriptor,
        current_handles, tracker)``. ``current_handles`` is read AT
        STAGE ENTRY from the DB -- useful for stages that need to read
        a prior stage's output (INDEX_DECOMPILED reads
        ``android_mcp_decompiled_dir`` written by JADX_DECOMPILE).

        Workers MUST NOT pass ``mcp_handles_json`` through
        ``tracker.record_output``: parallel siblings would overwrite
        each other's disjoint keys. Use ``self._merge_handles_locked``
        instead to atomically merge new keys into the row. The tracker
        still owns the DONE/FAILED state transition and records the
        non-handles work-product columns.

        Raises ``TargetAnalysisError`` on hard failure; the tracker
        captures it as FAILED and re-raises so the chain stops.
        """
        try:
            async with StageTracker(target_id, stage) as tracker:
                target = await self._load(target_id)
                descriptor = json.loads(target.descriptor_json or "{}")
                current_handles = json.loads(target.mcp_handles_json or "{}")
                await worker(target_id, descriptor, current_handles, tracker)
        except StageAlreadyDoneError:
            _log.info(
                "vr.target_analysis: target %s stage %s already done -- skip",
                target_id, stage.value,
            )
        except StageInFlightError:
            _log.info(
                "vr.target_analysis: target %s stage %s in flight -- stop chain",
                target_id, stage.value,
            )
            raise

    def _resolve_apk_path(self, descriptor: dict[str, Any]) -> str:
        """Pull the APK path from the descriptor for an android_apk target."""
        apk_path = descriptor.get("apk_path")
        if not isinstance(apk_path, str) or not apk_path:
            raise TargetAnalysisError(
                "android_apk target requires apk_path in descriptor "
                "(set by POST /vr/targets/upload-apk)",
            )
        return apk_path

    async def _android_apk_decode(
        self,
        target_id: str,
        descriptor: dict[str, Any],
        current_handles: dict[str, Any],
        tracker: StageTracker,
    ) -> None:
        del current_handles, tracker  # dispatch contract; consumed by sibling stages
        apk_path = self._resolve_apk_path(descriptor)
        # force=True so a retried stage doesn't trip apktool's
        # "destination directory already exists" check against a partial
        # output from a prior failed attempt. Retry SHOULD be idempotent;
        # the workspace dir is content-addressed by sha (apktool-<sha[:16]>)
        # so overwriting is the correct behavior. Without this, every
        # retry after a single failure perma-fails until manual cleanup.
        resp = await self._android_mcp.forward(
            action="apktool_decode", apk_path=apk_path, force=True, _agent_bypass=True,
        )
        if not isinstance(resp, dict) or resp.get("status") == "error":
            err = resp.get("error") if isinstance(resp, dict) else resp
            raise TargetAnalysisError(
                f"android-mcp.apktool_decode failed: {err}",
            )
        output_dir = resp.get("output_dir")
        if not output_dir:
            raise TargetAnalysisError(
                f"android-mcp.apktool_decode returned no output_dir: {resp!r}",
            )
        new_keys: dict[str, Any] = {"android_mcp_decoded_dir": output_dir}
        if resp.get("apk_sha256"):
            new_keys["android_mcp_apk_sha256"] = resp["apk_sha256"]
        if resp.get("manifest_path"):
            new_keys["android_mcp_manifest_path"] = resp["manifest_path"]
        # fix §240 -- locked merge into mcp_handles_json so parallel
        # group-1 stages don't overwrite each other's disjoint keys.
        await self._merge_handles_locked(target_id, new_keys)
        _log.info(
            "vr.android.apk_decode target=%s output_dir=%s",
            target_id, output_dir,
        )

    async def _android_jadx_decompile(
        self,
        target_id: str,
        descriptor: dict[str, Any],
        current_handles: dict[str, Any],
        tracker: StageTracker,
    ) -> None:
        del current_handles, tracker  # dispatch contract; consumed by sibling stages
        apk_path = self._resolve_apk_path(descriptor)
        # fix §267 -- mirror apktool_decode's force=True. Without it, a
        # retry after partial JADX failure trips JADX's "destination
        # exists" guard and perma-fails until manual cleanup. The
        # workspace dir is content-addressed by sha so overwriting is
        # the correct retry behavior; same reasoning the comment on
        # _android_apk_decode line ~480 spells out.
        resp = await self._android_mcp.forward(
            action="jadx_decompile", apk_path=apk_path, force=True, _agent_bypass=True,
        )
        if not isinstance(resp, dict) or resp.get("status") == "error":
            err = resp.get("error") if isinstance(resp, dict) else resp
            raise TargetAnalysisError(
                f"android-mcp.jadx_decompile failed: {err}",
            )
        # jadx returns either ``sources_dir`` (preferred -- the parent of
        # the per-class trees) or ``output_dir`` (root). Persist both
        # when present so downstream YARA / find_secrets can pick.
        sources_dir = resp.get("sources_dir") or resp.get("output_dir")
        if not sources_dir:
            raise TargetAnalysisError(
                f"android-mcp.jadx_decompile returned no sources_dir / output_dir: {resp!r}",
            )
        new_keys: dict[str, Any] = {"android_mcp_decompiled_dir": sources_dir}
        if resp.get("output_dir") and resp.get("output_dir") != sources_dir:
            new_keys["android_mcp_jadx_root"] = resp["output_dir"]
        if isinstance(resp.get("class_count"), int):
            new_keys["android_mcp_jadx_class_count"] = resp["class_count"]
        # fix §240 -- locked merge so parallel group-1 stages don't
        # overwrite each other's disjoint keys.
        await self._merge_handles_locked(target_id, new_keys)
        _log.info(
            "vr.android.jadx_decompile target=%s sources_dir=%s classes=%s",
            target_id, sources_dir, resp.get("class_count"),
        )

    async def _android_react_native_extract(
        self,
        target_id: str,
        descriptor: dict[str, Any],
        current_handles: dict[str, Any],
        tracker: StageTracker,
    ) -> None:
        """Extract + decompile + slice the React Native JS bundle from
        the APK, when one exists.

        Calls android-mcp's ``react_native_extract`` tool which reads
        the APK directly (no dependency on apktool output) and writes
        per-module / per-slice JS files into a content-addressed
        staging dir. The returned ``decompiled_dir`` lands in the
        target's handles under ``android_mcp_rn_decompiled_dir`` so
        ``_android_index_decompiled`` can junction it into the unified
        staging tree.

        Soft-skips when the APK contains no RN bundle -- the tool
        returns ``decompiled_dir=None`` and we record that as a
        ``{"skipped": "no rn bundle"}`` handle entry so the unified
        index stage knows to only feed the jadx tree.
        """
        del current_handles, tracker  # dispatch contract; consumed elsewhere
        apk_path = self._resolve_apk_path(descriptor)
        resp = await self._android_mcp.forward(
            action="react_native_extract",
            apk_path=apk_path,
            force=True,
            _agent_bypass=True,
        )
        if not isinstance(resp, dict) or resp.get("status") == "error":
            err = resp.get("error") if isinstance(resp, dict) else resp
            raise TargetAnalysisError(
                f"android-mcp.react_native_extract failed: {err}",
            )
        decompiled_dir = resp.get("decompiled_dir")
        bundles_found = resp.get("bundles_found") or []
        if not decompiled_dir:
            await self._merge_handles_locked(
                target_id,
                {"android_mcp_rn_extract": {
                    "skipped": "no rn bundle",
                    "bundles_found": 0,
                }},
            )
            _log.info(
                "vr.android.react_native_extract target=%s -- no RN bundle in APK",
                target_id,
            )
            return
        new_keys: dict[str, Any] = {
            "android_mcp_rn_decompiled_dir": decompiled_dir,
            "android_mcp_rn_extract": {
                "bundles_found": len(bundles_found),
                "bundle_kinds": [b.get("kind") for b in bundles_found],
                "js_module_count": resp.get("js_module_count"),
                "sourcemap_used": resp.get("sourcemap_used"),
                "cache_hit": resp.get("cache_hit"),
            },
        }
        await self._merge_handles_locked(target_id, new_keys)
        _log.info(
            "vr.android.react_native_extract target=%s decompiled_dir=%s "
            "bundles=%d modules=%d sourcemap=%s cache_hit=%s",
            target_id, decompiled_dir, len(bundles_found),
            resp.get("js_module_count"), resp.get("sourcemap_used"),
            resp.get("cache_hit"),
        )

    async def _android_index_decompiled(
        self,
        target_id: str,
        descriptor: dict[str, Any],
        current_handles: dict[str, Any],
        tracker: StageTracker,
    ) -> None:
        """Build ONE audit-mcp index over both the jadx Java tree AND
        the React Native JS decompile (when present).

        Personas see a single ``audit_mcp_decompiled_index_id`` whose
        semantic_search / read_function / callers_of span both
        languages. No prompt-side index-id juggling, no bridge fan-out
        -- audit-mcp's own FastIndexer recognises ``.java`` / ``.kt`` /
        ``.js`` / ``.jsx`` / ``.ts`` / ``.tsx`` by extension and the
        ``language="auto"`` switch turns on multi-language detection.

        Implementation: builds a per-target staging dir at
        ``~/.android-mcp/work/apk-unified-<sha[:16]>/`` and drops a
        junction (Windows) or symlink (POSIX) into it pointing at each
        source tree:

            staging/java/   -> jadx output (always, when jadx ran)
            staging/react/  -> RN decompile (only when bundle present)

        audit-mcp's FastIndexer recurses through the links; the
        combined index has functions, call-graphs, embeddings spanning
        both languages. Junctions are zero-copy and free on disk.

        Soft-skips when neither java nor react dir is present.
        """
        del tracker  # dispatch contract; state owned by _run_android_stage
        apk_path = self._resolve_apk_path(descriptor)
        java_dir = current_handles.get("android_mcp_decompiled_dir")
        react_dir = current_handles.get("android_mcp_rn_decompiled_dir")
        # The apktool extract holds AndroidManifest.xml + res/ + smali --
        # MSTG-ARCH-* audits literally need to read the manifest, and
        # MSTG-PLATFORM / MSTG-STORAGE audits need res/xml/ +
        # res/values/. audit-mcp's FastIndexer skips non-source files
        # by extension so junctioning the dir adds zero index nodes,
        # but `read_lines` walks any file under the index root -- so
        # manifest + resources become reachable via the same index_id
        # the personas already use. Without this an ARCH-1 audit dies
        # on `read_lines: file_path escapes index root`.
        apktool_dir = current_handles.get("android_mcp_decoded_dir")
        if not (isinstance(java_dir, str) and java_dir) and \
           not (isinstance(react_dir, str) and react_dir):
            await self._merge_handles_locked(
                target_id,
                {"audit_mcp_decompiled_index": {
                    "skipped": "no jadx or rn output",
                }},
            )
            _log.warning(
                "vr.android.index_decompiled target=%s apk=%s skipped -- "
                "no java or react decompile dir in handles",
                target_id, apk_path,
            )
            return

        # Build the unified staging dir. Cache-key on the APK sha so a
        # re-run on the same APK reuses the same staging path (the
        # junctions inside re-resolve to the current jadx + rn dirs).
        apk_sha = current_handles.get("android_mcp_apk_sha256") or \
            _hash_path_for_cache(apk_path)
        workdir = await _resolve_android_mcp_workdir()
        staging = await asyncio.to_thread(
            _build_unified_staging,
            workdir,
            apk_sha=str(apk_sha),
            java_dir=java_dir if isinstance(java_dir, str) else None,
            react_dir=react_dir if isinstance(react_dir, str) else None,
            apktool_dir=apktool_dir if isinstance(apktool_dir, str) else None,
        )

        # Probe the staging dir for present source extensions and pass
        # the union of languages explicitly. Passing ``auto`` lets
        # trailmark's detect_languages drop minority languages (an
        # APK's 691 decompiled JS slices lose to its 13k Java classes
        # + 45k smali files, so .js gets filtered out and the cached
        # Java-only graph is returned). Anything the staging actually
        # contains we want indexed, regardless of count, so Kotlin
        # source / native JNI / TypeScript bundles all show up too.
        langs = _detect_staging_languages(Path(staging))
        kickoff = await self._audit_mcp.forward(
            action="index_codebase",
            path=staging,
            language=",".join(langs) if langs else "auto",
        )
        if not isinstance(kickoff, dict) or kickoff.get("status") == "error":
            err = kickoff.get("error") if isinstance(kickoff, dict) else kickoff
            raise TargetAnalysisError(
                f"audit_mcp.index_codebase (unified) failed: {err}",
            )
        index_id = (
            kickoff.get("index_id")
            or (kickoff.get("data") or {}).get("index_id")
        )
        if not index_id:
            raise TargetAnalysisError(
                f"audit_mcp.index_codebase returned no index_id: {kickoff!r}",
            )

        # fix \u00a7270 -- long-tail audit-mcp indexing on a unified Java +
        # React tree can run for hours, bounded by the ingestion poll
        # timeout (schema default 4h, operator-tunable via
        # ConfigRegistry vr/ingestion_poll_timeout_s). Inline poll at
        # 60s intervals -- see prior \u00a7270 fallback note.
        await self._poll_audit_mcp(index_id, interval_s=60.0)

        await self._merge_handles_locked(target_id, {
            "audit_mcp_decompiled_index_id": index_id,
            "audit_mcp_decompiled_indexed_at": utc_now().isoformat(),
            "audit_mcp_unified_staging_dir": staging,
        })
        _log.info(
            "vr.android.index_decompiled target=%s apk=%s index_id=%s "
            "staging=%s java=%s react=%s",
            target_id, apk_path, index_id, staging,
            bool(java_dir), bool(react_dir),
        )

    async def _android_static_summary(
        self,
        target_id: str,
        descriptor: dict[str, Any],
        current_handles: dict[str, Any],
        tracker: StageTracker,
    ) -> None:
        del tracker  # dispatch contract; state owned by _run_android_stage
        apk_path = self._resolve_apk_path(descriptor)
        # The static summary is composed in-repo:
        # apktool's decoded text AndroidManifest.xml supplies package /
        # version / permissions / exported components / sdk; the APK
        # signing block supplies certificates + scheme; a LIEF pass over
        # the bundled native libraries supplies hardening + JNI surface;
        # and a component inventory supplies the SBOM. Runs after
        # APK_DECODE so the decoded manifest is on disk.
        from aila.platform.apk import (
            analyze_apk_natives,
            build_sbom,
            parse_manifest,
            parse_signing,
        )

        decoded_dir = current_handles.get("android_mcp_decoded_dir")
        if not isinstance(decoded_dir, str) or not decoded_dir:
            raise TargetAnalysisError(
                "static_summary needs the APK_DECODE output_dir "
                "(android_mcp_decoded_dir); the apktool stage did not run.",
            )
        manifest = await asyncio.to_thread(parse_manifest, decoded_dir)
        signing = await asyncio.to_thread(parse_signing, apk_path)
        native = await asyncio.to_thread(analyze_apk_natives, apk_path)
        sbom = await asyncio.to_thread(build_sbom, apk_path, native)

        native_libs = [
            lib["path"] for lib in native.get("libraries", [])
            if isinstance(lib, dict) and lib.get("path")
        ]
        resp: dict[str, Any] = {
            "package": manifest.get("package", ""),
            "version_name": manifest.get("version_name", ""),
            "version_code": manifest.get("version_code", ""),
            "min_sdk": manifest.get("min_sdk", ""),
            "target_sdk": manifest.get("target_sdk", ""),
            "compile_sdk": manifest.get("compile_sdk", ""),
            "application_class": manifest.get("application_class", ""),
            "main_activity": manifest.get("main_activity", ""),
            "permissions": manifest.get("permissions", []),
            "dangerous_permissions": manifest.get("dangerous_permissions", []),
            "exported_activities": manifest.get("exported_activities", []),
            "exported_services": manifest.get("exported_services", []),
            "exported_receivers": manifest.get("exported_receivers", []),
            "exported_providers": manifest.get("exported_providers", []),
            "exported_components": manifest.get("exported_components", []),
            "debuggable": manifest.get("debuggable"),
            "allow_backup": manifest.get("allow_backup"),
            "uses_cleartext_traffic": manifest.get("uses_cleartext_traffic"),
            "network_security_config": manifest.get(
                "network_security_config", "",
            ),
            "custom_schemes": manifest.get("custom_schemes", []),
            "deep_link_hosts": manifest.get("deep_link_hosts", []),
            "certificates": signing.get("certificates", []),
            "signing_scheme": signing.get("signing_scheme", ""),
            "signing_schemes": signing.get("schemes", []),
            "native_libs": native_libs,
            "native_analysis": native,
            "sbom": sbom,
            "summary_source": "in-repo",
        }
        if manifest.get("error"):
            resp["manifest_error"] = manifest["error"]
        # The full static summary (permission list, every certificate,
        # every exported-component class name, per-library native detail)
        # can be large on real APKs.
        # Embedding it verbatim in ``mcp_handles_json`` made every
        # /vr/targets list request parse + serialize the blob, and
        # bloated worker logs that echo the row state. Persist to a
        # content-addressed artifact under ``VR_TARGET_ARTIFACT_DIR``
        # and keep only the digest + pointer inline. The PDF renderer
        # and any other full-payload consumer pulls the file via
        # ``load_target_artifact_payload``.
        artifact_root = await _resolve_artifact_root()
        artifact_ref = _write_target_artifact(
            artifact_root, target_id, "static_summary", resp,
        )
        digest = _static_summary_digest_fields(resp)
        inline_ref: dict[str, Any] = {**artifact_ref, **digest}
        new_keys: dict[str, Any] = {"android_mcp_static_summary": inline_ref}
        package = resp.get("package")
        if isinstance(package, str) and package:
            # Mirror the existing uploaded_filename pattern so the
            # frontend display name can fall back to the package id
            # once STATIC_SUMMARY completes (PRD §C-21).
            new_keys["android_mcp_package_name"] = package
        # fix §240 -- locked merge so parallel group-1 stages don't
        # overwrite each other's disjoint keys.
        await self._merge_handles_locked(target_id, new_keys)
        _log.info(
            "vr.android.static_summary target=%s package=%s permissions=%d "
            "artifact=%s size=%d",
            target_id, package,
            len(resp.get("permissions") or []),
            artifact_ref["_artifact_path"], artifact_ref["_artifact_size"],
        )

    # ─── per-kind ingestion ─────────────────────────────────────────────

    async def _ingest_source_repo(
        self,
        target_id: str,
        descriptor: dict[str, Any],
    ) -> tuple[dict[str, Any], str | None, list[str]]:
        try:
            descriptor = normalize_source_descriptor(descriptor, server_transition=True)
        except ValueError as exc:
            raise TargetAnalysisError(f"Invalid source_repo descriptor: {exc}") from exc
        source_type = descriptor["source_type"]
        if source_type == "pending":
            raise TargetAnalysisError(
                "source_repo target requires a Git or uploaded archive source",
            )
        mcp_path: str
        ref = descriptor.get("ref") or "main"
        icuhub_archive_sha256: str | None = None
        icuhub_archive_size = 0
        if source_type == "icuhub":
            staged_path, resolved_ref, icuhub_archive_sha256, icuhub_archive_size = (
                await _stage_icuhub_source(target_id, descriptor)
            )
            mcp_path = await _resolve_contained_staged_source(
                target_id,
                descriptor,
                staged_path,
            )
            ref = resolved_ref or descriptor.get("ref") or "HEAD"

        elif source_type == "archive":
            # API and audit-mcp mount this same absolute staging root.
            mcp_path = await _resolve_contained_staged_source(
                target_id,
                descriptor,
                descriptor["source_path"],
            )
        elif source_type == "git":
            repo_url = descriptor["repo_url"]
            clone_resp = await self._clone_repo(repo_url, descriptor.get("ref") or "")
            clone_path = clone_resp.get("path")
            if not isinstance(clone_path, str) or not clone_path:
                raise TargetAnalysisError(
                    "audit_mcp.clone_repo returned no source path",
                )
            mcp_path = clone_path
            ref = (
                clone_resp.get("resolved_ref")
                or clone_resp.get("ref")
                or descriptor.get("ref")
                or "HEAD"
            )
            _log.info(
                "vr.mcp_clone target=%s resolved_ref=%s",
                target_id,
                ref,
            )
        else:
            raise TargetAnalysisError(f"unsupported source type: {source_type}")

        kickoff = await self._audit_mcp.forward(
            action="index_codebase", path=mcp_path,
        )
        if kickoff.get("status") == "error":
            detail = redact_git_source_text(str(kickoff.get("error") or "unknown error"))
            raise TargetAnalysisError(
                f"audit_mcp.index_codebase failed: {detail}",
            )
        index_id = (
            kickoff.get("index_id")
            or kickoff.get("codebase_id")
            or kickoff.get("id")
            or (kickoff.get("data") or {}).get("index_id")
        )
        if not index_id:
            raise TargetAnalysisError(
                "audit_mcp.index_codebase returned no index_id",
            )

        await self._poll_audit_mcp(index_id)

        # Language detection -- prefer byte-weighted ranking against the
        # actual repo bytes over audit_mcp.detect_languages because the
        # MCP tool returns trailmark's "languages present" list with no
        # weighting. ``languages[0]`` is whatever happens to come first
        # in trailmark's iteration order, which on firefox is 'python'
        # (~30 MiB of mach/taskcluster scripts) instead of 'cpp' (~3 GiB
        # of Gecko/SpiderMonkey/etc.). That misclassification poisons
        # capability_profile + suppresses C++-applicable tools across
        # the entire investigation loop -- agent then concludes "no C++
        # code here" and gives up.
        #
        # Byte-weighted ranking against the local mcp_path is reliable
        # when AILA + the MCP workstation share a filesystem (single-host
        # dev setup, current deployment). When AILA can't read the path
        # (future remote MCP), the byte-counter returns (None, []) and
        # we fall back to detect_languages even though it lies, because
        # any signal beats no signal.
        language = None
        secondaries: list[str] = []
        byte_primary, byte_secondaries = _detect_primary_language_from_path(mcp_path)
        if byte_primary:
            language = byte_primary
            secondaries = byte_secondaries
        else:
            try:
                langs = await self._audit_mcp.forward(
                    action="detect_languages", path=mcp_path,
                )
                if isinstance(langs, dict):
                    primary = (
                        langs.get("primary_language")
                        or (langs.get("languages") or [None])[0]
                    )
                    if isinstance(primary, str):
                        language = primary
                    other = langs.get("languages") or []
                    secondaries = [
                        s for s in other
                        if isinstance(s, str) and s != language
                    ]
            except (OSError, RuntimeError, TimeoutError) as exc:
                _log.warning(
                    "audit_mcp.detect_languages failed for %s: %s -- "
                    "leaving language unset (byte-counter also unavailable)",
                    index_id, exc,
                )

        # Provenance comes from the canonical descriptor, so a completed
        # ingestion cannot erase upload metadata or revive a prior source's
        # repo_url / ICUHUB selection / resolved ref.
        handles = source_transition_handles(descriptor)
        handles.update({
            "audit_mcp_index_id": index_id,
            "mcp_path": mcp_path,
        })
        if source_type == "git":
            handles["ref"] = ref
            handles["resolved_ref"] = ref
        elif source_type == "icuhub":
            handles["icuhub_resolved_ref"] = ref
            handles["source_archive_sha256"] = icuhub_archive_sha256
            handles["source_archive_size_bytes"] = icuhub_archive_size
            handles["source_staging_path"] = mcp_path
        return handles, language, secondaries

    async def _ingest_binary(
        self,
        kind: TargetKind,
        descriptor: dict[str, Any],
        current_handles: dict[str, Any] | None = None,
    ) -> tuple[dict[str, Any], str | None]:
        """Bind a binary target on the REA MCP by absolute local path.

        Two paths:

        1. The browser uploaded the file via POST ``/vr/targets/{id}/upload``
           -- that endpoint staged the bytes on the local disk and stored
           the path in ``mcp_handles_json`` as ``target_path``. We re-open
           it (REA retains the analysis database across re-opens of the
           same path, so this is cheap).
        2. Operator pasted a path in the descriptor that exists on the
           REA host's filesystem. Open it directly.

        Either way the result handle is ``target_path`` -- there is no
        upload / binary_id registration step.
        """
        from aila.modules.vr.services.binary_path import (
            TARGET_PATH_DESCRIPTOR_KEYS,
            binary_path_from_target,
        )

        current_handles = current_handles or {}
        binary_path = binary_path_from_target(descriptor, current_handles)
        if not binary_path:
            raise TargetAnalysisError(
                f"{kind.value} target requires an upload via "
                f"POST /vr/targets/{{id}}/upload, or a descriptor field "
                f"naming a local file path REA can open: "
                f"{list(TARGET_PATH_DESCRIPTOR_KEYS)}",
            )

        opened = await self._rea.forward(action="open_binary", path=binary_path)
        if opened.get("status") == "error":
            raise TargetAnalysisError(
                f"rea.open_binary failed: {opened.get('error')}",
            )

        language = None
        try:
            survey = await self._rea.forward(
                action="binary_overview", target_path=binary_path,
            )
            if isinstance(survey, dict):
                lang_guess = survey.get("primary_language") or survey.get("language")
                if isinstance(lang_guess, str):
                    language = lang_guess.lower()
        except (OSError, RuntimeError, TimeoutError) as exc:
            _log.warning(
                "rea.binary_overview failed for %s: %s -- leaving language unset",
                binary_path, exc,
            )

        handles: dict[str, Any] = {"target_path": binary_path}
        # Preserve upload metadata across re-analysis.
        if current_handles.get("uploaded_filename"):
            handles["uploaded_filename"] = current_handles["uploaded_filename"]
        if current_handles.get("uploaded_sha256"):
            handles["uploaded_sha256"] = current_handles["uploaded_sha256"]
        if descriptor.get("kernel_version"):
            handles["kernel_version"] = descriptor["kernel_version"]
        if descriptor.get("arch"):
            handles["arch"] = descriptor["arch"]
        if descriptor.get("hypervisor_kind"):
            handles["hypervisor_kind"] = descriptor["hypervisor_kind"]
        return handles, language

    # ─── polling ────────────────────────────────────────────────────────

    async def _clone_repo(self, repo_url: str, ref: str) -> dict[str, Any]:
        """Clone through audit-mcp, polling its asynchronous task envelope."""
        response = await self._audit_mcp.forward(
            action="clone_repo",
            repo_url=repo_url,
            ref=ref,
        )
        poll_timeout_s = await _cfg.get_float("ingestion_poll_timeout_s")
        loop = asyncio.get_running_loop()
        deadline = loop.time() + poll_timeout_s
        task_id: str | None = None
        while True:
            status_value = response.get("status")
            if status_value == "completed" and isinstance(response.get("result"), dict):
                response = response["result"]
                status_value = response.get("status")
            if status_value not in {"pending", "running"}:
                break
            task_id = response.get("task_id") or response.get("id") or task_id
            if not isinstance(task_id, str) or not task_id:
                raise TargetAnalysisError(
                    "audit_mcp.clone_repo returned pending without a task_id",
                )
            remaining = deadline - loop.time()
            if remaining <= 0:
                raise TargetAnalysisError(
                    f"audit_mcp.clone_repo timed out after {poll_timeout_s:.0f}s",
                )
            await asyncio.sleep(min(_POLL_INTERVAL_SECONDS, remaining))
            response = await self._audit_mcp.forward(
                action="poll_task",
                task_id=task_id,
            )

        if response.get("status") != "ready":
            error_kind = response.get("error_kind") or "clone_failed"
            detail = redact_git_source_text(
                str(response.get("error") or "unknown clone error"),
            )[:500]
            raise TargetAnalysisError(
                f"audit_mcp.clone_repo failed ({error_kind}): {detail}",
            )
        return response

    async def _poll_audit_mcp(
        self, index_id: str, interval_s: float | None = None,
    ) -> None:
        """Poll ``audit_mcp.poll_index`` until READY / FAILED / timeout.

        ``interval_s`` overrides the default ``_POLL_INTERVAL_SECONDS``
        (3.0). The override exists for \u00a7270 -- long-tail audit-mcp
        indexing (decompiled APK Java trees in particular: trailmark +
        semble cold-build on a ~100k-class jadx output can run for
        hours) is still bound by the ingestion poll timeout (schema
        default 4h, ConfigRegistry vr/ingestion_poll_timeout_s) but
        doesn't need a 3-second poll cadence the entire way. A 60s
        cadence cuts the per-call HTTP traffic to audit-mcp by 20x and
        keeps log noise proportional to the wait.
        """
        sleep_for = interval_s if interval_s is not None else _POLL_INTERVAL_SECONDS
        poll_timeout_s = await _cfg.get_float("ingestion_poll_timeout_s")
        deadline = utc_now().timestamp() + poll_timeout_s
        while utc_now().timestamp() < deadline:
            resp = await self._audit_mcp.forward(
                action="poll_index", index_id=index_id,
            )
            state = (resp or {}).get("state") or (resp or {}).get("status")
            if state in {"READY", "ready", "complete", "completed"}:
                return
            if state in {"FAILED", "failed", "error"}:
                raise TargetAnalysisError(
                    f"audit_mcp index failed: {resp.get('error') or resp}",
                )
            await asyncio.sleep(sleep_for)
        raise TargetAnalysisError(
            f"audit_mcp index timed out after {poll_timeout_s:.0f}s",
        )

    # ─── DB transitions ─────────────────────────────────────────────────

    async def _load(self, target_id: str) -> VRTargetRecord:
        async with UnitOfWork() as uow:
            row = (await uow.session.exec(
                _select(VRTargetRecord).where(VRTargetRecord.id == target_id),
            )).first()
            if row is None:
                raise TargetAnalysisError(f"target {target_id} not found")
            return row

