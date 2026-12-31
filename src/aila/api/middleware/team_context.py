"""Bind the canonical authenticated resource scope for each request.

Authentication is resolved once by :func:`require_user_or_api_key` and cached on
the request. The middleware, route dependencies, and idempotency middleware all
reuse that context, so current database role/home-team state and authorized
selection govern both ambient ORM filtering and route authorization.
"""
from __future__ import annotations

from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

from aila.api.auth import TeamContext, require_user_or_api_key
from aila.platform.services.team_scope import team_context_scope

__all__ = ["TeamContextMiddleware"]


def _extract_bearer_token(request: Request) -> str | None:
    """Return the bearer token when present, else ``None``."""
    header = request.headers.get("Authorization")
    if not header:
        return None
    parts = header.split(" ", 1)
    if len(parts) != 2:
        return None
    scheme, token = parts[0].strip().lower(), parts[1].strip()
    if scheme != "bearer" or not token:
        return None
    return token


class TeamContextMiddleware(BaseHTTPMiddleware):
    """Authenticate once and bind the effective ORM team isolation context."""

    async def dispatch(self, request: Request, call_next) -> Response:  # type: ignore[override]
        token = _extract_bearer_token(request)
        try:
            auth = (
                await require_user_or_api_key(
                    request,
                    HTTPAuthorizationCredentials(scheme="Bearer", credentials=token),
                )
                if token
                else None
            )
            # TeamContext deliberately keeps its original ORM meaning: only an
            # unselected platform admin receives the unfiltered global view.
            ctx = TeamContext.from_auth(auth) if auth is not None else None
        except HTTPException as exc:
            return JSONResponse(
                status_code=exc.status_code,
                content={"detail": exc.detail, "code": None, "errors": None},
                headers=exc.headers,
            )
        with team_context_scope(ctx):
            return await call_next(request)
