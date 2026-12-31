"""Platform event bus for SSE delivery.

Per-connection ``asyncio.Queue`` via a process-wide
:class:`aila.platform.sse.UserFanoutRegistry`. Subscription keys combine the
user id and pinned effective team, so multiple browser tabs for one user each
get an independent stream without receiving another selected team's events.
An unselected platform administrator uses a cross-team subscription key.
Bounded queues (``QUEUE_MAXSIZE``) prevent unbounded memory growth when a tab
stalls.

Usage::

    from aila.api.events import emit_platform_event

    await emit_platform_event(
        user_id="abc123",
        event_type="scan_complete",
        data={"run_id": "xyz", "status": "done"},
        team_id="team-a",
    )

Event types delivered on ``GET /events/stream`` (the SSE ``event:`` line and
the JSON ``type`` key carry the same value):

``notification``
    A persisted NotificationRecord the user should see.
``scan_complete`` / ``finding_arrived`` / ``sbd_complete`` /
``system_unreachable``
    Vulnerability and system lifecycle notices.
``investigation.status_changed``
    An investigation's ``status`` column changed and the write committed.
    ``data`` is ``{module, investigation_id, status, previous_status}``
    (``previous_status`` is null for a newly created row). Produced by
    :func:`install_investigation_status_forwarder` from the
    ``entity.status_changed`` domain event, so writes made in worker
    processes arrive through the Redis domain-event bridge. Delivered to
    every active user of the investigation's team (primary team or team
    membership) and to god-tier admins (users without a team).
``project.status_changed``
    A project's ``status`` column changed and the write committed (forensics
    projects). ``data`` is ``{module, project_id, status, previous_status}``;
    produced and delivered exactly like ``investigation.status_changed``.
"""
from __future__ import annotations

__all__ = [
    "INVESTIGATION_STATUS_CHANGED",
    "PROJECT_STATUS_CHANGED",
    "QUEUE_MAXSIZE",
    "STREAM_REVALIDATE",
    "emit_platform_event",
    "install_investigation_status_forwarder",
    "investigation_status_recipients",
    "notify_stream_revalidation",
    "subscribe_user",
    "uninstall_investigation_status_forwarder",
    "unsubscribe_user",
]

import asyncio
import json
import logging
from concurrent.futures import Future
from datetime import UTC, datetime

from sqlalchemy import or_
from sqlmodel import select

from ..platform.events.bus import publish
from ..platform.events.bus import subscribe as bus_subscribe
from ..platform.events.bus import unsubscribe as bus_unsubscribe
from ..platform.events.domain_events import DomainEvent, EntityStatusChanged, EntityStatusChangedPayload
from ..platform.sse import QUEUE_MAXSIZE, UserFanoutRegistry
from ..storage.database import async_session_scope
from ..storage.db_models import TeamMemberRecord, UserRecord
from .auth import TeamContext

INVESTIGATION_STATUS_CHANGED = "investigation.status_changed"
PROJECT_STATUS_CHANGED = "project.status_changed"
STREAM_REVALIDATE = "stream.revalidate"
_STREAM_REVALIDATE_ENTITY = "stream.authorization"

# ``entity_kind`` -> (SSE event type, payload key carrying the entity id).
_STATUS_FRAMES: dict[str, tuple[str, str]] = {
    "investigation": (INVESTIGATION_STATUS_CHANGED, "investigation_id"),
    "project": (PROJECT_STATUS_CHANGED, "project_id"),
}

_log = logging.getLogger(__name__)

# Process-wide fan-out registry. Keys are internal (user, effective-scope)
# subscription keys; each queue's key is retained for precise cleanup.
_registry = UserFanoutRegistry(queue_maxsize=QUEUE_MAXSIZE)
_subscription_keys: dict[asyncio.Queue[str], str] = {}


def _subscription_key(user_id: str, team_id: str | None, *, cross_team: bool = False) -> str:
    """Encode a fanout key without conflating platform scope and a team id."""
    return json.dumps([user_id, "*" if cross_team else team_id], separators=(",", ":"))


async def subscribe_user(
    user_id: str,
    *,
    team_id: str | None = None,
    is_platform_admin: bool = False,
) -> asyncio.Queue[str]:
    """Register one queue pinned to the caller's effective team scope.

    Selected team administrators and regular users receive only their exact
    team. An unselected platform administrator receives every team and
    platform-scope event. A team-less non-admin subscription receives only
    platform-scope events, never cross-team traffic.
    """
    cross_team = is_platform_admin and team_id is None
    key = _subscription_key(user_id, team_id, cross_team=cross_team)
    queue = await _registry.subscribe(key)
    _subscription_keys[queue] = key
    return queue


async def unsubscribe_user(user_id: str, queue: asyncio.Queue[str]) -> None:
    """Remove one scoped connection without disturbing its sibling tabs."""
    del user_id  # The immutable subscription key retains the pinned identity.
    key = _subscription_keys.pop(queue, None)
    if key is not None:
        await _registry.unsubscribe(key, queue)


async def emit_platform_event(
    user_id: str,
    event_type: str,
    data: dict,
    *,
    team_id: str | None = None,
) -> None:
    """Emit an event to exact-scope and unselected-platform-admin streams.

    A tab whose bounded queue is full is skipped with a warning so one slow
    tab does not backpressure siblings or the caller. The notification is
    still persisted to the database separately via NotificationRecord.
    """
    payload = json.dumps(
        {
            "type": event_type,
            "data": data,
            "user_id": user_id,
            "team_id": team_id,
            "timestamp": datetime.now(UTC).isoformat(),
        }
    )
    await _registry.emit(_subscription_key(user_id, team_id), payload)
    await _registry.emit(_subscription_key(user_id, None, cross_team=True), payload)


async def _deliver_stream_revalidation(event: EntityStatusChanged) -> None:
    await emit_platform_event(
        event.payload.entity_id,
        STREAM_REVALIDATE,
        {"reason": event.payload.status},
        team_id=event.team_id,
    )


def notify_stream_revalidation(user_id: str, *, team_id: str | None, reason: str) -> None:
    """Wake resource streams after a committed principal or membership change.

    EntityStatusChanged uses the established domain-event journal and Redis
    bridge, so the signal also reaches API processes other than the writer.
    """
    publish(EntityStatusChanged(
        team_id=team_id,
        source_module="platform",
        payload=EntityStatusChangedPayload(
            module_id="platform",
            entity_kind=_STREAM_REVALIDATE_ENTITY,
            entity_id=user_id,
            status=reason,
        ),
    ))


async def investigation_status_recipients(team_id: str | None) -> list[str]:
    """Return the user ids that may see an investigation owned by ``team_id``.

    Active users whose primary team is ``team_id``, active members of that
    team via TeamMemberRecord, and god-tier admins (``team_id`` NULL,
    TEAM-06) who see every team's data. A NULL-team investigation reaches
    god-tier admins only.
    """
    scope = [UserRecord.team_id.is_(None)]  # type: ignore[union-attr]
    if team_id is not None:
        scope.append(UserRecord.team_id == team_id)
        scope.append(
            UserRecord.id.in_(  # type: ignore[attr-defined]
                select(TeamMemberRecord.user_id).where(TeamMemberRecord.team_id == team_id),
            ),
        )
    async with async_session_scope(
        team_context=TeamContext(team_id=None, is_admin=True)
    ) as session:
        rows = await session.exec(
            select(UserRecord.id).where(UserRecord.is_active.is_(True), or_(*scope)),  # type: ignore[attr-defined]
        )
        return sorted(set(rows.all()))


async def _deliver_investigation_status(event: EntityStatusChanged) -> None:
    payload = event.payload
    event_type, id_key = _STATUS_FRAMES[payload.entity_kind]
    data = {
        "module": payload.module_id,
        id_key: payload.entity_id,
        "status": payload.status,
        "previous_status": payload.previous_status,
    }
    for user_id in await investigation_status_recipients(event.team_id):
        await emit_platform_event(user_id, event_type, data, team_id=event.team_id)


_forwarder_loop: asyncio.AbstractEventLoop | None = None


def _forward_investigation_status(event: DomainEvent) -> None:
    """Forward status changes and authorization revalidation signals to SSE.

    Runs on whatever thread published (request handler, consumer task,
    worker thread), so delivery is handed to the API event loop that owns
    the SSE queues.
    """
    if not isinstance(event, EntityStatusChanged):
        return
    if event.payload.entity_kind not in {_STREAM_REVALIDATE_ENTITY, *_STATUS_FRAMES}:
        return
    loop = _forwarder_loop
    if loop is None or loop.is_closed():
        return
    delivery = (
        _deliver_stream_revalidation(event)
        if event.payload.entity_kind == _STREAM_REVALIDATE_ENTITY
        else _deliver_investigation_status(event)
    )
    future = asyncio.run_coroutine_threadsafe(delivery, loop)

    def _log_failure(done: Future[None]) -> None:
        if not done.cancelled() and (exc := done.exception()) is not None:
            _log.warning(
                "status push failed for %s: %s",
                event.payload.entity_id,
                exc,
            )

    future.add_done_callback(_log_failure)


def install_investigation_status_forwarder() -> None:
    """Subscribe the SSE forwarder to the domain event bus (idempotent).

    MUST be called from the API process's running event loop (the FastAPI
    lifespan hook); that loop owns every SSE subscriber queue.
    """
    global _forwarder_loop
    loop = asyncio.get_running_loop()
    if _forwarder_loop is None:
        bus_subscribe("sse_investigation_status", _forward_investigation_status)
    _forwarder_loop = loop


def uninstall_investigation_status_forwarder() -> None:
    """Detach the SSE forwarder (lifespan shutdown and test teardown)."""
    global _forwarder_loop
    bus_unsubscribe(_forward_investigation_status)
    _forwarder_loop = None
