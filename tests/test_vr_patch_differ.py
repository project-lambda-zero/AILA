from __future__ import annotations

from typing import Any

import pytest

from aila.modules.vr.tools.patch_differ import PatchDifferTool


class _FakeReverserBeltBridge:
    def __init__(self, result: dict[str, Any]) -> None:
        self.result = result
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def forward(self, *, action: str, **kwargs: Any) -> dict[str, Any]:
        self.calls.append((action, kwargs))
        return self.result


async def test_find_patched_functions_ranks_and_preserves_function_lists() -> None:
    added = [{"name": "new-function"}]
    removed = [{"name": "old-function"}]
    bridge = _FakeReverserBeltBridge(
        {
            "status": "ready",
            "changed": [
                {"name": "small-complexity-large-size", "complexity_diff": 2, "size_diff": 1000},
                {"name": "largest-complexity", "complexity_diff": -10, "size_diff": -2},
                {"name": "tied-complexity-larger-size", "complexity_diff": 5, "size_diff": -30},
                {"name": "tied-complexity-smaller-size", "complexity_diff": -5, "size_diff": 20},
                {"name": "null-deltas", "complexity_diff": None, "size_diff": None},
            ],
            "added": added,
            "removed": removed,
        }
    )

    result = await PatchDifferTool(bridge).forward(
        action="find_patched_functions",
        binary_id_old="old-binary",
        binary_id_new="new-binary",
        limit=4,
    )

    assert bridge.calls == [
        (
            "diff_binary",
            {"binary_id_old": "old-binary", "binary_id_new": "new-binary"},
        )
    ]
    assert [function["name"] for function in result["patched_functions"]] == [
        "largest-complexity",
        "tied-complexity-larger-size",
        "tied-complexity-smaller-size",
        "small-complexity-large-size",
    ]
    assert result["total_changed"] == 5
    assert result["added"] == added
    assert result["removed"] == removed


@pytest.mark.parametrize("limit", [0, -3])
async def test_find_patched_functions_enforces_minimum_limit_of_one(limit: int) -> None:
    bridge = _FakeReverserBeltBridge(
        {
            "status": "ready",
            "changed": [
                {"name": "most-changed", "complexity_diff": 4, "size_diff": 2},
                {"name": "least-changed", "complexity_diff": 1, "size_diff": 1},
            ],
        }
    )

    result = await PatchDifferTool(bridge).forward(
        action="find_patched_functions",
        binary_id_old="old-binary",
        binary_id_new="new-binary",
        limit=limit,
    )

    assert [function["name"] for function in result["patched_functions"]] == ["most-changed"]
    assert result["total_changed"] == 2


async def test_find_patched_functions_passes_non_ready_response_through() -> None:
    response = {"status": "pending", "task_id": "diff-task", "progress": {"percent": 25}}
    bridge = _FakeReverserBeltBridge(response)

    result = await PatchDifferTool(bridge).forward(
        action="find_patched_functions",
        binary_id_old="old-binary",
        binary_id_new="new-binary",
    )

    assert result is response
    assert len(bridge.calls) == 1


@pytest.mark.parametrize(
    "kwargs",
    [
        {},
        {"binary_id_old": "old-binary"},
        {"binary_id_new": "new-binary"},
        {"binary_id_old": "", "binary_id_new": "new-binary"},
    ],
)
async def test_find_patched_functions_validates_ids_before_calling_bridge(kwargs: dict[str, str]) -> None:
    bridge = _FakeReverserBeltBridge({"status": "ready"})

    result = await PatchDifferTool(bridge).forward(action="find_patched_functions", **kwargs)

    assert result == {
        "status": "error",
        "error": "binary_id_old and binary_id_new are required.",
    }
    assert bridge.calls == []


@pytest.mark.parametrize(
    ("action", "bridge_action"),
    [("diff_binaries", "diff_binary"), ("diff_function", "diff_function")],
)
async def test_other_actions_keep_forwarding_to_configured_bridge(action: str, bridge_action: str) -> None:
    response = {"status": "ready", "value": action}
    bridge = _FakeReverserBeltBridge(response)

    result = await PatchDifferTool(bridge).forward(
        action=action,
        binary_id_old="old-binary",
        binary_id_new="new-binary",
    )

    assert result is response
    assert bridge.calls == [
        (
            bridge_action,
            {"binary_id_old": "old-binary", "binary_id_new": "new-binary"},
        )
    ]
