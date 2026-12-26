"""Target contracts (v0.4.5 -- backend-managed ingestion).

The operator never provides or sees MCP-internal ids. Per-kind
descriptor carries only what the operator actually knows:

  source_repo:      canonical Git, ICUHUB, or uploaded-archive source
  native_binary:    binary_path (or uploaded file ref)
  kernel_image:     image_path, kernel_version, arch
  kernel_module:    ko_path, module_name
  hypervisor_image: binary_path, hypervisor_kind, version
  cve:              cve_id, vendor
  protocol_capture: pcap_path, protocol
  crash_input:      crash_artifact_path, parent_finding_id
  patch_diff:       vulnerable_ref, patched_ref, repo_url

The backend ingests the artifact via TargetAnalysisService (calls
audit_mcp.index_codebase / ida.upload / etc.), stores the resulting
internal handles privately, and surfaces analysis_state to the UI.
"""
from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from aila.platform.contracts.enums import AnalysisState, TargetStatus, TargetTagSource
from aila.platform.services.git_source import (
    normalize_git_clone_url,
    normalize_git_ref,
    redact_git_source_text,
)
from aila.platform.services.source_materialization import normalize_icuhub_ref

__all__ = [
    "AnalysisState",
    "TargetKind",
    "TargetStatus",
    "TargetTag",
    "TargetTagSource",
    "VRTargetCreate",
    "VRTargetPatch",
    "VRTargetSummary",
    "normalize_source_descriptor",
    "public_target_descriptor",
    "source_descriptor_generation",
]


_SOURCE_TYPES = frozenset({"pending", "git", "icuhub", "archive"})
_SERVER_STAGING_KEYS = frozenset({
    "source_archive",
    "source_archive_name",
    "source_archive_sha256",
    "source_archive_size_bytes",
    "source_path",
})
_SOURCE_TRANSITION_KEYS = frozenset({
    "source_type",
    "source_origin",
    "repo_url",
    "icuhub_connection_id",
    "icuhub_repository",
    "icuhub_requested_ref",
    "icuhub_resolved_ref",
    "resolved_ref",
    "ref",
    "branch",
    "source_archive",
    "source_archive_name",
    "source_archive_sha256",
    "source_archive_size_bytes",
    "source_path",
    "source_generation",
    "source_fingerprint",
})


def _required_text(descriptor: Mapping[str, Any], key: str) -> str:
    value = descriptor.get(key)
    if value is None:
        raise ValueError(f"source descriptor {key} is required")
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"source descriptor {key} must be a non-empty string")
    return value.strip()


def _optional_text(descriptor: Mapping[str, Any], key: str) -> str | None:
    value = descriptor.get(key)
    if value is None:
        return None
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"source descriptor {key} must be a non-empty string")
    return value.strip()


def source_descriptor_generation(descriptor: Mapping[str, Any]) -> int:
    value = descriptor.get("source_generation", 1)
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError("source descriptor source_generation must be a non-negative integer")
    return value


def normalize_source_descriptor(
    descriptor: Mapping[str, Any],
    *,
    source_type: str | None = None,
    generation: int | None = None,
    archive: Mapping[str, Any] | None = None,
    server_transition: bool = False,
) -> dict[str, Any]:
    """Return the single canonical source descriptor for every source transition.

    Public target creation accepts only pending, remote-Git, and ICUHUB source
    identities. Archive metadata and local staging paths are accepted only when
    ``server_transition=True`` on an upload/staging or persisted-worker path.

    Git, ICUHUB, and uploaded archives are mutually exclusive. Requested refs
    live only in ``ref``; resolved refs and ingestion paths never survive a
    later source transition. Generation changes are explicit and the content
    fingerprint is recomputed rather than trusted from caller input.
    """
    generic = {
        key: value
        for key, value in descriptor.items()
        if key not in _SOURCE_TRANSITION_KEYS
    }
    has_git = bool(descriptor.get("repo_url"))
    has_icuhub = bool(
        descriptor.get("icuhub_connection_id")
        or descriptor.get("icuhub_repository")
    )
    selected = source_type or descriptor.get("source_type")
    if selected is None:
        if has_git and has_icuhub:
            raise ValueError("source descriptor cannot combine repo_url and ICUHUB")
        if has_icuhub:
            selected = "icuhub"
        elif has_git:
            selected = "git"
        else:
            selected = "pending"
    if not isinstance(selected, str) or selected not in _SOURCE_TYPES:
        raise ValueError("source descriptor source_type is invalid")
    if not server_transition and (
        selected == "archive"
        or archive is not None
        or any(key in descriptor for key in _SERVER_STAGING_KEYS)
    ):
        raise ValueError(
            "archive descriptors and source_path are server-generated; "
            "create a pending target and upload an archive instead",
        )

    normalized: dict[str, Any] = {**generic, "source_type": selected}
    fingerprint_payload: dict[str, Any]
    if selected == "git":
        repo_url = normalize_git_clone_url(
            _required_text(descriptor, "repo_url"),
            allow_local=False,
        )
        ref = normalize_git_ref(
            _optional_text(descriptor, "ref") or _optional_text(descriptor, "branch"),
        )
        normalized["repo_url"] = repo_url
        if ref is not None:
            normalized["ref"] = ref
        fingerprint_payload = {"source_type": "git", "repo_url": repo_url, "ref": ref}
    elif selected == "icuhub":
        connection_id = _required_text(descriptor, "icuhub_connection_id")
        raw_repository = descriptor.get("icuhub_repository")
        if isinstance(raw_repository, str) and raw_repository != raw_repository.strip():
            raise ValueError("icuhub_repository must not contain surrounding whitespace")
        repository = _optional_text(descriptor, "icuhub_repository")
        ref = normalize_icuhub_ref(
            descriptor.get("ref") if descriptor.get("ref") is not None else descriptor.get("branch"),
        )
        normalized["icuhub_connection_id"] = connection_id
        if repository is not None:
            normalized["icuhub_repository"] = repository
        if ref is not None:
            normalized["ref"] = ref
        fingerprint_payload = {
            "source_type": "icuhub",
            "icuhub_connection_id": connection_id,
            "icuhub_repository": repository,
            "ref": ref,
        }
    elif selected == "archive":
        archive_values = archive or descriptor
        normalized["source_archive_name"] = _required_text(
            archive_values, "source_archive_name",
        )
        normalized["source_archive_sha256"] = _required_text(
            archive_values, "source_archive_sha256",
        )
        size = archive_values.get("source_archive_size_bytes")
        if isinstance(size, bool) or not isinstance(size, int) or size < 1:
            raise ValueError("source descriptor source_archive_size_bytes must be positive")
        normalized["source_archive_size_bytes"] = size
        normalized["source_path"] = _required_text(archive_values, "source_path")
        fingerprint_payload = {
            "source_type": "archive",
            "source_archive_sha256": normalized["source_archive_sha256"],
        }
    else:
        fingerprint_payload = {"source_type": "pending"}

    next_generation = generation if generation is not None else source_descriptor_generation(
        descriptor,
    )
    if selected == "pending" and generation is None and "source_generation" not in descriptor:
        next_generation = 0
    if selected != "pending" and next_generation == 0 and generation is None:
        next_generation = 1
    if isinstance(next_generation, bool) or not isinstance(next_generation, int) or next_generation < 0:
        raise ValueError("source generation must be a non-negative integer")
    normalized["source_generation"] = next_generation
    fingerprint_input = json.dumps(
        fingerprint_payload,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")
    normalized["source_fingerprint"] = hashlib.sha256(fingerprint_input).hexdigest()
    return normalized


def public_target_descriptor(descriptor: Mapping[str, Any]) -> dict[str, Any]:
    """Project a descriptor without internal staging paths or legacy URL secrets."""
    public = dict(descriptor)
    public.pop("source_path", None)
    for key in ("repo_url", "download_url"):
        value = public.get(key)
        if isinstance(value, str):
            public[key] = redact_git_source_text(value)
    return public


class TargetKind(StrEnum):
    """What kind of artifact the target represents (D-45, v0.5 GA-54)."""

    NATIVE_BINARY = "native_binary"
    SOURCE_REPO = "source_repo"
    CVE = "cve"
    PROTOCOL_CAPTURE = "protocol_capture"
    CRASH_INPUT = "crash_input"
    PATCH_DIFF = "patch_diff"
    ANDROID_APK = "android_apk"
    IPA = "ipa"
    JAR = "jar"
    DOTNET_ASSEMBLY = "dotnet_assembly"
    # v0.5 GA-54 -- kernel + hypervisor target kinds
    KERNEL_IMAGE = "kernel_image"
    KERNEL_MODULE = "kernel_module"
    HYPERVISOR_IMAGE = "hypervisor_image"


class TargetTag(BaseModel):
    """One tag entry -- combines string label with provenance."""

    model_config = ConfigDict(extra="forbid")

    tag: str = Field(min_length=1, max_length=128)
    source: TargetTagSource = TargetTagSource.OPERATOR


class VRTargetCreate(BaseModel):
    """Operator-supplied fields for a new target.

    The descriptor carries ONLY operator-known fields. Backend ingests
    via TargetAnalysisService asynchronously.
    """

    model_config = ConfigDict(extra="forbid")

    workspace_id: str = Field(min_length=1, max_length=64)
    display_name: str = Field(min_length=1, max_length=255)
    kind: TargetKind
    descriptor: dict[str, Any] = Field(
        default_factory=dict,
        description=(
            "Kind-specific operator-known fields. NEVER contains "
            "backend MCP ids -- those are populated automatically."
        ),
    )
    primary_language: str | None = Field(
        default=None,
        max_length=32,
        description=(
            "Optional -- backend auto-detects post-ingestion when omitted."
        ),
    )
    secondary_languages: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)


class VRTargetSummary(BaseModel):
    """Read-only projection."""

    model_config = ConfigDict(extra="forbid")

    id: str
    workspace_id: str
    workspace_name: str | None = None
    display_name: str
    kind: TargetKind
    descriptor: dict[str, Any] = Field(default_factory=dict)
    uploaded_filename: str | None = Field(
        default=None,
        description=(
            "When the operator uploaded a binary via POST /vr/targets/{id}/upload, "
            "this is the original filename. None otherwise. Projected from "
            "the backend-internal mcp_handles_json -- never settable directly."
        ),
    )
    android_package_name: str | None = Field(
        default=None,
        description=(
            "For kind=android_apk only: the Android application package id "
            "(e.g. 'com.examplecorp.selfservis') populated from the in-repo "
            "static summary during STATIC_SUMMARY. None until that stage "
            "completes. Projected from mcp_handles_json.android_mcp_package_name "
            "-- never settable directly. Frontend uses this as the row "
            "label once it is populated."
        ),
    )
    apk_overview: dict[str, Any] | None = Field(
        default=None,
        description=(
            "For kind=android_apk only. Projected from mcp_handles_json "
            "after the pipeline completes (APK_DECODE \u2192 JADX_DECOMPILE "
            "\u2192 INDEX_DECOMPILED \u2192 STATIC_SUMMARY). Keys:\n"
            "  - sha256, decoded_dir, manifest_path (APK_DECODE)\n"
            "  - decompiled_dir, jadx_root, jadx_class_count (JADX_DECOMPILE)\n"
            "  - audit_mcp_index_id, audit_mcp_indexed_at (INDEX_DECOMPILED)\n"
            "  - static_summary {package, version_name, version_code,\n"
            "    min_sdk, target_sdk, permissions, exported_*, native_libs,\n"
            "    certificates, signing_scheme, ...} (STATIC_SUMMARY)\n"
            "None when kind != android_apk OR the pipeline hasn't progressed "
            "far enough to write any handles. Frontend renders an "
            "Android APK overview card from this projection."
        ),
    )
    primary_language: str | None = None
    secondary_languages: list[str] = Field(default_factory=list)
    status: TargetStatus
    analysis_state: AnalysisState
    analysis_state_message: str | None = None
    analysis_started_at: str | None = None
    analysis_completed_at: str | None = None
    analysis_stages: dict[str, Any] | None = Field(
        default=None,
        description=(
            "Per-stage analysis status -- ingestion / capability_profile / "
            "function_ranking. Each stage carries its own state (pending / "
            "running / done / failed), started_at, completed_at, attempts, "
            "and error message. UI uses this to show progress + offer "
            "stage-level resume. Migration 060 + StageTracker."
        ),
    )
    tags: list[TargetTag] = Field(default_factory=list)
    created_at: str | None = None
    updated_at: str | None = None


class VRTargetPatch(BaseModel):
    """Operator-mutable fields. ``workspace_id``, ``kind``, ``descriptor``
    are immutable after creation -- recreate the target instead."""

    model_config = ConfigDict(extra="forbid")

    display_name: str | None = Field(default=None, min_length=1, max_length=255)
    primary_language: str | None = Field(default=None, max_length=32)
    secondary_languages: list[str] | None = None
    status: TargetStatus | None = None
    tags: list[str] | None = None
