"""Validation-only reasoning actions must not masquerade as chat execution."""
from __future__ import annotations

from collections.abc import Callable

import pytest

from aila.modules.malware.module import create_module as create_malware_module
from aila.modules.vr.module import create_module as create_vr_module
from aila.platform.modules import ModuleProtocol, ModuleRegistry


@pytest.mark.parametrize(
    ("factory", "action_id", "canonical_paths"),
    [
        (
            create_vr_module,
            "vr.create_project",
            ("POST /vr/projects", "POST /vr/investigations"),
        ),
        (
            create_malware_module,
            "malware.analyze",
            ("POST /malware/projects", "POST /malware/investigations"),
        ),
    ],
)
def test_guidance_action_is_excluded_with_precise_canonical_reason(
    factory: Callable[[], ModuleProtocol],
    action_id: str,
    canonical_paths: tuple[str, ...],
) -> None:
    module = factory()
    profiles = module.capability_profiles()

    assert len(profiles) == 1
    profile = profiles[0]
    assert profile.action_id == action_id
    assert profile.include_in_chat is False
    assert profile.chat_exclusion_reason is not None
    assert "Validation-only guidance" in profile.chat_exclusion_reason
    for path in canonical_paths:
        assert path in profile.chat_exclusion_reason

    # Generic registration accepts the exclusion as complete audited metadata.
    ModuleRegistry().register(module)


@pytest.mark.parametrize(
    ("factory", "prefix", "expected_routes"),
    [
        (create_vr_module, "/vr", {("POST", "/projects"), ("POST", "/investigations")}),
        (
            create_malware_module,
            "/malware",
            {("POST", "/projects"), ("POST", "/investigations")},
        ),
    ],
)
def test_real_http_mutations_remain_canonical(
    factory: Callable[[], ModuleProtocol],
    prefix: str,
    expected_routes: set[tuple[str, str]],
) -> None:
    module = factory()
    specs = module.route_specs()

    spec = next(spec for spec in specs if spec.prefix == prefix)
    routes = {
        (method, route.path)
        for route in spec.router_factory().routes
        for method in getattr(route, "methods", set())
    }
    assert expected_routes <= routes
