"""VR binding of the platform McpRegistryServiceBase.

Owns the VR-side ``MCP_SERVERS`` catalog and binds it (with the ``"vr"``
ConfigRegistry namespace) onto the platform base. The platform base owns
the resolve / probe / update logic; this module is module residue only.

To add a new MCP, append here AND add a matching field to
``VRConfigSchema``. The operator-facing UI auto-discovers from this list.
"""
from __future__ import annotations

from typing import ClassVar

from aila.platform.mcp.descriptor import (
    McpServerDescriptor,
    descriptors_from_static_specs,
)
from aila.platform.mcp.registry import McpRegistryServiceBase

__all__ = [
    "MCP_SERVERS",
    "MODULE_CAPABILITIES",
    "SERVER_CAPABILITY_DEFAULTS",
    "McpRegistryService",
    "get_descriptors",
]


MCP_SERVERS: tuple[dict[str, str], ...] = (
    {
        "id": "icuhub",
        "name": "icuhub",
        "description": "Standalone security operations integration hub with tenant-scoped dynamic read and governed action tools.",
        "env_var": "ICUHUB_URL",
        "config_key": "icuhub_base_url",
        "config_namespace": "platform",
        "default_url": "http://127.0.0.1:8080",
        "transport": "mcp-http",
    },
    {
        "id": "audit_mcp",
        "name": "audit-mcp",
        "description": (
            "Source-code audit MCP. Owns git clones, indexing, graph "
            "queries, scanners, taint analysis, fuzzing target ranking."
        ),
        "env_var": "AUDIT_MCP_URL",
        "config_key": "audit_mcp_url",
        "default_url": "http://127.0.0.1:18822",
    },
    {
        "id": "reverser_belt",
        "name": "reverser_belt",
        "description": (
            "AILA-owned binary analytics MCP (native MCP stdio server). "
            "Serves the capability / crypto / dataflow tool surface REA "
            "does not: capa_scan, checksec, classify_behavior, "
            "detect_crypto_primitives, interprocedural_taint, "
            "miasm_emulate, assess_exploitability, diff_binary, "
            "find_api_call_sites, and friends. Opens targets by LOCAL "
            "path (target_path) like REA."
        ),
        "env_var": "REVERSER_BELT_MCP_URL",
        "config_key": "reverser_belt_mcp_url",
        "default_url": "stdio://reverser_belt",
        "transport": "stdio",
    },
    {
        "id": "rea",
        "name": "rea",
        "description": (
            "REA (morluto/rea) reverse-engineering MCP. Native binary "
            "analysis over Ghidra/IDA/Hopper/Kuna providers: procedures, "
            "decompilation, call graphs, function comparison. First "
            "external MCP-native server; primary binary-analysis bridge."
        ),
        "env_var": "REA_MCP_URL",
        "config_key": "rea_mcp_url",
        "default_url": "stdio://rea",
        "transport": "stdio",
    },
    {
        "id": "android_mcp",
        "name": "android-mcp",
        "description": (
            "Android APK audit MCP. Owns apktool/jadx decoding, "
            "signing-scheme verification, native-lib hardening, and "
            "composite mobile risk scoring."
        ),
        "env_var": "ANDROID_MCP_URL",
        "config_key": "android_mcp_url",
        "default_url": "http://127.0.0.1:18823",
    },
)


# RFC-11 step 3 -- capability-based module binding. VR declares the
# capability tags it needs for each target kind; the platform's
# ``McpRegistryServiceBase.resolve_by_capability`` returns every enabled
# catalog row whose ``capability_tags`` column contains one of these
# tags. Falls back to the static ``MCP_SERVERS`` name map when the
# catalog is empty for this module scope so the pre-catalog behaviour
# stays byte-identical.
MODULE_CAPABILITIES: dict[str, tuple[str, ...]] = {
    "source_repo": ("source_audit",),
    "native_binary": ("binary_audit",),
    "ipa": ("binary_audit",),
    "jar": ("binary_audit",),
    "dotnet_assembly": ("binary_audit",),
    "kernel_image": ("binary_audit",),
    "kernel_module": ("binary_audit",),
    "hypervisor_image": ("binary_audit",),
    "android_apk": ("android_audit", "source_audit", "binary_audit"),
}

# Default capability tags each seeded server row advertises. Operators
# override per-instance via the ``PATCH /platform/mcp/instances/<id>``
# endpoint; the map here is only the initial fallback the researcher
# uses when a catalog row is missing a ``capability_tags`` set.
SERVER_CAPABILITY_DEFAULTS: dict[str, tuple[str, ...]] = {
    "icuhub": ("security_integrations",),
    "audit_mcp": ("source_audit",),
    "reverser_belt": ("binary_audit",),
    "rea": ("binary_audit",),
    "android_mcp": ("android_audit",),
}


class McpRegistryService(McpRegistryServiceBase):
    """Resolve current URL + probe health for each registered VR MCP."""

    _module_id: ClassVar[str] = "vr"
    _servers: ClassVar[tuple[dict[str, str], ...]] = MCP_SERVERS


def get_descriptors() -> tuple[McpServerDescriptor, ...]:
    """Return the VR module's :class:`McpServerDescriptor` set.

    Publishes ``MCP_SERVERS`` + ``SERVER_CAPABILITY_DEFAULTS`` through
    :func:`aila.platform.mcp.descriptor.descriptors_from_static_specs`
    so :class:`aila.platform.mcp.capability_registry.McpCapabilityRegistry`
    can resolve every VR-declared server BY CAPABILITY (RFC-11 step 3)
    without the platform hard-coding a per-module catalog. The VR
    ``create_module()`` calls this on startup and hands the result to
    ``default_capability_registry().declare_all('vr', ...)``.
    """
    return descriptors_from_static_specs(MCP_SERVERS, SERVER_CAPABILITY_DEFAULTS)
