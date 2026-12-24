"""Test helpers for submitting chat turns and executing their real worker inline."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import Any

from httpx import AsyncClient

from aila.api.auth import AuthContext
from aila.api.routers import sessions as session_router
from aila.platform.sessions.service import TurnSnapshot
from aila.platform.tasks import chat
from aila.platform.tasks.context import TaskContext


@dataclass
class InlineChatSubmissions:
    """Captured durable submissions with an optional real-worker bridge."""

    submissions: list[tuple[TurnSnapshot, dict[str, Any], AuthContext]] = field(default_factory=list)
    submitted: asyncio.Event = field(default_factory=asyncio.Event)
    app: Any = None

    def install(self, monkeypatch, app: Any = None) -> InlineChatSubmissions:
        self.app = app

        async def accept(turn, task_kwargs, auth):
            self.submissions.append((turn, task_kwargs, auth))
            self.submitted.set()
            return turn

        monkeypatch.setattr(session_router, "_enqueue_turn", accept)
        if app is not None:
            async def operation_app():
                return app, app.state.platform

            monkeypatch.setattr(chat, "_operation_app", operation_app)
        return self

    async def run_last(self) -> dict[str, Any]:
        if self.app is None:
            raise AssertionError("inline worker app is not installed")
        turn, kwargs, auth = self.submissions[-1]
        ctx = TaskContext(
            task_id=f"inline-{turn.id}-{turn.attempt}",
            job_try=1,
            user_id=turn.user_id,
            team_id=turn.team_id,
            owner_user_id=turn.user_id if auth.auth_type == "user" else None,
            execution_user_id=turn.user_id if auth.auth_type == "user" else None,
            icuhub_grant_id=turn.auth_snapshot.get("icuhub_grant_id"),
        )
        return await chat.run_chat_turn.__wrapped__(ctx, **kwargs)  # type: ignore[attr-defined]


async def session_events(
    client: AsyncClient,
    session_id: str,
    token: str,
    *,
    after: int = 0,
) -> list[dict[str, Any]]:
    response = await client.get(
        f"/sessions/{session_id}/events",
        params={"after": after},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200, response.text
    return [
        {
            "type": event["event_type"],
            "sequence": event["sequence"],
            **event["payload"],
        }
        for event in response.json()["data"]["events"]
    ]
