"""Bounded, reauthorized delivery for resource-scoped Server-Sent Events."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import TYPE_CHECKING

from fastapi import HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy.exc import SQLAlchemyError

from aila.api.auth import ROLE_LEVELS, AuthContext, require_user_or_api_key
from aila.api.constants import ROLE_READER
from aila.api.events import STREAM_REVALIDATE, subscribe_user, unsubscribe_user

if TYPE_CHECKING:
    from starlette.types import Scope

__all__ = ["MAX_RESOURCE_STREAM_LIFETIME_S", "RESOURCE_REVALIDATE_INTERVAL_S", "authorized_sse_frames"]

_log = logging.getLogger(__name__)

# Resource streams reconnect through the normal EventSource path. Reauthentication
# is independent of Redis/database heartbeats so a quiet stream is still bounded.
MAX_RESOURCE_STREAM_LIFETIME_S = 300.0
RESOURCE_REVALIDATE_INTERVAL_S = 15.0


def _fresh_request(request: Request) -> Request:
    """Build an authentication-only request without the cached AuthContext."""
    scope: Scope = dict(request.scope)  # type: ignore[assignment]
    scope["state"] = {}
    return Request(scope, receive=request.receive)


async def revalidate_request_auth(request: Request, original: AuthContext) -> AuthContext:
    """Resolve the original credential again from current Redis/database state."""
    authorization = request.headers.get("authorization")
    if authorization is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing bearer credential")
    scheme, separator, token = authorization.partition(" ")
    if not separator or scheme.lower() != "bearer" or not token.strip():
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid bearer credential")
    fresh = await require_user_or_api_key(
        _fresh_request(request),
        HTTPAuthorizationCredentials(scheme="Bearer", credentials=token.strip()),
    )
    if (
        fresh.user_id != original.user_id
        or fresh.auth_type != original.auth_type
        or fresh.team_id != original.team_id
    ):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Stream authorization scope changed")
    return fresh


def _is_revalidation_signal(raw_payload: str) -> bool:
    try:
        payload = json.loads(raw_payload)
    except (json.JSONDecodeError, TypeError):
        return False
    return isinstance(payload, dict) and payload.get("type") == STREAM_REVALIDATE


async def _still_authorized(
    request: Request,
    original: AuthContext,
    resource_check: Callable[[AuthContext], Awaitable[bool]],
    required_role: str,
) -> tuple[bool, float]:
    """Reauthenticate and check current role and exact resource visibility."""
    try:
        fresh = await revalidate_request_auth(request, original)
        if ROLE_LEVELS.get(fresh.role, -1) < ROLE_LEVELS[required_role]:
            return False, time.monotonic()
        return await resource_check(fresh), time.monotonic()
    except HTTPException as exc:
        # Once headers have been sent there is no truthful HTTP error status to
        # change. Closing makes EventSource reconnect through normal auth gates.
        _log.info("Closing SSE stream after authorization rejection (%s)", exc.status_code)
    except (SQLAlchemyError, OSError, RuntimeError, TimeoutError, ValueError) as exc:
        # Authorization fails closed on infrastructure errors; never trade
        # continued confidential delivery for availability.
        _log.warning("Closing SSE stream after revalidation failure: %s", type(exc).__name__)
    return False, time.monotonic()


async def _cancel(task: asyncio.Task[object] | None) -> None:
    if task is None:
        return
    task.cancel()
    with contextlib.suppress(asyncio.CancelledError, StopAsyncIteration):
        await task


async def _next_frame(iterator: AsyncIterator[str]) -> str:
    return await anext(iterator)


async def authorized_sse_frames(
    frames: AsyncIterator[str],
    *,
    request: Request,
    auth: AuthContext,
    resource_check: Callable[[AuthContext], Awaitable[bool]],
    required_role: str = ROLE_READER,
    revalidate_interval_s: float | None = None,
    max_lifetime_s: float | None = None,
) -> AsyncIterator[str]:
    """Yield frames only while the live principal and resource remain authorized.

    A single timer bounds both revalidation and total connection lifetime. Auth
    change events force an immediate check; ordinary user events are ignored.
    The upstream iterator is closed on revocation, timeout, disconnect, and task
    cancellation so replay producers and Redis readers cannot leak.
    """
    interval = RESOURCE_REVALIDATE_INTERVAL_S if revalidate_interval_s is None else revalidate_interval_s
    lifetime = MAX_RESOURCE_STREAM_LIFETIME_S if max_lifetime_s is None else max_lifetime_s
    if interval <= 0 or lifetime <= 0:
        raise ValueError("SSE revalidation interval and lifetime must be positive")

    queue = await subscribe_user(
        auth.user_id,
        team_id=auth.team_id,
        is_platform_admin=auth.is_platform_admin,
    )
    iterator = frames.__aiter__()
    started = time.monotonic()
    deadline = started + lifetime
    next_check = started + interval
    frame_task: asyncio.Task[str] | None = None
    signal_task: asyncio.Task[str] | None = None
    try:
        frame_task = asyncio.create_task(_next_frame(iterator))
        signal_task = asyncio.create_task(queue.get())
        while True:
            if await request.is_disconnected():
                return
            now = time.monotonic()
            if now >= deadline:
                return
            if now >= next_check:
                allowed, checked_at = await _still_authorized(request, auth, resource_check, required_role)
                if not allowed:
                    return
                next_check = checked_at + interval

            timeout = max(0.0, min(next_check, deadline) - time.monotonic())
            done, _ = await asyncio.wait(
                {frame_task, signal_task},
                timeout=timeout,
                return_when=asyncio.FIRST_COMPLETED,
            )

            # Signals win over a simultaneously ready frame. Drain queued
            # signals as well so a just-committed revocation is checked before
            # releasing any frame from the same event-loop turn.
            revalidate = False
            if signal_task in done:
                revalidate = _is_revalidation_signal(signal_task.result())
                signal_task = asyncio.create_task(queue.get())
            while True:
                try:
                    raw_payload = queue.get_nowait()
                except asyncio.QueueEmpty:
                    break
                revalidate = _is_revalidation_signal(raw_payload) or revalidate
            if revalidate:
                allowed, checked_at = await _still_authorized(request, auth, resource_check, required_role)
                if not allowed:
                    return
                next_check = checked_at + interval

            now = time.monotonic()
            if now >= deadline:
                return
            if frame_task not in done:
                continue
            if now >= next_check and not revalidate:
                allowed, checked_at = await _still_authorized(request, auth, resource_check, required_role)
                if not allowed:
                    return
                next_check = checked_at + interval
            if await request.is_disconnected():
                return
            try:
                frame = frame_task.result()
            except StopAsyncIteration:
                break
            yield frame
            frame_task = asyncio.create_task(_next_frame(iterator))
    finally:
        await _cancel(signal_task)
        await _cancel(frame_task)
        close = getattr(iterator, "aclose", None)
        if close is not None:
            await close()
        await unsubscribe_user(auth.user_id, queue)
