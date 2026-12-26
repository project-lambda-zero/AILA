"""Server-only ASGI authentication for durable in-process operations."""
from __future__ import annotations

import pytest
from fastapi import Depends, FastAPI
from httpx import ASGITransport, AsyncClient

from aila.api.auth import AuthContext, require_user_or_api_key
from aila.platform.operations.http_invocation import invoke_http_operation
from aila.platform.operations.models import (
    HttpOperationBinding,
    OperationContext,
    OperationDescriptor,
)


def _app() -> FastAPI:
    app = FastAPI()

    @app.get("/private")
    async def private(
        auth: AuthContext = Depends(require_user_or_api_key),
    ) -> dict[str, str | None]:
        return {
            "user_id": auth.user_id,
            "team_id": auth.team_id,
            "auth_type": auth.auth_type,
        }

    return app


def _descriptor() -> OperationDescriptor:
    return OperationDescriptor(
        operation_id="test.private",
        origin="http",
        summary="Private test read",
        risk="read",
        delivery="json",
        approval="never",
        binding=HttpOperationBinding(method="GET", path="/private"),
    )


@pytest.mark.asyncio
async def test_revalidated_context_enters_only_server_built_scope() -> None:
    app = _app()
    result = await invoke_http_operation(
        _descriptor(),
        {},
        OperationContext(
            user_id="user-from-worker",
            team_id="team-from-worker",
            role="operator",
            auth_type="user",
            asgi_app=app,
            auth_headers={},
        ),
    )

    assert result.status == "completed"
    assert result.data == {
        "user_id": "user-from-worker",
        "team_id": "team-from-worker",
        "auth_type": "user",
    }


@pytest.mark.asyncio
async def test_external_headers_cannot_spoof_scope_auth_context() -> None:
    app = _app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        missing = await client.get(
            "/private",
            headers={
                "X-Auth-Context": "admin",
                "X-ASGI-State": "auth_context",
                "X-AILA-Team-ID": "team-from-worker",
            },
        )
        forged = await client.get("/private", headers={"Authorization": "Bearer forged"})

    assert missing.status_code == 401
    assert forged.status_code == 401
