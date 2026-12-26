"""Tool catalog for the forensics module.

Discovers tool specs from the tools/ subpackage using the TOOL_ALIAS /
CAPABILITY / FACTORY pattern. Each tool module exposes these three
module-level constants.
"""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from importlib import import_module
from pkgutil import iter_modules
from typing import Any

from aila.config import Settings

__all__ = ["ToolSpec", "iter_tool_specs"]


@dataclass(frozen=True, slots=True)
class ToolSpec:
    """Descriptor pairing a tool alias with its factory callable."""

    alias: str
    module_id: str
    factory_fn: Any

    def key(self) -> str:
        """Return the full registry key ``forensics.<alias_lower>``."""
        return f"{self.module_id}.{self.alias.lower()}"

    def factory(self, settings: Settings) -> Any:
        """Instantiate the tool via the registered factory callable.

        Delegates to ``factory_fn`` which may be a class constructor or a
        free function returning the configured tool instance.
        """
        return self.factory_fn(settings)


@lru_cache(maxsize=1)
def iter_tool_specs() -> tuple[ToolSpec, ...]:
    """Discover every tool declared in ``forensics.tools``.

    Helper modules without ``TOOL_ALIAS`` and ``create_tool`` are ignored. A
    partial declaration or duplicate alias fails startup instead of silently
    removing a tool from both registration and operation discovery.
    """
    from aila.modules.forensics import tools

    specs: list[ToolSpec] = []
    seen_aliases: set[str] = set()
    for module_info in iter_modules(tools.__path__):
        if module_info.ispkg or module_info.name.startswith("_"):
            continue
        module = import_module(f"{tools.__name__}.{module_info.name}")
        alias = getattr(module, "TOOL_ALIAS", None)
        factory_fn = getattr(module, "create_tool", None)
        if alias is None and factory_fn is None:
            continue
        if not isinstance(alias, str) or not alias.strip() or not callable(factory_fn):
            raise ValueError(
                f"Forensics tool module '{module.__name__}' must declare both "
                "a non-empty TOOL_ALIAS and callable create_tool."
            )
        normalized = alias.strip()
        if normalized != normalized.lower() or normalized in seen_aliases:
            raise ValueError(
                f"Forensics tool alias {normalized!r} must be lowercase and unique."
            )
        seen_aliases.add(normalized)
        specs.append(
            ToolSpec(alias=normalized, module_id="forensics", factory_fn=factory_fn)
        )
    return tuple(specs)
