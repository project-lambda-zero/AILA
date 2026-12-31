"""SSE events router -- GET /events/stream.

Streams platform events to authenticated users via Server-Sent Events.

One persistent connection per user. Pings every 15 seconds.
Max connection lifetime: 5 minutes (client auto-reconnects via the frontend
``useSseStream`` hook in ``frontend/src/api/sse.ts`` with exponential
back-off; the single consumer is the shell's LiveEventsProvider).

Per D-04: endpoint is at ``/events/stream``.
Per D-17: rate-limited to 10 connection attempts per user per minute.
Per D-13: connection closes after MAX_CONNECTION_S and client reconnects.
Per D-19: ping keepalive sent every PING_INTERVAL_S.
"""
from __future__ import annotations

__all__ = ["router"]

import asyncio
import json
import logging
from collections.abc import AsyncGenerator

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import StreamingResponse

from aila.api.auth import AuthContext, require_user_or_api_key
from aila.api.events import STREAM_REVALIDATE, subscribe_user, unsubscribe_user
from aila.api.limiter import limiter
from aila.api.metrics import ACTIVE_SSE
from aila.api.sse_gate import enforce_sse_cap

router = APIRouter(prefix="/events", tags=["events"], dependencies=[Depends(require_user_or_api_key)])
_log = logging.getLogger(__name__)

MEDIA_TYPE_SSE = "text/event-stream"
PING_INTERVAL_S: int = 15
MAX_CONNECTION_S: int = 300  # 5 minutes


@router.get(
    "/stream",
    response_class=StreamingResponse,
    summary="SSE event stream for authenticated user (RT-01)",
    responses={
        200: {
            "description": "SSE event stream with platform events",
            "content": {
                "text/event-stream": {
                    "schema": {
                        "type": "string",
                        "description": (
                            "Server-Sent Events stream. Each frame has an "
                            "``event:`` line (the event type) and a ``data:`` "
                            "line (JSON payload with keys: type, data, user_id, team_id, "
                            "timestamp). Comment lines ``: ping`` are keepalives."
                        ),
                    },
                },
            },
        },
    },
)
@limiter.limit("10/minute")
async def stream_events(
    request: Request,
    auth: AuthContext = Depends(require_user_or_api_key),
    _team_id: str | None = Query(
        default=None,
        alias="team_id",
        description="Effective resource team; validated by canonical authentication.",
    ),
) -> StreamingResponse:
    """Stream platform events for the authenticated user via SSE.

    Opens one queue-backed SSE stream per user. Events are emitted by
    ``emit_platform_event()`` from any part of the platform (scan worker,
    findings upsert, SbD task completion, etc.).

    Connection lifecycle:
    - Pings every PING_INTERVAL_S seconds to prevent proxy timeout.
    - Closes after MAX_CONNECTION_S (5 min) -- client reconnects automatically.
    - On client disconnect, cleans up the in-process queue.

    Event frame format::

        event: scan_complete
        data: {"type": "scan_complete", "data": {...}, "user_id": "...", "timestamp": "..."}

    Keepalive frame format::

        : ping

    Per D-04, D-13, D-17, D-19.
    """
    # #60 global SSE ceiling: refuse a new stream when ACTIVE_SSE is at
    # or above the configured cap so a runaway reconnect loop cannot
    # grow live connections without bound. Already-open streams keep
    # streaming; the caller receives 503 + Retry-After.
    enforce_sse_cap()
    stream_user_id = auth.user_id
    stream_team_id = auth.team_id
    stream_is_platform_admin = auth.is_platform_admin

    async def _generator() -> AsyncGenerator[str, None]:
        # 60-6: ACTIVE_SSE gauge tracks live SSE connections. The outer
        # try/finally guarantees .dec() runs on every exit path (normal
        # completion, client disconnect, or an exception raised by
        # subscribe_user before the inner try is entered).
        ACTIVE_SSE.inc()
        elapsed = 0.0
        try:
            queue = await subscribe_user(
                stream_user_id,
                team_id=stream_team_id,
                is_platform_admin=stream_is_platform_admin,
            )
            next_ping = float(PING_INTERVAL_S)

            try:
                while elapsed < MAX_CONNECTION_S:
                    # Check if client disconnected
                    if await request.is_disconnected():
                        break

                    # Drain all available events without blocking
                    while True:
                        try:
                            raw_payload = queue.get_nowait()
                        except asyncio.QueueEmpty:
                            break
                        try:
                            parsed = json.loads(raw_payload)
                            event_type = parsed.get("type", "message")
                            if event_type == STREAM_REVALIDATE:
                                # Internal control signal for resource streams,
                                # not a public live-events notification.
                                continue
                            yield f"event: {event_type}\ndata: {raw_payload}\n\n"
                        except (json.JSONDecodeError, TypeError) as exc:
                            _log.warning("Malformed event payload dropped: %s", exc)

                    # Wait 1 second before checking again
                    await asyncio.sleep(1.0)
                    elapsed += 1.0

                    # Send ping keepalive
                    if elapsed >= next_ping:
                        yield ": ping\n\n"
                        next_ping += PING_INTERVAL_S

            except asyncio.CancelledError:
                # Client disconnected mid-stream -- clean exit
                pass
            finally:
                await unsubscribe_user(stream_user_id, queue)
                _log.debug("SSE stream closed for user %s (elapsed=%.0fs)", stream_user_id, elapsed)
        finally:
            ACTIVE_SSE.dec()

    return StreamingResponse(
        _generator(),
        media_type=MEDIA_TYPE_SSE,
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
