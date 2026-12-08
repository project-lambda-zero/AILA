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

import hashlib
import json
import logging
import re
from collections.abc import Mapping
from functools import lru_cache

from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

from aila.api.auth import require_user_or_api_key
from aila.api.metrics import SILENT_FAILURE_TOTAL
from aila.platform.modules.builtin import declared_idempotency_exempt_post_paths
from aila.platform.services.redis_pool import get_redis, pool_available

__all__ = ["IdempotencyMiddleware"]

_log = logging.getLogger(__name__)
_IDEMPOTENCY_TTL = 86_400  # 24 hours
_IDEMPOTENCY_PREFIX = "IDEM:"
_IDEMPOTENCY_RECORD_VERSION = 2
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
            HTTPAuthorizationCredentials(scheme="Bearer", credentials=token.strip())
        )
    except HTTPException:
        # The endpoint remains the authority for the authentication error shape.
        return None
    return f"{auth.auth_type}:{auth.user_id}:team:{getattr(auth, 'team_id', None) or ''}"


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


class IdempotencyMiddleware(BaseHTTPMiddleware):
    """Replay cached responses for duplicate POST requests bearing an Idempotency-Key header."""

    def __init__(self, app) -> None:
        super().__init__(app)

    async def dispatch(self, request: Request, call_next) -> Response:  # type: ignore[override]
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
            try:
                data = json.loads(cached)
            except (TypeError, ValueError):
                data = None
            if isinstance(data, dict) and data.get("version") == _IDEMPOTENCY_RECORD_VERSION:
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
                if (
                    isinstance(body, str)
                    and isinstance(data.get("status_code"), int)
                    and isinstance(data.get("content_type", "application/json"), str)
                    and (cache_control is None or isinstance(cache_control, str))
                    and not _is_token_response(body)
                    and not _has_no_store({"Cache-Control": cache_control or ""})
                ):
                    headers = {"X-Idempotency-Replayed": "true"}
                    if isinstance(cache_control, str) and cache_control:
                        headers["Cache-Control"] = cache_control
                    return Response(
                        content=body,
                        status_code=data["status_code"],
                        media_type=data.get("content_type", "application/json"),
                        headers=headers,
                    )
            # Invalid, legacy, and token-bearing records are removed rather than
            # replayed. The request then establishes a safe bound record.
            try:
                async with get_redis() as client:
                    await client.delete(cache_key)
            except Exception:
                _log.debug("Idempotency middleware: unsafe cache entry removal failed")
                SILENT_FAILURE_TOTAL.labels(component="redis_idempotency").inc()

        response = await call_next(request)
        if _has_no_store(response.headers):
            return response

        body_chunks: list[bytes] = []
        async for chunk in response.body_iterator:
            body_chunks.append(chunk.encode("utf-8") if isinstance(chunk, str) else chunk)
        body_bytes = b"".join(body_chunks)

        if not _is_token_response(body_bytes):
            try:
                body_text = body_bytes.decode("utf-8")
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
                                "status_code": response.status_code,
                                "body": body_text,
                                "content_type": response.media_type or "application/json",
                                "cache_control": response.headers.get("Cache-Control"),
                            }),
                        )
                except Exception:
                    _log.debug("Idempotency middleware: Redis write failed, response still served")
                    SILENT_FAILURE_TOTAL.labels(component="redis_idempotency").inc()
        else:
            # Defend other token endpoints even if they forget their no-store
            # policy, and remove any older entry for this bound request.
            try:
                async with get_redis() as client:
                    await client.delete(cache_key)
            except Exception:
                _log.debug("Idempotency middleware: token cache removal failed")
                SILENT_FAILURE_TOTAL.labels(component="redis_idempotency").inc()

        return Response(
            content=body_bytes,
            status_code=response.status_code,
            headers=dict(response.headers),
            media_type=response.media_type,
            background=response.background,
        )
