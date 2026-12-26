"""Fresh-per-request token issuance and dependent-session invalidation hooks."""

from __future__ import annotations

import asyncio
import json
import logging
import threading
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field

from redis.exceptions import RedisError

from aila.platform.services.redis_pool import get_redis, pool_available

from .client import IcuHubClient
from .context import IcuHubExecutionPrincipal
from .errors import IcuHubGrantInactiveError, IcuHubInvalidationError
from .models import IcuHubAudience, IcuHubDeploymentIdentity, IcuHubIssuedToken

__all__ = [
    "ICUHUB_INVALIDATION_CHANNEL",
    "IcuHubInvalidationListener",
    "IcuHubTokenBroker",
    "icuhub_invalidations",
    "register_icuhub_invalidation_listener",
]

_log = logging.getLogger(__name__)
ICUHUB_INVALIDATION_CHANNEL = "aila:icuhub:principal-invalidation:v1"
_MAX_NOTIFICATION_CHARS = 16_384

IcuHubInvalidationListener = Callable[[IcuHubExecutionPrincipal], Awaitable[None]]


@dataclass(frozen=True, slots=True)
class _ListenerRegistration:
    listener: IcuHubInvalidationListener = field(compare=False)
    loop: asyncio.AbstractEventLoop = field(compare=False)
    identity: str = field(default_factory=lambda: uuid.uuid4().hex)


class _InvalidationCoordinator:
    """Fan an exact grant invalidation out to every local loop and process.

    Integrator contract: register the idempotent MCP cleanup listener once per
    event loop, and run one supervised ``icuhub_invalidations.listen()`` task in
    each API/worker process after Redis initialization. ``invalidate`` is called
    only after the database commit. It attempts every local listener before a
    Redis publish, waits for cross-loop cleanup, and raises
    ``IcuHubInvalidationError`` if any local or publish step failed. Remote
    messages contain only the opaque execution principal, never a token.
    """

    def __init__(self) -> None:
        self._listeners: set[_ListenerRegistration] = set()
        self._lock = threading.Lock()
        self._origin = uuid.uuid4().hex

    async def register(self, listener: IcuHubInvalidationListener) -> Callable[[], None]:
        registration = _ListenerRegistration(listener=listener, loop=asyncio.get_running_loop())
        with self._lock:
            self._listeners.add(registration)

        def unregister() -> None:
            with self._lock:
                self._listeners.discard(registration)

        return unregister

    def _registrations(self) -> tuple[_ListenerRegistration, ...]:
        with self._lock:
            registrations = tuple(self._listeners)
            self._listeners = {
                registration for registration in self._listeners
                if not registration.loop.is_closed()
            }
        return registrations

    @staticmethod
    async def _invoke(
        registration: _ListenerRegistration,
        principal: IcuHubExecutionPrincipal,
    ) -> None:
        loop = registration.loop
        if loop is asyncio.get_running_loop():
            await registration.listener(principal)
            return
        if loop.is_closed():
            return
        if not loop.is_running():
            raise RuntimeError("ICUHUB invalidation listener loop is not running")
        # run_coroutine_threadsafe targets the registering loop rather than
        # invoking a coroutine that captures another loop's locks/sessions here.
        future = asyncio.run_coroutine_threadsafe(registration.listener(principal), loop)
        await asyncio.wrap_future(future)

    async def _notify_local(
        self, principal: IcuHubExecutionPrincipal
    ) -> list[Exception]:
        results = await asyncio.gather(
            *(
                self._invoke(registration, principal)
                for registration in self._registrations()
            ),
            return_exceptions=True,
        )
        failures: list[Exception] = []
        for result in results:
            if isinstance(result, asyncio.CancelledError):
                raise result
            if isinstance(result, Exception):
                failures.append(result)
        return failures

    @staticmethod
    def _payload(origin: str, principal: IcuHubExecutionPrincipal) -> str:
        return json.dumps({
            "version": 1,
            "origin": origin,
            "principal": {
                "user_id": principal.user_id,
                "team_id": principal.team_id,
                "grant_id": principal.grant_id,
                "icuhub_subject": principal.icuhub_subject,
            },
        }, separators=(",", ":"))

    @staticmethod
    def _decode_payload(data: str | bytes) -> tuple[str, IcuHubExecutionPrincipal] | None:
        if len(data) > _MAX_NOTIFICATION_CHARS:
            return None
        try:
            message = json.loads(data)
            if (
                not isinstance(message, dict)
                or message.get("version") != 1
                or not isinstance(message.get("origin"), str)
            ):
                return None
            raw = message["principal"]
            if not isinstance(raw, dict):
                return None
            values = {
                key: raw.get(key)
                for key in ("user_id", "team_id", "grant_id", "icuhub_subject")
            }
            if any(
                not isinstance(values[key], str) or not values[key]
                for key in ("user_id", "grant_id", "icuhub_subject")
            ):
                return None
            if values["team_id"] is not None and not isinstance(values["team_id"], str):
                return None
            return message["origin"], IcuHubExecutionPrincipal(**values)
        except (KeyError, TypeError, ValueError, UnicodeDecodeError):
            return None

    async def invalidate(self, principal: IcuHubExecutionPrincipal) -> None:
        failures = await self._notify_local(principal)
        if pool_available():
            try:
                async with get_redis() as client:
                    await client.publish(
                        ICUHUB_INVALIDATION_CHANNEL,
                        self._payload(self._origin, principal),
                    )
            except (RedisError, OSError, RuntimeError) as exc:
                failures.append(exc)
        if failures:
            raise IcuHubInvalidationError(
                "ICUHUB dependent sessions could not be completely invalidated"
            ) from failures[0]

    async def listen(self) -> None:
        """Deliver peer-process invalidations until the supervised task is cancelled."""

        async with get_redis() as client:
            pubsub = client.pubsub(ignore_subscribe_messages=True)
            try:
                await pubsub.subscribe(ICUHUB_INVALIDATION_CHANNEL)
                async for message in pubsub.listen():
                    if message.get("type") != "message":
                        continue
                    decoded = self._decode_payload(message.get("data", ""))
                    if decoded is None:
                        _log.warning("Ignoring malformed ICUHUB invalidation notification")
                        continue
                    origin, principal = decoded
                    if origin == self._origin:
                        continue
                    failures = await self._notify_local(principal)
                    if failures:
                        raise IcuHubInvalidationError(
                            "ICUHUB dependent sessions could not be completely invalidated"
                        ) from failures[0]
            finally:
                await pubsub.aclose()


icuhub_invalidations = _InvalidationCoordinator()


async def register_icuhub_invalidation_listener(
    listener: IcuHubInvalidationListener,
) -> Callable[[], None]:
    """Register catalog/session cleanup; returns an idempotent unregister function."""

    return await icuhub_invalidations.register(listener)


class IcuHubTokenBroker:
    """Issue a new single-use token for every request; no token cache exists."""

    def __init__(self, client: IcuHubClient | None = None) -> None:
        self.client = client or IcuHubClient()

    async def issue(
        self,
        principal: IcuHubExecutionPrincipal,
        audience: IcuHubAudience,
        scope: str,
        *,
        expected_identity: IcuHubDeploymentIdentity | None = None,
    ) -> IcuHubIssuedToken:
        try:
            if expected_identity is None:
                return await self.client.issue_token(principal, audience, scope)
            return await self.client.issue_token(
                principal,
                audience,
                scope,
                expected_identity=expected_identity,
            )
        except IcuHubGrantInactiveError as exc:
            # Local import avoids a module cycle: links owns account transitions,
            # while every API/MCP broker call shares this exact-grant update.
            from .links import mark_exact_grant_inactive  # noqa: PLC0415 -- breaks the links/broker cycle

            try:
                await mark_exact_grant_inactive(principal, reason=str(exc))
            except IcuHubInvalidationError as cleanup_error:
                # The committed inactive state remains authoritative; a later
                # call retries cleanup without disguising the upstream outcome.
                raise exc from cleanup_error
            raise

    async def deployment_identity(self) -> IcuHubDeploymentIdentity:
        return await self.client.deployment_identity()
