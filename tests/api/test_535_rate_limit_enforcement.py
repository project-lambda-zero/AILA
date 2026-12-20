"""Regression tests for active per-route SlowAPI limits (issue #535)."""
from __future__ import annotations

import ast
from collections.abc import AsyncGenerator, Generator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path

import jwt
import pytest
from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.routing import APIRoute
from httpx import ASGITransport, AsyncClient, Response
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

from aila.api.auth import AuthContext
from aila.api.constants import JWT_ALGORITHM, ROLE_ADMIN
from aila.api.limiter import limiter
from aila.api.routers import auth as auth_router
from aila.api.routers import tools as tools_router
from aila.api.routers import users as users_router
from aila.config import get_settings
from aila.platform.runtime.tools import ToolRegistry

_ROUTE_METHODS = frozenset({"get", "post", "put", "patch", "delete", "options", "head", "trace", "websocket"})


def _decorator_name(decorator: ast.expr) -> str:
    target = decorator.func if isinstance(decorator, ast.Call) else decorator
    return ast.unparse(target)


def _is_route_decorator(decorator: ast.expr) -> bool:
    target = decorator.func if isinstance(decorator, ast.Call) else decorator
    return (
        isinstance(target, ast.Attribute)
        and target.attr in _ROUTE_METHODS
        and isinstance(target.value, ast.Name)
        and target.value.id.endswith("router")
    )


def test_route_decorator_is_always_outermost() -> None:
    """Reject limiter-above-route ordering anywhere under src/aila."""
    source_root = Path(__file__).resolve().parents[2] / "src" / "aila"
    violations: list[str] = []

    for path in sorted(source_root.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8-sig"), filename=str(path))
        for node in ast.walk(tree):
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            route_indexes = [
                index for index, decorator in enumerate(node.decorator_list) if _is_route_decorator(decorator)
            ]
            for index, decorator in enumerate(node.decorator_list):
                if _decorator_name(decorator) != "limiter.limit":
                    continue
                if any(route_index > index for route_index in route_indexes):
                    relative_path = path.relative_to(source_root.parent.parent)
                    violations.append(f"{relative_path}:{decorator.lineno}: {node.name}")

    assert not violations, "Rate limits must be inside their route decorators:\n" + "\n".join(violations)


@pytest.fixture(autouse=True)
def _enable_isolated_limiter() -> Generator[None, None, None]:
    previous = limiter.enabled
    limiter.enabled = True
    limiter.reset()
    try:
        yield
    finally:
        limiter.reset()
        limiter.enabled = previous


def _app(*routers: APIRouter) -> FastAPI:
    app = FastAPI()
    app.state.limiter = limiter
    app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)
    for router in routers:
        app.include_router(router)
    return app


def _identity_token(identity: str) -> str:
    payload = {
        "user_id": identity,
        "exp": datetime.now(UTC) + timedelta(minutes=5),
    }
    return jwt.encode(payload, get_settings().jwt_secret_key, algorithm=JWT_ALGORITHM)


def _bearer(identity: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {_identity_token(identity)}"}


def _override_auth(app: FastAPI) -> None:
    context = AuthContext(user_id="rate-limit-admin", role=ROLE_ADMIN, auth_type="user")

    async def _context() -> AuthContext:
        return context

    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        dependencies = list(route.dependant.dependencies)
        while dependencies:
            dependency = dependencies.pop()
            if dependency.call is not None and getattr(dependency.call, "__name__", "") in {
                "require_user_or_api_key",
                "check_role",
            }:
                app.dependency_overrides[dependency.call] = _context
            dependencies.extend(dependency.dependencies)


def _assert_standard_rate_limit(response: Response, configured_limit: str) -> None:
    assert response.status_code == 429
    assert response.json() == {"error": f"Rate limit exceeded: {configured_limit}"}


@pytest.mark.asyncio
async def test_public_refresh_limit_uses_remote_fallback_and_verified_identity(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = 0

    async def _reject_refresh(_token: str, _token_type: str) -> None:
        nonlocal calls
        calls += 1
        raise HTTPException(status_code=401, detail="Invalid refresh token")

    monkeypatch.setattr(auth_router, "decode_and_blacklist_check", _reject_refresh)
    app = _app(auth_router.public_router)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://rate-limit-test") as client:
        for _ in range(5):
            response = await client.post("/auth/refresh", json={"refresh_token": "unused"})
            assert response.status_code == 401
        assert calls == 5

        # An unverified token shares the anonymous remote-address bucket.
        forged = await client.post(
            "/auth/refresh",
            json={"refresh_token": "unused"},
            headers={"Authorization": "Bearer forged"},
        )
        _assert_standard_rate_limit(forged, "5 per 1 minute")
        assert calls == 5

        # A signature-verified identity gets its own bucket on the same remote address.
        first_identity = _bearer("rate-limit-user-one")
        for _ in range(5):
            response = await client.post(
                "/auth/refresh", json={"refresh_token": "unused"}, headers=first_identity
            )
            assert response.status_code == 401
        limited = await client.post(
            "/auth/refresh", json={"refresh_token": "unused"}, headers=first_identity
        )
        _assert_standard_rate_limit(limited, "5 per 1 minute")

        second_identity = await client.post(
            "/auth/refresh",
            json={"refresh_token": "unused"},
            headers=_bearer("rate-limit-user-two"),
        )
        assert second_identity.status_code == 401


class _MissingSession:
    async def get(self, _model: object, _record_id: str) -> None:
        return None


@pytest.mark.asyncio
async def test_authenticated_session_revoke_enforces_configured_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    @asynccontextmanager
    async def _missing_session_scope() -> AsyncGenerator[_MissingSession, None]:
        yield _MissingSession()

    monkeypatch.setattr(users_router, "async_session_scope", _missing_session_scope)
    app = _app(users_router.router)
    _override_auth(app)
    headers = _bearer("rate-limit-authenticated-user")

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://rate-limit-test") as client:
        for _ in range(10):
            response = await client.delete("/auth/sessions/missing", headers=headers)
            assert response.status_code == 404
        limited = await client.delete("/auth/sessions/missing", headers=headers)
        _assert_standard_rate_limit(limited, "10 per 1 minute")


@pytest.mark.asyncio
async def test_direct_tool_invocation_enforces_configured_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    registry = ToolRegistry()
    monkeypatch.setattr(tools_router, "get_tool_registry", lambda _request: registry)
    app = _app(tools_router.router)
    _override_auth(app)
    headers = _bearer("rate-limit-tool-user")

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://rate-limit-test") as client:
        for _ in range(60):
            response = await client.post("/tools/missing.tool", json={"kwargs": {}}, headers=headers)
            assert response.status_code == 404
        limited = await client.post("/tools/missing.tool", json={"kwargs": {}}, headers=headers)
        _assert_standard_rate_limit(limited, "60 per 1 minute")
