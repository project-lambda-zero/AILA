"""Selected-team and platform-admin isolation for the platform event stream."""
from __future__ import annotations

import json
from types import SimpleNamespace
from uuid import uuid4

from aila.api.auth import TeamContext
from aila.api.events import (
    emit_platform_event,
    investigation_status_recipients,
    subscribe_user,
    unsubscribe_user,
)
from aila.api.routers import sessions as session_router
from aila.api.routers import sse_events
from aila.platform.services.team_scope import team_context_scope
from aila.storage.database import async_session_scope
from aila.storage.db_models import SessionMessageRecord, TeamMemberRecord, UserRecord


async def test_event_fanout_filters_regular_selected_admin_and_platform_scopes() -> None:
    user_id = f"user-{uuid4().hex}"
    team_a = f"team-a-{uuid4().hex}"
    team_b = f"team-b-{uuid4().hex}"
    subscriptions = {
        "regular_a": await subscribe_user(user_id, team_id=team_a),
        "regular_b": await subscribe_user(user_id, team_id=team_b),
        "selected_admin_a": await subscribe_user(
            user_id, team_id=team_a, is_platform_admin=True
        ),
        "selected_admin_b": await subscribe_user(
            user_id, team_id=team_b, is_platform_admin=True
        ),
        "platform_admin": await subscribe_user(user_id, is_platform_admin=True),
        "team_less_regular": await subscribe_user(user_id),
    }
    try:
        metadata = {"session_id": "session-a", "change": "created"}
        await emit_platform_event(user_id, "session.changed", metadata, team_id=team_a)
        for name in ("regular_a", "selected_admin_a", "platform_admin"):
            frame = json.loads(subscriptions[name].get_nowait())
            assert frame["team_id"] == team_a
            assert frame["data"] == metadata
        for name in ("regular_b", "selected_admin_b", "team_less_regular"):
            assert subscriptions[name].empty()

        await emit_platform_event(user_id, "session.changed", metadata, team_id=team_b)
        for name in ("regular_b", "selected_admin_b", "platform_admin"):
            assert json.loads(subscriptions[name].get_nowait())["team_id"] == team_b
        for name in ("regular_a", "selected_admin_a", "team_less_regular"):
            assert subscriptions[name].empty()

        await emit_platform_event(user_id, "session.changed", metadata, team_id=None)
        assert json.loads(subscriptions["platform_admin"].get_nowait())["team_id"] is None
        assert json.loads(subscriptions["team_less_regular"].get_nowait())["team_id"] is None
        for name in ("regular_a", "regular_b", "selected_admin_a", "selected_admin_b"):
            assert subscriptions[name].empty()
    finally:
        for queue in subscriptions.values():
            await unsubscribe_user(user_id, queue)


async def test_event_stream_pins_canonically_resolved_team_for_connection(
    monkeypatch,
) -> None:
    user_id = f"user-{uuid4().hex}"
    selected_team = f"team-{uuid4().hex}"
    auth = SimpleNamespace(
        user_id=user_id,
        team_id=selected_team,
        is_platform_admin=True,
    )
    captured: list[tuple[str, str | None, bool]] = []
    original_subscribe = sse_events.subscribe_user

    async def _subscribe(
        subscriber_id: str,
        *,
        team_id: str | None,
        is_platform_admin: bool,
    ):
        captured.append((subscriber_id, team_id, is_platform_admin))
        return await original_subscribe(
            subscriber_id,
            team_id=team_id,
            is_platform_admin=is_platform_admin,
        )

    class _DisconnectedRequest:
        async def is_disconnected(self) -> bool:
            return True

    monkeypatch.setattr(sse_events, "subscribe_user", _subscribe)
    monkeypatch.setattr(sse_events, "enforce_sse_cap", lambda: None)

    response = await sse_events.stream_events(
        _DisconnectedRequest(),
        auth,
        _team_id=selected_team,
    )
    async for _frame in response.body_iterator:
        raise AssertionError("A disconnected stream should not emit frames")

    assert captured == [(user_id, selected_team, True)]


async def test_session_message_metadata_event_keeps_payload_and_carries_scope(
    monkeypatch,
) -> None:
    observed: list[tuple[str, str, dict, str | None]] = []

    async def _observe(
        user_id: str,
        event_type: str,
        data: dict,
        *,
        team_id: str | None,
    ) -> None:
        observed.append((user_id, event_type, data, team_id))

    monkeypatch.setattr(session_router, "emit_platform_event", _observe)
    message = SessionMessageRecord(
        id="message-1",
        session_id="session-1",
        role="assistant",
        content="private transcript content",
    )
    auth = SimpleNamespace(user_id="user-1", team_id="team-a")

    await session_router._emit_session_message_changed(auth, message.session_id, message)

    assert observed == [
        (
            "user-1",
            session_router.SESSION_MESSAGE_CHANGED,
            {
                "session_id": "session-1",
                "message_id": "message-1",
                "role": "assistant",
                "change": "created",
            },
            "team-a",
        )
    ]
    assert "private transcript content" not in str(observed)


async def test_investigation_recipients_ignore_selected_ambient_team(
    test_db: None,
) -> None:
    del test_db
    suffix = uuid4().hex
    team_a = f"team-a-{suffix}"
    team_b = f"team-b-{suffix}"
    primary_a = f"primary-a-{suffix}"
    member_a = f"member-a-{suffix}"
    home_less_admin = f"admin-{suffix}"
    primary_b = f"primary-b-{suffix}"
    users = [
        UserRecord(id=primary_a, username=primary_a, role="operator", team_id=team_a),
        UserRecord(id=member_a, username=member_a, role="operator", team_id=f"home-{suffix}"),
        UserRecord(id=home_less_admin, username=home_less_admin, role="admin", team_id=None),
        UserRecord(id=primary_b, username=primary_b, role="operator", team_id=team_b),
    ]
    async with async_session_scope() as session:
        for user in users:
            session.add(user)
        session.add(TeamMemberRecord(team_id=team_a, user_id=member_a))
        await session.commit()

    with team_context_scope(TeamContext(team_id=team_a, is_admin=False)):
        recipients = await investigation_status_recipients(team_a)

    assert set(recipients) == {primary_a, member_a, home_less_admin}
    assert primary_b not in recipients
