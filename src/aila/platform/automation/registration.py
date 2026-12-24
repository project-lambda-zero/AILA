"""Identical API/worker construction of the automation action registry."""
from __future__ import annotations

from collections.abc import Iterable
from typing import TYPE_CHECKING

from aila.platform.automation.maintenance import register_maintenance_actions
from aila.platform.automation.registry import AutomationAction, AutomationRegistry
from aila.platform.modules.builtin import load_builtin_modules

if TYPE_CHECKING:
    from aila.platform.modules.protocol import ModuleProtocol

__all__ = ["build_automation_registry", "register_module_automation_actions"]


def register_module_automation_actions(
    registry: AutomationRegistry,
    modules: Iterable[ModuleProtocol],
) -> None:
    """Register descriptors discovered through ``ModuleProtocol`` only."""
    for module in modules:
        actions = module.automation_actions()
        if not isinstance(actions, tuple):
            raise TypeError(
                f"{module.module_id}.automation_actions() must return a tuple"
            )
        for action in actions:
            if not isinstance(action, AutomationAction):
                raise TypeError(
                    f"{module.module_id}.automation_actions() returned a non-action"
                )
            if action.module_id != module.module_id:
                raise ValueError(
                    f"Automation action {action.action_id!r} module_id does not match "
                    f"declaring module {module.module_id!r}"
                )
            registry.register(action)


def build_automation_registry() -> AutomationRegistry:
    """Build the same complete registry in API and every worker process."""
    registry = AutomationRegistry()
    register_maintenance_actions(registry)
    register_module_automation_actions(registry, load_builtin_modules())
    return registry
