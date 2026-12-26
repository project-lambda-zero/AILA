from __future__ import annotations

from dataclasses import replace
from typing import TYPE_CHECKING, Any, get_args

from pydantic import BaseModel

from ..config import ApplicationSettings
from ..runtime.tools import ToolRegistry
from .protocol import (
    ModuleCapabilityDelivery,
    ModuleCapabilityProfile,
    ModuleCapabilityRisk,
    ModuleContext,
    ModuleProtocol,
    ModuleRuntime,
    TaskControlPolicy,
)

if TYPE_CHECKING:
    from ...storage.registry import ConfigRegistry, SchemaRegistry


_ALLOWED_ROLES = frozenset({"reader", "operator", "admin"})
_ALLOWED_RISKS = frozenset(get_args(ModuleCapabilityRisk))
_ALLOWED_DELIVERIES = frozenset(get_args(ModuleCapabilityDelivery))


class ModuleRegistry:
    """The single source of truth for all modules registered in a platform instance.

    Modules are registered once at startup via register(). After registration,
    the registry is used to resolve capability profiles for routing, build
    module-scoped tool registries, and dispatch requests to the correct runtime.
    Duplicate or invalid module IDs are rejected at registration time.
    """

    def __init__(self) -> None:
        self._modules: dict[str, ModuleProtocol] = {}

    def register(self, module: ModuleProtocol) -> ModuleProtocol:
        """Validate and add a module to the registry.

        Validates the module's ID format, capability profiles, and required tool
        declarations before storing. Raises ValueError if the module ID is already
        registered or fails any validation check.
        """
        self._validate_module(module)
        if module.module_id in self._modules:
            raise ValueError(f"Module {module.module_id!r} is already registered.")
        self._modules[module.module_id] = module
        return module

    def unregister(
        self,
        module_id: str,
        *,
        tool_registry: Any = None,
    ) -> ModuleProtocol:
        """Remove a module from the registry and return the removed instance (#41).

        Symmetric inverse of ``register()``:

        * Drops ``module_id`` from ``self._modules`` so subsequent calls to
          ``modules``, ``capability_profiles()``, ``build_runtimes()``, and
          ``require()`` no longer see the module.
        * When ``tool_registry`` is supplied, also unregisters every tool key in
          the module's ``required_tools()`` that is currently registered AND
          that is not owned by the platform (per ``PLATFORM_TOOL_KEYS``). The
          platform-owned keys are shared infrastructure -- removing them would
          break every other module.

        Routes declared via ``route_specs()`` stop being enumerated the moment
        the module is dropped; the caller owns re-mounting the API surface
        (routes are mounted at startup by ``_mount_module_routers``). Schema
        classes pushed to ``SchemaRegistry`` and config namespaces registered
        with ``ConfigRegistry`` are NOT withdrawn -- both map to persisted DB
        state (tables, ``ConfigEntryRecord``, ``SeedVersionRecord``) whose
        lifetime is the operator's responsibility, not the module registry's.

        Raises KeyError when ``module_id`` is not currently registered.
        """
        if module_id not in self._modules:
            available = ", ".join(sorted(self._modules))
            raise KeyError(
                f"Module {module_id!r} is not registered. Available: {available}."
            )
        module = self._modules.pop(module_id)
        if tool_registry is not None:
            # Local import matches build_runtimes() -- avoids the runtime.builder
            # -> modules circular import at module top level.
            from aila.platform.runtime.builder import PLATFORM_TOOL_KEYS

            registered_keys = set(tool_registry.keys)
            for tool_key in module.required_tools():
                if tool_key in PLATFORM_TOOL_KEYS:
                    continue
                if tool_key in registered_keys:
                    tool_registry.unregister(tool_key)
        return module

    @property
    def modules(self) -> list[ModuleProtocol]:
        return list(self._modules.values())

    def require(self, module_id: str) -> ModuleProtocol:
        """Return the registered module for the given ID, raising KeyError if absent."""
        if module_id not in self._modules:
            available = ", ".join(sorted(self._modules))
            raise KeyError(f"Module {module_id!r} is not registered. Available: {available}.")
        return self._modules[module_id]

    def task_control_policy_for(self, module_id: str) -> TaskControlPolicy | None:
        """Return the task-control policy for a registered module, or None.

        Unlike ``require``, an unknown module id is not an error: tasks whose
        track names no registered module keep the platform's default handling.
        """
        module = self._modules.get(module_id)
        if module is None:
            return None
        return module.task_control_policy()

    def first_with(self, capability: str) -> ModuleProtocol | None:
        """Return the first registered module exposing a callable named ``capability``.

        Shared API surfaces resolve domain data by capability rather than by
        naming a module. Registration order decides precedence when more than
        one module answers. Returns None when no registered module implements
        the capability, so callers degrade instead of raising.
        """
        for module in self.modules:
            candidate = getattr(module, capability, None)
            if callable(candidate):
                return module
        return None

    def all_with(self, capability: str) -> list[ModuleProtocol]:
        """Return every registered module exposing a callable named ``capability``.

        Used by surfaces that aggregate across modules (dashboards, search)
        rather than reading a single answer.
        """
        return [
            module
            for module in self.modules
            if callable(getattr(module, capability, None))
        ]

    def capability_profiles(self) -> list[ModuleCapabilityProfile]:
        """Return capability profiles for all registered modules in registration order.

        Consumed by ModuleRouter to build the routing prompt. The combined list
        covers every action the platform can dispatch.
        """
        profiles: list[ModuleCapabilityProfile] = []
        for module in self.modules:
            profiles.extend(module.capability_profiles())
        return profiles

    async def register_tools(
        self,
        tool_registry: Any,
        settings: ApplicationSettings,
        registry: ConfigRegistry | None = None,
        schema_registry: SchemaRegistry | None = None,
    ) -> None:
        """Call register_tools() on every registered module in registration order.

        Runs once at platform startup to populate the global tool registry with
        all module-specific tools. Platform-level tools are registered separately
        by build_platform_runtime().
        """
        for module in self.modules:
            await module.register_tools(tool_registry, settings, registry, schema_registry)

    def build_runtimes(self, context: ModuleContext, tool_registry: ToolRegistry) -> dict[str, ModuleRuntime]:
        """Build and return a runtime instance for every registered module.

        Each module receives a tool scope restricted to its declared required_tools()
        merged with PLATFORM_TOOL_KEYS. This is the per-module isolation boundary --
        a module cannot call tools it has not declared.
        """
        from aila.platform.runtime.builder import PLATFORM_TOOL_KEYS  # local import avoids circular
        runtimes: dict[str, ModuleRuntime] = {}
        for module in self.modules:
            # Merge platform tool keys with module-declared keys (per D-06, D-07).
            # Deduplication is handled by dict.fromkeys inside tool_registry.scope().
            merged_keys = [*PLATFORM_TOOL_KEYS, *module.required_tools()]
            module_scope = tool_registry.scope(*merged_keys)
            module_context = replace(context, tool_registry=module_scope)
            runtimes[module.module_id] = module.build_runtime(module_context)
        return runtimes

    @staticmethod
    def _validate_module(module: ModuleProtocol) -> None:
        module_id = str(getattr(module, "module_id", "")).strip()
        if not _is_valid_module_id(module_id):
            raise ValueError(
                f"Module id '{module_id}' is invalid. "
                "Use lowercase letters, digits, and underscore, starting with a letter."
            )

        profiles = list(module.capability_profiles())
        if not profiles:
            raise ValueError(f"Module '{module_id}' must declare at least one capability profile.")
        seen_actions: set[str] = set()
        for profile in profiles:
            if profile.module_id != module_id:
                raise ValueError(
                    f"Module '{module_id}' capability profile '{profile.action_id}' declares module_id="
                    f"'{profile.module_id}', which is inconsistent."
                )
            if not profile.action_id.startswith(module_id + "."):
                raise ValueError(
                    f"Module '{module_id}' action id '{profile.action_id}' must start with '{module_id}.'"
                )
            if profile.action_id in seen_actions:
                raise ValueError(f"Module '{module_id}' has duplicate action id '{profile.action_id}'.")
            seen_actions.add(profile.action_id)
            _validate_capability_metadata(module_id, profile)

        required_tool_keys = list(module.required_tools())
        if not required_tool_keys:
            raise ValueError(f"Module '{module_id}' must declare required_tools().")
        seen_tool_keys: set[str] = set()
        for tool_key in required_tool_keys:
            normalized = str(tool_key).strip()
            if not normalized:
                raise ValueError(f"Module '{module_id}' contains an empty required tool key.")
            if normalized in seen_tool_keys:
                raise ValueError(f"Module '{module_id}' repeats required tool key '{normalized}'.")
            seen_tool_keys.add(normalized)


def _validate_capability_metadata(
    module_id: str,
    profile: ModuleCapabilityProfile,
) -> None:
    """Fail registration when generic operation metadata is incomplete."""

    label = f"Module '{module_id}' capability profile '{profile.action_id}'"
    if not isinstance(profile.description, str) or not profile.description.strip():
        raise ValueError(f"{label} must include a description.")

    for field_name in ("payload_model", "options_model"):
        model = getattr(profile, field_name)
        if model is None:
            continue
        if not isinstance(model, type) or not issubclass(model, BaseModel):
            raise ValueError(
                f"{label} {field_name} must be a Pydantic BaseModel subclass or None."
            )

    if not isinstance(profile.risk, str) or profile.risk not in _ALLOWED_RISKS:
        raise ValueError(
            f"{label} has invalid risk {profile.risk!r}; expected one of {sorted(_ALLOWED_RISKS)}."
        )
    if not isinstance(profile.delivery, str) or profile.delivery not in _ALLOWED_DELIVERIES:
        raise ValueError(
            f"{label} has invalid delivery {profile.delivery!r}; "
            f"expected one of {sorted(_ALLOWED_DELIVERIES)}."
        )
    if profile.required_role is not None and (
        not isinstance(profile.required_role, str)
        or profile.required_role not in _ALLOWED_ROLES
    ):
        raise ValueError(
            f"{label} has invalid required_role {profile.required_role!r}; "
            f"expected one of {sorted(_ALLOWED_ROLES)} or None."
        )
    if not isinstance(profile.include_in_chat, bool):
        raise ValueError(f"{label} include_in_chat must be a boolean.")

    reason = profile.chat_exclusion_reason
    if profile.include_in_chat:
        if reason is not None:
            raise ValueError(
                f"{label} is chat-included and must not declare chat_exclusion_reason."
            )
    elif not isinstance(reason, str) or not reason.strip():
        raise ValueError(
            f"{label} is chat-excluded and must declare a non-empty chat_exclusion_reason."
        )


def _is_valid_module_id(module_id: str) -> bool:
    if not module_id:
        return False
    first = module_id[0]
    if not ("a" <= first <= "z"):
        return False
    for character in module_id:
        if ("a" <= character <= "z") or ("0" <= character <= "9") or character == "_":
            continue
        return False
    return True
