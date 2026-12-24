"""Redis-backed Idempotency-Key middleware (Stripe pattern).

POST requests bearing an ``Idempotency-Key`` header are cached in Redis so that
duplicate submissions return the original response without re-executing the
handler.  Graceful degradation: if Redis is unavailable or the header is absent,
the request is processed normally.

Cache key format: ``IDEM:{authenticated_identity_digest}:{idempotency_key}``
Each value also binds the method, normalized route, and canonical body digest.
TTL: 24 hours (86 400 seconds). No-store and token-bearing responses are never stored.

Connection management: Uses the shared async Redis pool from
``aila.platform.services.redis_pool`` (OPS-01).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import uuid
from collections.abc import Mapping
from functools import lru_cache

from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from starlette.middleware.base import _StreamingResponse
from starlette.requests import Request
from starlette.responses import JSONResponse, Response, StreamingResponse
from starlette.types import Message, Receive, Scope, Send

from aila.api.auth import require_user_or_api_key
from aila.api.metrics import SILENT_FAILURE_TOTAL
from aila.platform.modules.builtin import declared_idempotency_exempt_post_paths
from aila.platform.services.redis_pool import get_redis, pool_available

__all__ = ["IdempotencyMiddleware"]

_log = logging.getLogger(__name__)
_IDEMPOTENCY_TTL = 86_400  # 24 hours
_IDEMPOTENCY_PREFIX = "IDEM:"
_IDEMPOTENCY_RECORD_VERSION = 2
_IN_FLIGHT_SUFFIX = ":inflight"
_RELEASE_CLAIM_SCRIPT = (
    "if redis.call('get', KEYS[1]) == ARGV[1] then "
    "return redis.call('del', KEYS[1]) else return 0 end"
)
_BROWSER_TOKEN_PATH = "/me/integrations/icuhub/browser-token"
_TOKEN_FIELDS = frozenset({"access_token", "refresh_token", "id_token"})


def _derive_cache_key(idem_key: str, identity: str) -> str:
    """Bind a caller-supplied key to a stable user or API-key identity.

    The identity is derived by authenticating the request, never from a raw
    credential or an unverified token claim, so access-token refresh does not
    change the partition and one principal cannot replay another's response.
    """

    principal = hashlib.sha256(identity.encode("utf-8")).hexdigest()[:32]
    return f"{_IDEMPOTENCY_PREFIX}{principal}:{idem_key}"


def _legacy_cache_key(idem_key: str, cred: str | None) -> str:
    """Locate pre-binding entries so token issuance can remove them."""

    principal = hashlib.sha256((cred or "anon").encode("utf-8")).hexdigest()[:16]
    return f"{_IDEMPOTENCY_PREFIX}{principal}:{idem_key}"


def _normalized_route(request: Request) -> str:
    """Return a dot-segment-free path without depending on route-local IDs."""

    path = request.scope.get("path") or request.url.path
    segments: list[str] = []
    for segment in path.split("/"):
        if not segment or segment == ".":
            continue
        if segment == "..":
            if segments:
                segments.pop()
            continue
        segments.append(segment)
    return "/" + "/".join(segments)


async def _authenticated_identity(request: Request) -> str | None:
    """Authenticate bearer callers before any cached response can be replayed."""

    authorization = request.headers.get("Authorization", "")
    scheme, separator, token = authorization.partition(" ")
    if not separator or scheme.lower() != "bearer" or not token.strip():
        return None
    try:
        auth = await require_user_or_api_key(
            request,
            HTTPAuthorizationCredentials(scheme="Bearer", credentials=token.strip()),
        )
    except HTTPException:
        # The endpoint remains the authority for the authentication error shape.
        return None
    return (
        f"{auth.auth_type}:{auth.user_id}:role:{auth.role}"
        f":home:{auth.home_team_id or ''}:team:{auth.team_id or ''}"
        f":platform:{int(auth.is_platform_admin)}"
    )


async def _request_fingerprint(request: Request) -> dict[str, str]:
    body = await request.body()
    try:
        value = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        canonical = body
    else:
        canonical = json.dumps(
            value, sort_keys=True, separators=(",", ":"), ensure_ascii=False
        ).encode("utf-8")
    return {
        "method": request.method.upper(),
        "route": _normalized_route(request),
        "body_sha256": hashlib.sha256(canonical).hexdigest(),
    }


def _has_no_store(headers: Mapping[str, str]) -> bool:
    value = headers.get("Cache-Control", "")
    return any(part.strip().lower() == "no-store" for part in value.split(","))


def _is_token_response(body: bytes | str) -> bool:
    """Recognize direct and DataEnvelope token payloads before persistence."""

    try:
        payload = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        return False
    if not isinstance(payload, dict):
        return False
    candidates = (payload, payload.get("data"))
    return any(
        isinstance(candidate, dict) and not _TOKEN_FIELDS.isdisjoint(candidate)
        for candidate in candidates
    )


def _is_cached_token_response(record: str | bytes) -> bool:
    try:
        cached = json.loads(record)
    except (ValueError, UnicodeDecodeError):
        return False
    if not isinstance(cached, dict) or not isinstance(cached.get("body"), str):
        return False
    return _is_token_response(cached["body"])


def _cached_response(record: str | bytes | None, fingerprint: dict[str, str]) -> Response | None:
    """Build an exact replay only from a complete, safe, matching record."""
    if record is None:
        return None
    try:
        data = json.loads(record)
    except (TypeError, ValueError):
        return None
    if not isinstance(data, dict) or data.get("version") != _IDEMPOTENCY_RECORD_VERSION:
        return None
    if data.get("fingerprint") != fingerprint:
        return JSONResponse(
            status_code=409,
            content={
                "detail": "Idempotency-Key was reused with a different request",
                "code": "idempotency_conflict",
            },
        )
    body = data.get("body")
    cache_control = data.get("cache_control")
    if not (
        isinstance(body, str)
        and isinstance(data.get("status_code"), int)
        and isinstance(data.get("content_type", "application/json"), str)
        and not _is_failure_response(
            data["status_code"],
            data.get("content_type", "application/json"),
            body.encode("utf-8"),
        )
        and (cache_control is None or isinstance(cache_control, str))
        and not _is_token_response(body)
        and not _has_no_store({"Cache-Control": cache_control or ""})
    ):
        return None
    headers = {"X-Idempotency-Replayed": "true"}
    if isinstance(cache_control, str) and cache_control:
        headers["Cache-Control"] = cache_control
    return Response(
        content=body,
        status_code=data["status_code"],
        media_type=data.get("content_type", "application/json"),
        headers=headers,
    )


def _claim_conflict(record: str | bytes | None, fingerprint: dict[str, str]) -> JSONResponse:
    """Return deterministic duplicate semantics without executing the route."""
    try:
        claim = json.loads(record) if record is not None else None
    except (TypeError, ValueError):
        claim = None
    same_request = isinstance(claim, dict) and claim.get("fingerprint") == fingerprint
    return JSONResponse(
        status_code=409,
        content={
            "detail": (
                "A request with this Idempotency-Key is still in progress; retry after it completes"
                if same_request
                else "Idempotency-Key was reused with a different request"
            ),
            "code": "idempotency_in_progress" if same_request else "idempotency_conflict",
        },
    )


async def _release_claim(claim_key: str, claim_record: str) -> None:
    """Release only this owner's claim; never delete a successor's ownership."""
    try:
        async with get_redis() as client:
            await client.eval(_RELEASE_CLAIM_SCRIPT, 1, claim_key, claim_record)
    except Exception:
        _log.debug("Idempotency middleware: in-flight claim release failed")
        SILENT_FAILURE_TOTAL.labels(component="redis_idempotency").inc()


def _sse_contains_error(body: bytes) -> bool:
    """Recognize terminal SSE failures even when several events share a chunk."""
    text = body.decode("utf-8", errors="replace")
    for frame in re.split(r"\r?\n\r?\n", text):
        event_name: str | None = None
        data_lines: list[str] = []
        for line in frame.splitlines():
            if line.startswith("event:"):
                event_name = line.removeprefix("event:").strip()
            elif line.startswith("data:"):
                data_lines.append(line.removeprefix("data:").lstrip())
        if event_name == "error":
            return True
        if not data_lines:
            continue
        try:
            payload = json.loads("\n".join(data_lines))
        except (TypeError, ValueError):
            continue
        if isinstance(payload, dict) and payload.get("type") == "error":
            return True
    return False


def _is_failure_response(status_code: int, content_type: str, body: bytes) -> bool:
    if status_code >= 400:
        return True
    return (
        content_type.split(";", 1)[0].strip().lower() == "text/event-stream"
        and _sse_contains_error(body)
    )


def _redis_glob_literal(value: str) -> str:
    return re.sub(r"([\\*?\[\]])", r"\\\1", value)


_PARAM_TOKEN = re.compile(r"(\{[^/{}]+\})")


def _compile_exempt_template(template: str) -> re.Pattern[str]:
    """Compile a route template where each ``{name}`` matches exactly one path segment."""
    regex = "".join(
        "[^/]+" if _PARAM_TOKEN.fullmatch(token) else re.escape(token)
        for token in _PARAM_TOKEN.split(template)
        if token
    )
    return re.compile(regex)


@lru_cache(maxsize=1)
def _idempotency_exempt_patterns() -> tuple[re.Pattern[str], ...]:
    """Patterns for the POST routes that modules declared as idempotency-exempt."""
    return tuple(_compile_exempt_template(path) for path in declared_idempotency_exempt_post_paths())


def _is_idempotency_exempt(path: str) -> bool:
    return any(pattern.fullmatch(path) for pattern in _idempotency_exempt_patterns())


async def _store_response_body(
    *,
    cache_key: str,
    fingerprint: dict[str, str],
    body: bytes,
    status_code: int,
    content_type: str,
    cache_control: str | None,
) -> None:
    """Persist only completed, non-token response bodies for exact replay."""
    if not _is_token_response(body):
        try:
            body_text = body.decode("utf-8")
        except UnicodeDecodeError:
            body_text = None
        if body_text is not None:
            try:
                async with get_redis() as client:
                    await client.setex(
                        cache_key,
                        _IDEMPOTENCY_TTL,
                        json.dumps({
                            "version": _IDEMPOTENCY_RECORD_VERSION,
                            "fingerprint": fingerprint,
                            "status_code": status_code,
                            "body": body_text,
                            "content_type": content_type,
                            "cache_control": cache_control,
                        }),
                    )
            except Exception:
                _log.debug("Idempotency middleware: Redis write failed, response still served")
                SILENT_FAILURE_TOTAL.labels(component="redis_idempotency").inc()
        return

    # Defend other token endpoints even if they forget their no-store policy,
    # and remove any older entry for this bound request.
    try:
        async with get_redis() as client:
            await client.delete(cache_key)
    except Exception:
        _log.debug("Idempotency middleware: token cache removal failed")
        SILENT_FAILURE_TOTAL.labels(component="redis_idempotency").inc()


class IdempotencyMiddleware:
    """Replay cached responses for duplicate POST requests bearing an Idempotency-Key header."""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request = Request(scope, receive)
        app_tasks: list[asyncio.Task[None]] = []

        async def call_next(request: Request) -> Response:
            messages: asyncio.Queue[Message | BaseException | None] = asyncio.Queue()

            if getattr(request, "_body", None) is None:
                app_receive = receive
            else:
                body = await request.body()
                body_sent = False

                async def app_receive() -> Message:
                    nonlocal body_sent
                    if not body_sent:
                        body_sent = True
                        return {"type": "http.request", "body": body, "more_body": False}
                    # The outer response owns disconnect notification. Keeping
                    # it away from the route lets an idempotent producer finish
                    # its durable work after the downstream connection closes.
                    return await asyncio.Future()

            async def run_app() -> None:
                try:
                    await self.app(scope, app_receive, messages.put)
                except BaseException as exc:
                    messages.put_nowait(exc)
                    raise
                finally:
                    messages.put_nowait(None)

            app_tasks.append(asyncio.create_task(run_app()))

            async def next_message() -> Message:
                item = await messages.get()
                if item is None:
                    raise RuntimeError("No response returned.")
                if isinstance(item, BaseException):
                    raise item
                return item

            message = await next_message()
            info = None
            if message["type"] == "http.response.debug" and message.get("info") is not None:
                info = message["info"]
                message = await next_message()
            if message["type"] != "http.response.start":
                raise RuntimeError(f"Expected http.response.start, got {message['type']}")

            async def body_stream():
                while True:
                    item = await messages.get()
                    if item is None:
                        raise RuntimeError("ASGI app ended before completing its response")
                    if isinstance(item, BaseException):
                        raise item
                    if item["type"] == "http.response.pathsend":
                        yield item
                        return
                    if item["type"] != "http.response.body":
                        raise RuntimeError(f"Unexpected ASGI message: {item['type']}")
                    body = item.get("body", b"")
                    if body:
                        yield body
                    if not item.get("more_body", False):
                        return

            response = _StreamingResponse(
                status_code=message["status"],
                content=body_stream(),
                info=info,
            )
            response.raw_headers = message["headers"]
            return response

        try:
            response = await self.dispatch(request, call_next)
            await response(scope, receive, send)
        except asyncio.CancelledError:
            for task in app_tasks:
                task.cancel()
            await asyncio.gather(*app_tasks, return_exceptions=True)
            raise
        except BaseException:
            await asyncio.gather(*app_tasks, return_exceptions=True)
            raise
        else:
            await asyncio.gather(*app_tasks)

    async def dispatch(self, request: Request, call_next) -> Response:
        if request.method != "POST":
            return await call_next(request)

        # Routes declaring idempotency_exempt_post_paths own their duplicate handling.
        if _is_idempotency_exempt(request.url.path):
            return await call_next(request)

        idem_key = request.headers.get("Idempotency-Key")
        if not idem_key:
            return await call_next(request)

        # Browser bearer material must be issued afresh on every call. Remove
        # the pre-hardening credential-scoped entry for this exact request;
        # legacy records are also never replayed by the version check below.
        if _normalized_route(request) == _BROWSER_TOKEN_PATH:
            if pool_available():
                try:
                    cred = request.headers.get("Authorization") or request.headers.get("Cookie")
                    async with get_redis() as client:
                        removals = {_legacy_cache_key(idem_key, cred)}
                        # A refreshed credential cannot locate its old cache key
                        # directly. Scan only this caller-supplied key suffix and
                        # delete records whose payload is actually bearer material.
                        match = f"{_IDEMPOTENCY_PREFIX}*:{_redis_glob_literal(idem_key)}"
                        async for key in client.scan_iter(match=match, count=100):
                            cached = await client.get(key)
                            if cached is not None and _is_cached_token_response(cached):
                                removals.add(key)
                        for key in removals:
                            await client.delete(key)
                except Exception:
                    _log.debug("Idempotency middleware: legacy token purge failed", exc_info=True)
                    SILENT_FAILURE_TOTAL.labels(component="redis_idempotency").inc()
            return await call_next(request)

        if not pool_available():
            return await call_next(request)

        identity = await _authenticated_identity(request)
        if identity is None:
            # Anonymous/cookie requests have no stable authenticated identity for
            # this middleware. They still execute normally, but are not replayed.
            return await call_next(request)

        cache_key = _derive_cache_key(idem_key, identity)
        fingerprint = await _request_fingerprint(request)

        try:
            async with get_redis() as client:
                cached = await client.get(cache_key)
        except Exception:
            _log.debug("Idempotency middleware: Redis read failed, passing through")
            SILENT_FAILURE_TOTAL.labels(component="redis_idempotency").inc()
            return await call_next(request)

        if cached is not None:
            replay = _cached_response(cached, fingerprint)
            if replay is not None:
                return replay
            # Invalid, legacy, and token-bearing records are removed rather than
            # replayed. The request then establishes a safe bound record.
            try:
                async with get_redis() as client:
                    await client.delete(cache_key)
            except Exception:
                _log.debug("Idempotency middleware: unsafe cache entry removal failed")
                SILENT_FAILURE_TOTAL.labels(component="redis_idempotency").inc()

        claim_key = cache_key + _IN_FLIGHT_SUFFIX
        claim_record = json.dumps({
            "owner": uuid.uuid4().hex,
            "fingerprint": fingerprint,
        }, separators=(",", ":"))
        try:
            async with get_redis() as client:
                while True:
                    claimed = await client.set(
                        claim_key,
                        claim_record,
                        ex=_IDEMPOTENCY_TTL,
                        nx=True,
                    )
                    if claimed:
                        break
                    # The owner may have completed between our first read and
                    # SET NX. Prefer its durable response over an in-flight 409.
                    cached = await client.get(cache_key)
                    replay = _cached_response(cached, fingerprint)
                    if replay is not None:
                        return replay
                    current_claim = await client.get(claim_key)
                    if current_claim is not None:
                        return _claim_conflict(current_claim, fingerprint)
                    # The prior attempt failed and released its claim between
                    # the two reads. Retry ownership instead of inventing work.
        except Exception:
            _log.debug("Idempotency middleware: Redis claim failed, passing through")
            SILENT_FAILURE_TOTAL.labels(component="redis_idempotency").inc()
            return await call_next(request)

        try:
            response = await call_next(request)
        except BaseException:
            await asyncio.shield(_release_claim(claim_key, claim_record))
            raise
        if _has_no_store(response.headers):
            await _release_claim(claim_key, claim_record)
            return response

        content_type = (
            response.media_type
            or response.headers.get("Content-Type")
            or "application/json"
        )
        cache_control = response.headers.get("Cache-Control")
        if content_type.split(";", 1)[0].strip().lower() == "text/event-stream":
            events: asyncio.Queue[tuple[str, bytes | BaseException | None]] = asyncio.Queue()

            async def consume_and_cache() -> None:
                """Own upstream work independently of the downstream connection."""
                body_chunks: list[bytes] = []
                try:
                    async for chunk in response.body_iterator:
                        encoded = chunk.encode("utf-8") if isinstance(chunk, str) else chunk
                        body_chunks.append(encoded)
                        events.put_nowait(("chunk", encoded))
                    body = b"".join(body_chunks)
                    if not _is_failure_response(response.status_code, content_type, body):
                        await _store_response_body(
                            cache_key=cache_key,
                            fingerprint=fingerprint,
                            body=body,
                            status_code=response.status_code,
                            content_type=content_type,
                            cache_control=cache_control,
                        )
                    await _release_claim(claim_key, claim_record)
                except asyncio.CancelledError:
                    await asyncio.shield(_release_claim(claim_key, claim_record))
                    raise
                except Exception as exc:
                    await _release_claim(claim_key, claim_record)
                    events.put_nowait(("error", exc))
                    return
                events.put_nowait(("done", None))

            producer = asyncio.create_task(consume_and_cache())

            async def relay():
                try:
                    while True:
                        kind, payload = await events.get()
                        if kind == "chunk":
                            # Yield before the producer finishes: idempotency
                            # must not turn live SSE into a buffered reply.
                            yield payload
                        elif kind == "error":
                            raise payload  # type: ignore[misc]
                        else:
                            break
                finally:
                    # A disconnect closes only this relay. The independent
                    # producer keeps draining, persists the route's final row,
                    # and publishes one exact replay for the stable key.
                    if producer.done():
                        await producer

            return StreamingResponse(
                relay(),
                status_code=response.status_code,
                headers=dict(response.headers),
                background=response.background,
            )

        body_chunks: list[bytes] = []
        try:
            body_iterator = getattr(response, "body_iterator", None)
            if body_iterator is None:
                body_bytes = response.body
            else:
                async for chunk in body_iterator:
                    body_chunks.append(chunk.encode("utf-8") if isinstance(chunk, str) else chunk)
                body_bytes = b"".join(body_chunks)
            if not _is_failure_response(response.status_code, content_type, body_bytes):
                await _store_response_body(
                    cache_key=cache_key,
                    fingerprint=fingerprint,
                    body=body_bytes,
                    status_code=response.status_code,
                    content_type=content_type,
                    cache_control=cache_control,
                )
        finally:
            await asyncio.shield(_release_claim(claim_key, claim_record))

        return Response(
            content=body_bytes,
            status_code=response.status_code,
            headers=dict(response.headers),
            media_type=response.media_type,
            background=response.background,
        )
