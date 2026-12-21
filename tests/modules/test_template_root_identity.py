"""Template re-enqueue preserves the shared root ICUHUB identity."""
from __future__ import annotations

from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from starlette.requests import Request

from aila.api.auth import AuthContext
from aila.modules._template import api_router as template_api

pytestmark = pytest.mark.asyncio


class _Queue:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    async def submit(self, **kwargs: Any) -> None:
        self.calls.append(kwargs)


def _endpoint() -> Any:
    router = template_api.create_template_router()
    route = next(
        item
        for item in router.routes
        if getattr(item, "path", None)
        == "/investigations/{investigation_id}/re-enqueue"
    )
    return cast(Any, getattr(route, "endpoint"))


@pytest.mark.parametrize(
    ("auth_type", "user_id", "team_id", "supplied_grant", "resolved_grant"),
    [
        ("user", "user-current", "team-selected", None, "grant-current"),
        (
            "user",
            "user-explicit",
            "team-selected",
            "grant-explicit",
            "grant-explicit",
        ),
        ("user", "user-unlinked", "team-selected", None, None),
        ("api_key", "key-fixed", "team-fixed", None, None),
        ("system", "system", None, None, None),
    ],
    ids=["current", "explicit", "unlinked", "api-key", "system"],
)
async def test_reenqueue_persists_resolved_root_grant_in_queue_identity(
    monkeypatch: pytest.MonkeyPatch,
    auth_type: str,
    user_id: str,
    team_id: str | None,
    supplied_grant: str | None,
    resolved_grant: str | None,
) -> None:
    monkeypatch.setattr(template_api.limiter, "enabled", False)
    resolver = AsyncMock(return_value=resolved_grant)
    queue = _Queue()
    monkeypatch.setattr(
        "aila.platform.tasks.queue.resolve_root_icuhub_grant", resolver
    )
    monkeypatch.setattr(
        "aila.platform.tasks.queue.TaskQueue", lambda *_args, **_kwargs: queue
    )
    lifecycle_calls: list[str] = []

    async def reenqueue(
        investigation_id: str,
        *,
        prepare_submit: Any,
        **_kwargs: Any,
    ) -> dict[str, Any]:
        lifecycle_calls.append(investigation_id)
        send = await prepare_submit(investigation_id, "branch-1")
        await send()
        return {"status": "created"}

    monkeypatch.setattr(template_api, "reenqueue_investigation", reenqueue)
    auth = AuthContext(
        user_id=user_id,
        role="operator",
        auth_type=auth_type,
        team_id=team_id,
    )
    request = Request({
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/investigations/investigation-1/re-enqueue",
        "raw_path": b"/investigations/investigation-1/re-enqueue",
        "query_string": b"",
        "headers": [],
        "client": ("testclient", 50000),
        "server": ("testserver", 80),
    })
    result = await _endpoint()(
        request=request,
        investigation_id="investigation-1",
        icuhub_grant_id=supplied_grant,
        auth=auth,
    )

    assert result.data == {"status": "created"}
    assert lifecycle_calls == ["investigation-1"]
    resolver.assert_awaited_once_with(
        auth_type=auth_type,
        user_id=user_id,
        team_id=team_id,
        grant_id=supplied_grant,
    )
    assert len(queue.calls) == 1
    call = queue.calls[0]
    assert call["user_id"] == user_id
    assert call["team_id"] == team_id
    assert call["icuhub_grant_id"] == resolved_grant
    assert call["bypass_dedup"] is True
    assert call["kwargs"] == {
        "investigation_id": "investigation-1",
        "branch_id": "branch-1",
    }
