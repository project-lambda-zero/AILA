"""Dynamic ICUHUB tool discovery and exact per-tool agent authority."""
from __future__ import annotations

import logging
from typing import Any

import httpx
from sqlalchemy.exc import SQLAlchemyError

from aila.platform.mcp.factory import make_bridge
from aila.platform.mcp.tool_authority import declare_tool_authority
from aila.storage.registry import ConfigRegistry

__all__ = ["fetch_icuhub_agent_tools"]

_log = logging.getLogger(__name__)


def _enabled(value: object) -> bool:
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on"}
    return bool(value)


async def fetch_icuhub_agent_tools(
    module_id: str,
    *,
    recorder: Any | None = None,
) -> list[dict[str, Any]]:
    """Return currently advertised tools permitted for one reasoning module.

    Authority is replaced on every discovery. Unknown, unannotated, and write
    tools are denied unless the platform's explicit write flag is enabled.
    Disabled or unreachable ICUHUB service yields no tools, never stale access.
    """

    declare_tool_authority(module_id, "icuhub", ())
    try:
        specs = await make_bridge(
            "icuhub", module_id=module_id, recorder=recorder,
        ).list_tool_specs()
        allow_writes = _enabled(
            await ConfigRegistry().get("platform", "icuhub_mcp_allow_writes")
        )
        allowed = [
            spec for spec in specs
            if (spec.get("annotations") or {}).get("readOnlyHint") is True or allow_writes
        ]
        names = tuple(str(spec["name"]) for spec in allowed if spec.get("name"))
        declare_tool_authority(module_id, "icuhub", names)
        return allowed
    except (SQLAlchemyError, OSError, TimeoutError, RuntimeError, ValueError, httpx.HTTPError) as exc:
        _log.warning("ICUHUB tool discovery unavailable for %s: %s", module_id, type(exc).__name__)
        return []
