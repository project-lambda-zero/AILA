"""Registration tests for generic module-action chat metadata."""
from __future__ import annotations

from dataclasses import replace
from typing import Any

import pytest
from pydantic import BaseModel

from aila.platform.modules import ModuleCapabilityProfile, ModuleRegistry


class _Payload(BaseModel):
    value: str = ""


class _Options(BaseModel):
    force: bool = False


def _profile(**overrides: Any) -> ModuleCapabilityProfile:
    profile = ModuleCapabilityProfile(
        module_id="fixture",
        action_id="fixture.run",
        description="Run the fixture action.",
        tools=["fixture.tool"],
        examples=["run the fixture"],
    )
    return replace(profile, **overrides)


class _Module:
    module_id = "fixture"

    def __init__(self, profile: ModuleCapabilityProfile) -> None:
        self._profile = profile

    def capability_profiles(self) -> list[ModuleCapabilityProfile]:
        return [self._profile]

    def required_tools(self) -> list[str]:
        return ["fixture.tool"]


def _register(profile: ModuleCapabilityProfile) -> None:
    ModuleRegistry().register(_Module(profile))  # type: ignore[arg-type]


def test_chat_metadata_defaults_are_conservative_and_included() -> None:
    profile = _profile()

    assert profile.payload_model is None
    assert profile.options_model is None
    assert profile.risk == "write"
    assert profile.delivery == "json"
    assert profile.required_role is None
    assert profile.include_in_chat is True
    assert profile.chat_exclusion_reason is None
    _register(profile)


def test_typed_payload_and_options_models_register() -> None:
    _register(_profile(payload_model=_Payload, options_model=_Options))


@pytest.mark.parametrize("field_name", ["payload_model", "options_model"])
def test_non_pydantic_schema_models_fail_registration(field_name: str) -> None:
    with pytest.raises(ValueError, match=field_name):
        _register(_profile(**{field_name: dict}))


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"risk": "safe"}, "invalid risk"),
        ({"delivery": "text"}, "invalid delivery"),
        ({"required_role": "root"}, "invalid required_role"),
        ({"include_in_chat": "yes"}, "include_in_chat must be a boolean"),
    ],
)
def test_invalid_effect_and_role_metadata_fails_generically(
    overrides: dict[str, Any], message: str,
) -> None:
    with pytest.raises(ValueError, match=message):
        _register(_profile(**overrides))


@pytest.mark.parametrize("reason", [None, "", "   "])
def test_excluded_action_requires_an_auditable_reason(reason: str | None) -> None:
    with pytest.raises(ValueError, match="chat_exclusion_reason"):
        _register(_profile(include_in_chat=False, chat_exclusion_reason=reason))


def test_included_action_rejects_stale_exclusion_reason() -> None:
    with pytest.raises(ValueError, match="must not declare chat_exclusion_reason"):
        _register(_profile(chat_exclusion_reason="not applicable"))


def test_explicitly_excluded_action_registers_with_reason() -> None:
    _register(
        _profile(
            include_in_chat=False,
            chat_exclusion_reason="Validation only; use the canonical HTTP operation.",
        )
    )
