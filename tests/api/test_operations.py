"""HTTP contracts for caller-scoped operation discovery."""
from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import Depends, FastAPI, Request
from httpx import ASGITransport, AsyncClient

from aila.api.auth import AuthContext, require_role, require_user_or_api_key
from aila.api.constants import ROLE_ADMIN
from aila.api.routers.operations import router
from aila.platform.operations.errors import OperationSemanticUnavailableError
from aila.platform.operations.models import OperationContext
from aila.platform.operations.service import OperationService
from aila.platform.runtime.tools import ToolRegistry


class _Registry:
    modules: list[Any] = []

    def capability_profiles(self) -> list[Any]:
        return []


class _Platform:
    def __init__(self) -> None:
        self.runtime = SimpleNamespace(
            module_registry=_Registry(), tool_registry=ToolRegistry()
        )


@pytest.mark.asyncio
async def test_catalog_routes_use_the_authenticated_caller_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app = FastAPI()
    app.state.platform = _Platform()
    app.state.role = "reader"

    def principal(request: Request) -> AuthContext:
        return AuthContext(
            user_id="user-1",
            role=request.app.state.role,
            auth_type="user",
            team_id="team-1",
        )

    app.dependency_overrides[require_user_or_api_key] = principal

    @app.get("/hello", dependencies=[Depends(require_user_or_api_key)])
    async def hello() -> dict[str, str]:
        return {"hello": "world"}

    @app.get("/admin/only", dependencies=[Depends(require_role(ROLE_ADMIN))])
    async def admin_only() -> dict[str, bool]:
        return {"admin": True}

    app.include_router(router)
    service = OperationService(app.state.platform, app)
    monkeypatch.setattr(
        "aila.api.routers.operations.build_operation_service",
        lambda platform, current_app: service,
    )

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://testserver"
    ) as client:
        reader_page = await client.get("/operations", params={"limit": 1})
        assert reader_page.status_code == 200
        envelope = reader_page.json()
        assert set(envelope) == {"data", "error", "meta"}
        assert envelope["error"] is None
        assert envelope["meta"] == {}
        payload = envelope["data"]
        assert payload["total"] == 1
        assert len(payload["items"]) == 1
        assert payload["module_counts"] == {"platform": 1}
        assert payload["origin_counts"] == {"http": 1}
        assert payload["search_mode"] == "lexical"
        assert payload["semantic_status"] == "not_requested"
        assert payload["catalog_complete"] is True
        assert payload["catalog_errors"] == []
        assert payload["next_offset"] is None
        operation_id = payload["items"][0]["operation_id"]
        described = await client.get(f"/operations/{operation_id}")
        assert described.status_code == 200
        assert described.json()["data"]["binding"] == {"method": "GET", "path": "/hello"}

        app.state.role = "admin"
        admin_page = await client.get("/operations", params={"limit": 100})
        admin_items = admin_page.json()["data"]["items"]
        offset_page = await client.get(
            "/operations", params={"limit": 1, "offset": 1}
        )
        assert offset_page.status_code == 200
        offset_payload = offset_page.json()["data"]
        assert offset_payload["items"] == admin_items[1:2]
        assert offset_payload["total"] == len(admin_items)
        assert offset_payload["module_counts"] == admin_page.json()["data"]["module_counts"]
        assert offset_payload["origin_counts"] == admin_page.json()["data"]["origin_counts"]
        invalid_offset = await client.get("/operations", params={"offset": -1})
        assert invalid_offset.status_code == 422
        invalid_mode = await client.get("/operations", params={"mode": "fuzzy"})
        assert invalid_mode.status_code == 422
        admin_operation = next(
            item for item in admin_items if item["binding"].get("path") == "/admin/only"
        )
        app.state.role = "reader"
        forbidden = await client.get(f"/operations/{admin_operation['operation_id']}")

        async def semantic_unavailable(*_args, **_kwargs):
            raise OperationSemanticUnavailableError("embedding provider unavailable")

        monkeypatch.setattr(service, "search_page", semantic_unavailable)
        unavailable = await client.get(
            "/operations", params={"query": "incident", "mode": "semantic"}
        )
        assert unavailable.status_code == 503
        assert unavailable.json()["detail"] == "semantic_unavailable"

    assert forbidden.status_code == 403
    assert service.coverage_report.complete
    assert any(
        item.reason == "recursive_operation_catalog"
        for item in service.coverage_report.exclusions
    )


def test_operation_context_credentials_are_not_exposed_in_repr() -> None:
    context = OperationContext(
        user_id="user-1",
        team_id="team-1",
        role="reader",
        auth_type="user",
        auth_headers={"Authorization": "Bearer secret-caller-credential"},
    )

    assert "secret-caller-credential" not in repr(context)
