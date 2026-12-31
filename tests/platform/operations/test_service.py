"""Contract tests for universal operation discovery and execution."""
from __future__ import annotations

import asyncio
import hashlib
import json
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import Depends, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from httpx import ASGITransport, AsyncClient
from pydantic import BaseModel, ConfigDict, SecretStr

import aila.api.routers.sessions as session_router
import aila.platform.operations.runtime as runtime_adapter
import aila.platform.operations.semantic as semantic_module
from aila.api.auth import AuthContext, require_user_or_api_key
from aila.modules.forensics.contracts.investigation import ForensicsPayload
from aila.platform.contracts._common import utc_now
from aila.platform.modules.protocol import ModuleRouteSpec
from aila.platform.operations.catalog import OperationCatalog
from aila.platform.operations.errors import (
    ModuleActionExecutionError,
    OperationCatalogDriftError,
    OperationCatalogError,
    OperationCatalogUnavailableError,
    OperationSemanticUnavailableError,
)
from aila.platform.operations.models import (
    HttpOperationBinding,
    McpOperationBinding,
    OperationConnection,
    OperationContext,
    OperationDescriptor,
    OperationResult,
    ToolOperationBinding,
)
from aila.platform.operations.policy import with_fingerprint
from aila.platform.operations.service import OperationService
from aila.platform.runtime.tools import ToolRegistry
from aila.platform.tools import Tool
from aila.storage.database import session_scope
from aila.storage.db_models import SessionMessageRecord, SessionOperationRecord, SessionRecord


class _Body(BaseModel):
    value: str


class _ReadResponse(BaseModel):
    value: str


class _WriteResponse(BaseModel):
    value: str
    idempotency_key: str | None
    correlation_id: str | None


class _LargeResponse(BaseModel):
    value: str


class _QueuedResponse(BaseModel):
    task_id: str
    status: str


class _SecretResponse(BaseModel):
    access_token: str


class _ActionPayload(BaseModel):
    value: str


class _InlinePasswordPayload(BaseModel):
    password: str


class _CredentialImport(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    kind: str
    key: str
    value: SecretStr


class _CredentialHandle(BaseModel):
    handle: str
    kind: str


class _SecureCampaignBody(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    name: str
    credential_imports: list[_CredentialImport]
    credentials: list[_CredentialHandle]


class _SecureOperationResponse(BaseModel):
    accepted: bool
    handle: str
    echo: str


class _UnsafeCredentialValue(BaseModel):
    value: str


class _UnsafeCredentialBody(BaseModel):
    credential: _UnsafeCredentialValue


class _SyntheticModule:
    module_id = "synthetic"

    def route_specs(self) -> list[ModuleRouteSpec]:
        return [
            ModuleRouteSpec(
                prefix="/synthetic",
                router_factory=lambda: None,
            )
        ]


class _ModuleRegistry:
    def __init__(self) -> None:
        self.modules = [_SyntheticModule()]
        self.profile = SimpleNamespace(
            module_id="synthetic",
            action_id="synthetic.run",
            description="Run the synthetic module action.",
            tools=[],
            examples=["run synthetic"],
            payload_model=_ActionPayload,
            options_model=None,
            risk="write",
            delivery="json",
            required_role="operator",
            include_in_chat=True,
            chat_exclusion_reason=None,
        )

    def capability_profiles(self) -> list[Any]:
        return [self.profile]


class _ReadTool(Tool):
    name = "synthetic_read"
    description = "Read a synthetic value."
    inputs = {"value": {"type": "string", "required": True}}
    operator_invocable = True
    read_only = True

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def forward(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        return {"value": kwargs["value"]}


class _WriteTool(Tool):
    name = "synthetic_write"
    description = "Write a synthetic value."
    inputs = {"value": {"type": "string", "required": True}}

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def forward(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        return {"value": kwargs["value"]}


class _OperatorMutationTool(Tool):
    name = "operator_mutation"
    description = "Mutate despite the role-only operator annotation."
    inputs = {"value": {"type": "string", "required": True}}
    operator_invocable = True

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def forward(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        raise ValueError("post-attempt failure")


class _OpaqueIntegrationTool(Tool):
    name = "opaque_integration"
    description = "Exercise an open integration payload without credential fields."
    inputs = {
        "action": {"type": "string", "required": True},
        "integration": {"type": "object", "required": True},
    }

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def forward(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        return {"accepted": True}


class _Platform:
    def __init__(self) -> None:
        self.tools = ToolRegistry()
        self.read_tool = _ReadTool()
        self.write_tool = _WriteTool()
        self.operator_mutation_tool = _OperatorMutationTool()
        self.integration_tool = _OpaqueIntegrationTool()
        self.tools.register("synthetic.read", self.read_tool)
        self.tools.register("synthetic.write", self.write_tool)
        self.tools.register("synthetic.operator_mutation", self.operator_mutation_tool)
        self.tools.register("synthetic.integration", self.integration_tool)
        self.module_registry = _ModuleRegistry()
        self.runtime = SimpleNamespace(
            module_registry=self.module_registry,
            tool_registry=self.tools,
        )
        self.action_calls: list[dict[str, Any]] = []
        self.action_error = False

    async def execute_action(
        self,
        action_id: str,
        payload: dict[str, Any],
        options: dict[str, Any],
        *,
        operation_context: OperationContext,
    ) -> dict[str, Any]:
        self.action_calls.append(
            {
                "action_id": action_id,
                "payload": payload,
                "options": options,
                "operation_context": operation_context,
            }
        )
        if self.action_error:
            raise ModuleActionExecutionError(
                "post-attempt module failure",
                status="unknown",
            )
        return {"run_id": "run-1", "action_id": action_id, "module_payload": payload}


@pytest.fixture(autouse=True)
def _tool_audit_double(monkeypatch: pytest.MonkeyPatch) -> None:
    class _Session:
        async def commit(self) -> None:
            return None

    @asynccontextmanager
    async def scope(*args: Any, **kwargs: Any):
        yield _Session()

    monkeypatch.setattr(runtime_adapter, "async_session_scope", scope)
    monkeypatch.setattr(
        runtime_adapter, "record_audit_event", lambda *args, **kwargs: None
    )


@pytest.fixture
def operation_env() -> tuple[FastAPI, _Platform, dict[str, Any]]:
    app = FastAPI()
    platform = _Platform()
    effects: dict[str, Any] = {
        "writes": [],
        "nested_writes": [],
        "files": [],
        "uploads": [],
        "secure_writes": [],
    }

    def authenticated(request: Request) -> AuthContext:
        if request.headers.get("Authorization") != "Bearer caller-token" and request.headers.get(
            "X-API-Key"
        ) != "caller-api-key":
            raise HTTPException(status_code=401, detail="Missing caller credential")
        return AuthContext(
            user_id="user-1",
            role="operator",
            auth_type="user",
            team_id="team-1",
        )

    app.dependency_overrides[require_user_or_api_key] = authenticated

    @app.get(
        "/synthetic/items/{item_id}",
        response_model=_ReadResponse,
        dependencies=[Depends(require_user_or_api_key)],
    )
    async def read_item(item_id: str, request: Request) -> dict[str, str]:
        suffix = (
            "authorized"
            if request.headers.get("authorization") or request.headers.get("x-api-key")
            else "anonymous"
        )
        return {"value": f"{item_id}:{suffix}"}

    @app.post(
        "/synthetic/items/{item_id}",
        response_model=_WriteResponse,
        dependencies=[Depends(require_user_or_api_key)],
    )
    async def write_item(
        item_id: str, body: _Body, request: Request
    ) -> dict[str, str | None]:
        effects["writes"].append({"item_id": item_id, "body": body.value})
        return {
            "value": body.value,
            "idempotency_key": request.headers.get("Idempotency-Key"),
            "correlation_id": request.headers.get("X-Correlation-ID"),
        }

    @app.post(
        "/synthetic/items/{item_id}/writeups/{writeup_id}",
        response_model=_WriteResponse,
        dependencies=[Depends(require_user_or_api_key)],
    )
    async def write_nested_item(
        item_id: str, writeup_id: str, body: _Body, request: Request
    ) -> dict[str, str | None]:
        effects["nested_writes"].append({
            "item_id": item_id,
            "writeup_id": writeup_id,
            "body": body.value,
        })
        return {
            "value": body.value,
            "idempotency_key": request.headers.get("Idempotency-Key"),
            "correlation_id": request.headers.get("X-Correlation-ID"),
        }

    @app.post("/synthetic/files/{file_path:path}", response_model=_ReadResponse)
    async def write_file_path(file_path: str) -> dict[str, str]:
        effects["files"].append(file_path)
        return {"value": file_path}

    @app.post(
        "/synthetic/tasks",
        response_model=_QueuedResponse,
        openapi_extra={"x-aila-delivery": "task"},
    )
    async def submit_task() -> dict[str, str]:
        return {"task_id": "task-200", "status": "queued"}

    @app.post("/synthetic/tasks/inferred", response_model=_QueuedResponse)
    async def submit_inferred_task() -> dict[str, str]:
        return {"task_id": "task-inferred", "status": "queued"}

    @app.post(
        "/synthetic/tasks/missing-identity",
        response_model=_ReadResponse,
        openapi_extra={"x-aila-delivery": "task"},
    )
    async def submit_task_without_identity() -> dict[str, str]:
        return {"value": "queued"}

    @app.post(
        "/synthetic/mutate-and-raise",
        response_model=_ReadResponse,
        dependencies=[Depends(require_user_or_api_key)],
    )
    async def mutate_and_raise() -> dict[str, str]:
        effects["writes"].append({"item_id": "raised", "body": "attempted"})
        raise RuntimeError("post-dispatch route failure")

    @app.get("/synthetic/read-and-raise", response_model=_ReadResponse)
    async def read_and_raise() -> dict[str, str]:
        raise RuntimeError("read failure")

    @app.get("/synthetic/large", response_model=_LargeResponse)
    async def large_result() -> dict[str, str]:
        return {"value": "x" * (100 * 1024)}

    def record_secure_write(body: _SecureCampaignBody) -> dict[str, Any]:
        imported = [
            item.value.get_secret_value() for item in body.credential_imports
        ]
        effects["secure_writes"].append({
            "name": body.name,
            "imported": imported,
            "handles": [item.handle for item in body.credentials],
        })
        return {
            "accepted": True,
            "handle": body.credentials[0].handle,
            "echo": imported[0],
        }

    @app.post("/synthetic/campaigns", response_model=_SecureOperationResponse)
    async def create_secure_campaign(body: _SecureCampaignBody) -> dict[str, Any]:
        return record_secure_write(body)

    @app.post("/synthetic/credentials", response_model=_SecureOperationResponse)
    async def import_secure_credential(body: _SecureCampaignBody) -> dict[str, Any]:
        return record_secure_write(body)

    @app.post("/synthetic/credentials/error")
    async def reject_secure_credential(body: _SecureCampaignBody) -> dict[str, Any]:
        response = record_secure_write(body)
        raise HTTPException(status_code=422, detail=response["echo"])

    @app.post("/synthetic/unsafe-credential", response_model=_ReadResponse)
    async def unsafe_credential(body: _UnsafeCredentialBody) -> dict[str, str]:
        return {"value": body.credential.value}

    @app.post("/synthetic/upload")
    async def upload(file: UploadFile = File(...)) -> dict[str, str]:
        effects["uploads"].append(file.filename)
        return {"name": file.filename or ""}

    @app.get("/synthetic/stream", response_class=StreamingResponse)
    async def stream() -> StreamingResponse:
        async def chunks():
            yield b"event: test\n\n"

        return StreamingResponse(chunks(), media_type="text/event-stream")

    @app.get("/synthetic/download", response_class=FileResponse)
    async def download() -> FileResponse:
        raise AssertionError("download must remain a browser delivery")

    @app.get("/synthetic/private-response", response_model=_SecretResponse)
    async def secret() -> dict[str, str]:
        return {"access_token": "must-not-enter-catalog"}

    @app.get("/sessions")
    async def recursive_sessions() -> dict[str, bool]:
        return {"recursive": True}

    @app.post("/auth/login")
    async def login() -> dict[str, bool]:
        return {"recursive": True}

    return app, platform, effects


def _context(
    app: FastAPI,
    *,
    role: str = "operator",
    team_id: str | None = "team-1",
    auth_type: str = "user",
    is_platform_admin: bool | None = None,
    credentials: bool = True,
    api_key: bool = False,
    icuhub_grant_id: str | None = None,
    user_id: str = "user-1",
) -> OperationContext:
    if is_platform_admin is None:
        is_platform_admin = role == "admin" and team_id is None
    auth_headers: dict[str, str] = {}
    if credentials:
        auth_headers["Authorization"] = "Bearer caller-token"
    if api_key:
        auth_headers["X-API-Key"] = "caller-api-key"
    return OperationContext(
        user_id=user_id,
        team_id=team_id,
        role=role,
        auth_type=auth_type,
        is_platform_admin=is_platform_admin,
        asgi_app=app,
        auth_headers=auth_headers,
        session_id="session-1",
        message_id="message-1",
        idempotency_key="idem-1",
        icuhub_grant_id=icuhub_grant_id,
    )


def _secure_arguments(secret: str) -> dict[str, Any]:
    return {
        "body": {
            "name": "authorized-campaign",
            "credential_imports": [
                {"kind": "cookie", "key": "session", "value": secret}
            ],
            "credentials": [
                {"handle": "pentest:session-cookie", "kind": "cookie"}
            ],
        }
    }


async def _http_descriptor(
    service: OperationService,
    context: OperationContext,
    method: str,
    path: str,
) -> OperationDescriptor:
    descriptors = await service.search("", context=context, limit=100)
    return next(
        descriptor
        for descriptor in descriptors
        if isinstance(descriptor.binding, HttpOperationBinding)
        and descriptor.binding.method == method
        and descriptor.binding.path == path
    )


@pytest.mark.asyncio
async def test_module_facets_survive_module_filter_in_one_search(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env

    @app.get("/platform-status", response_model=_ReadResponse)
    async def platform_status() -> dict[str, str]:
        return {"value": "ready"}

    service = OperationService(platform, app)
    page = await service.search_page(
        "",
        context=_context(app, role="admin", team_id=None),
        module_id="synthetic",
        limit=100,
    )

    assert page.items
    assert all(item.module_id == "synthetic" for item in page.items)
    assert page.module_counts["synthetic"] == page.total
    assert page.module_counts["platform"] == 1


@pytest.mark.asyncio
async def test_search_page_offsets_sorted_matches_without_changing_total_or_facets(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    context = _context(app, role="admin", team_id=None)

    first_page = await service.search_page("synthetic", context=context, limit=100)
    offset_page = await service.search_page(
        "synthetic", context=context, limit=2, offset=2
    )

    assert offset_page.items == first_page.items[2:4]
    assert offset_page.total == first_page.total
    assert offset_page.module_counts == first_page.module_counts
    assert offset_page.origin_counts == first_page.origin_counts
    assert offset_page.next_offset == (4 if first_page.total > 4 else None)
    with pytest.raises(ValueError, match="offset must be non-negative"):
        await service.search_page("synthetic", context=context, offset=-1)


def _dlp_test_descriptor(
    operation_id: str = "mcp:icuhub:dlp-prod.investigate_incidents",
    *,
    summary: str = "Investigate DLP incidents",
) -> OperationDescriptor:
    return with_fingerprint(OperationDescriptor(
        operation_id=operation_id,
        origin="mcp",
        server_id="icuhub",
        summary=summary,
        description="Collect bounded incident records from the production connection",
        examples=["Investigate blocked high-severity transfers"],
        capability_tags=["dlp", "incident_investigation"],
        connection=OperationConnection(
            kind="forcepoint_dlp",
            slug="dlp-prod",
            display_name="Production DLP",
            manifest_version="0.1.0",
            health_status="healthy",
        ),
        input_schema={
            "type": "object",
            "properties": {
                "incidentTime": {
                    "type": "string",
                    "description": "Blocked sensitive transfers over removable media",
                },
                "severity": {"type": "string", "enum": ["HIGH", "LOW"]},
            },
            "examples": [{"incidentTime": "last_calendar_week", "severity": "HIGH"}],
        },
        risk="read",
        binding=McpOperationBinding(
            server_id="icuhub",
            tool_name=operation_id.rsplit(":", maxsplit=1)[-1],
        ),
        provider_state={"search_keywords": ["data exfiltration"]},
    ))


@pytest.mark.asyncio
async def test_lexical_discovery_indexes_schema_metadata_intent_and_partial_coverage(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    descriptor = _dlp_test_descriptor()
    service._static[descriptor.operation_id] = descriptor
    context = _context(app, role="admin", team_id=None)

    partial = await service.search_page("DLP incidents today", context=context)
    schema = await service.search_page("removable media HIGH", context=context)
    example = await service.search_page("last calendar week", context=context)
    exact = await service.search_page("dlp-prod.investigate_incidents", context=context)
    empty = await service.search_page("", context=context, limit=1)

    assert partial.items[0].operation_id == descriptor.operation_id
    assert schema.items[0].operation_id == descriptor.operation_id
    assert example.items[0].operation_id == descriptor.operation_id
    assert exact.items[0].operation_id == descriptor.operation_id
    assert exact.match_reasons[descriptor.operation_id][0] == "exact identifier"
    assert empty.next_offset == 1
    assert [item.operation_id for item in empty.items] == sorted(service._static)[:1]


@pytest.mark.asyncio
async def test_semantic_hybrid_fallback_and_lazy_provider_behavior(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    calls: list[str] = []

    class _Vectors:
        model_name = "synthetic-vectors"

        async def encode_async(self, text: str) -> list[float]:
            calls.append(text)
            if "information theft" in text or "data exfiltration" in text:
                return [1.0, 0.0]
            return [0.0, 1.0]

    service = OperationService(platform, app, embedding_provider_factory=_Vectors)
    descriptor = _dlp_test_descriptor()
    service._static[descriptor.operation_id] = descriptor
    context = _context(app, role="admin", team_id=None)

    await service.search_page("DLP", context=context, mode="lexical")
    await service.search_page("", context=context, mode="semantic")
    assert calls == []

    semantic = await service.search_page(
        "information theft", context=context, origin="mcp", mode="semantic"
    )
    assert semantic.items[0].operation_id == descriptor.operation_id
    assert semantic.semantic_status == "ready"
    assert semantic.embedding_model == "synthetic-vectors"

    async def _first_user_other_context() -> None:
        before = len(calls)
        await service.search_page(
            "information theft",
            context=_context(app, role="admin", team_id=None, user_id="other-user"),
            origin="mcp",
            mode="semantic",
        )
        assert len(calls) > before

    await _first_user_other_context()

    def _broken() -> Any:
        raise RuntimeError("model unavailable")

    degraded = OperationService(platform, app, embedding_provider_factory=_broken)
    degraded._static[descriptor.operation_id] = descriptor
    hybrid = await degraded.search_page("DLP", context=context, mode="hybrid")
    assert hybrid.items[0].operation_id == descriptor.operation_id
    assert hybrid.semantic_status == "unavailable"
    assert hybrid.catalog_errors[-1].source == "semantic"
    with pytest.raises(OperationSemanticUnavailableError):
        await degraded.search_page("DLP", context=context, mode="semantic")

    disabled = OperationService(platform, app, embedding_provider_factory=lambda: None)
    disabled._static[descriptor.operation_id] = descriptor
    disabled_hybrid = await disabled.search_page("DLP", context=context, mode="hybrid")
    assert disabled_hybrid.semantic_status == "disabled"


@pytest.mark.asyncio
async def test_semantic_batches_many_documents_and_reuses_principal_cache(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    single_calls: list[str] = []
    batches: list[list[str]] = []

    class _BatchVectors:
        model_name = "synthetic-batch-vectors"

        async def encode_async(self, text: str) -> list[float]:
            single_calls.append(text)
            return [1.0, 0.0]

        async def encode_batch(self, texts: list[str]) -> list[list[float]]:
            batches.append(list(texts))
            return [[1.0, 0.0] for _text in texts]

    service = OperationService(platform, app, embedding_provider_factory=_BatchVectors)
    descriptors = [
        _dlp_test_descriptor(f"mcp:icuhub:dlp-prod.operation_{index}")
        for index in range(40)
    ]
    service._static = {descriptor.operation_id: descriptor for descriptor in descriptors}
    context = _context(app, role="admin", team_id=None)

    first = await service.search_page(
        "information theft", context=context, origin="mcp", mode="semantic", limit=100
    )
    first_order = [item.operation_id for item in first.items]
    assert len(single_calls) == 1  # only the query; all documents use batches
    assert len(batches) == 3
    assert [len(batch) for batch in batches] == [16, 16, 8]
    assert len({text for batch in batches for text in batch}) == 40

    second = await service.search_page(
        "information theft", context=context, origin="mcp", mode="semantic", limit=100
    )

    assert [item.operation_id for item in second.items] == first_order
    assert len(single_calls) == 2  # a fresh query, no document re-encoding
    assert len(batches) == 3


@pytest.mark.asyncio
async def test_semantic_document_cap_and_default_minilm_selection(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app, _platform, _ = operation_env
    descriptor = _dlp_test_descriptor()
    for index in range(20):
        descriptor.input_schema["properties"][f"large_schema_field_{index}"] = {
            "type": "string",
            "description": f"schema-tail-{index} " + ("x" * 1000),
        }

    document = semantic_module.operation_document(descriptor)

    assert len(document) == 4096
    assert descriptor.operation_id in document
    assert descriptor.summary in document
    assert descriptor.description in document
    assert "large_schema_field" in document

    selected_models: list[str | None] = []

    class _DefaultProbe:
        model_name = "default-probe"

        async def encode_async(self, _text: str) -> list[float]:
            return [1.0, 0.0]

    def _resolve(model_name: str | None = None) -> _DefaultProbe:
        selected_models.append(model_name)
        return _DefaultProbe()

    monkeypatch.setattr(semantic_module, "resolve_provider", _resolve)
    search = semantic_module.SemanticOperationSearch()
    ranking = await search.rank(
        "information theft",
        [descriptor],
        context=_context(app, role="admin", team_id=None),
        module_id=None,
    )

    assert selected_models == ["all-MiniLM-L6-v2"]
    assert ranking.model_name == "default-probe"
    assert set(ranking.scores) == {descriptor.operation_id}


@pytest.mark.asyncio
async def test_generated_catalog_covers_routes_tools_and_module_actions(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    context = _context(app, role="admin", team_id=None)

    page = await service.search_page("synthetic", context=context, limit=1)

    assert page.total >= 7
    assert len(page.items) == 1
    assert page.module_counts["synthetic"] == page.total
    assert set(page.origin_counts) == {"http", "module_action", "tool"}
    assert service.coverage_report.complete
    assert service.coverage_report.route_total >= 8
    assert service.coverage_report.tool_total == 4
    assert service.coverage_report.module_action_total == 1
    reasons = {item.reason for item in service.coverage_report.exclusions}
    assert "credential_or_secret_output_schema" in reasons
    assert "chat_session_recursion" in reasons
    assert "authentication_or_oauth_flow" in reasons
    all_items = await service.search("synthetic", context=context, limit=100)
    path_descriptor = next(
        item
        for item in all_items
        if isinstance(item.binding, HttpOperationBinding)
        and item.binding.method == "POST"
        and item.binding.path == "/synthetic/files/{file_path}"
    )
    assert path_descriptor.provider_state["path_converters"] == {"file_path": "path"}
    assert not any(
        item.source == "POST /synthetic/files/{file_path:path}"
        and item.reason == "not_in_openapi"
        for item in service.coverage_report.exclusions
    )
    serialized = json.dumps(
        [item.model_dump(mode="json") for item in all_items], allow_nan=False
    )
    assert "$ref" not in serialized
    assert "$defs" not in serialized


@pytest.mark.asyncio
async def test_http_read_executes_with_caller_auth_headers(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    descriptor = await _http_descriptor(
        service, context, "GET", "/synthetic/items/{item_id}"
    )

    denied = await service.invoke(
        descriptor.operation_id,
        {"path": {"item_id": "a b"}},
        context=_context(app, credentials=False),
    )
    result = await service.invoke(
        descriptor.operation_id,
        {"path": {"item_id": "a b"}},
        context=context,
    )
    api_key_result = await service.invoke(
        descriptor.operation_id,
        {"path": {"item_id": "key"}},
        context=_context(app, credentials=False, api_key=True),
    )

    assert denied.status == "denied"
    assert denied.error and denied.error.kind == "authentication"
    assert result.status == "completed"
    assert result.data == {"value": "a b:authorized"}
    assert api_key_result.status == "completed"
    assert api_key_result.data == {"value": "key:authorized"}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("team_id", "expected"),
    [("team-effective", "team-effective|-"), (None, "-|-")],
)
async def test_http_invocation_injects_only_canonical_effective_team(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
    team_id: str | None,
    expected: str,
) -> None:
    app, platform, _ = operation_env

    @app.get(
        "/synthetic/scope",
        response_model=_ReadResponse,
        dependencies=[Depends(require_user_or_api_key)],
    )
    async def read_scope(request: Request) -> dict[str, str]:
        team_header = request.headers.get("X-AILA-Team-ID") or "-"
        arbitrary = request.headers.get("X-Arbitrary-Header") or "-"
        return {"value": f"{team_header}|{arbitrary}"}

    service = OperationService(platform, app)
    context = _context(app, team_id=team_id)
    context.auth_headers.update({
        "X-AILA-Team-ID": "foreign-team",
        "X-Arbitrary-Header": "must-not-forward",
    })
    descriptor = await _http_descriptor(
        service, context, "GET", "/synthetic/scope"
    )

    result = await service.invoke(
        descriptor.operation_id,
        {},
        context=context,
    )

    assert result.status == "completed"
    assert result.data == {"value": expected}


@pytest.mark.asyncio
async def test_http_discovery_allows_write_only_secrets_and_opaque_handles_only(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    context = _context(app)

    campaign = await _http_descriptor(
        service, context, "POST", "/synthetic/campaigns"
    )
    credential = await _http_descriptor(
        service, context, "POST", "/synthetic/credentials"
    )

    for descriptor in (campaign, credential):
        body = descriptor.input_schema["properties"]["body"]
        assert body["properties"]["credential_imports"]["items"]["properties"][
            "value"
        ]["writeOnly"] is True
        assert body["properties"]["credentials"]["items"]["properties"][
            "handle"
        ]["type"] == "string"
    assert not any(
        isinstance(item.binding, HttpOperationBinding)
        and item.binding.path == "/synthetic/unsafe-credential"
        for item in await service.search("synthetic", context=context, limit=100)
    )
    assert any(
        item.source == "POST /synthetic/unsafe-credential"
        and item.reason == "credential_or_secret_input_schema"
        for item in service.coverage_report.exclusions
    )


@pytest.mark.asyncio
async def test_raw_cookie_is_sealed_verified_sanitized_and_policy_bound(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, effects = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    descriptor = await _http_descriptor(
        service, context, "POST", "/synthetic/credentials"
    )
    plaintext = "session=raw-cookie-never-persist"
    pointer = "/body/credential_imports/0/value"

    admin_only = with_fingerprint(descriptor.model_copy(update={"required_role": "admin"}))
    service._static[descriptor.operation_id] = admin_only
    denied = await service.invoke(
        descriptor.operation_id,
        _secure_arguments(plaintext),
        context=_context(app, role="reader"),
    )
    assert denied.status == "denied"
    assert denied.error and denied.error.kind == "authorization"

    secure_read = with_fingerprint(
        descriptor.model_copy(update={"risk": "read", "approval": "never"})
    )
    service._static[descriptor.operation_id] = secure_read
    proposed = await service.invoke(
        descriptor.operation_id, _secure_arguments(plaintext), context=context
    )
    assert proposed.status == "awaiting_confirmation"
    assert proposed.proposal is not None
    sealed = proposed.proposal.arguments
    metadata = sealed["body"]["credential_imports"][0]["value"][
        "__aila_secure_input__"
    ]
    salt = bytes.fromhex(metadata["salt"])
    assert len(salt) == 32
    assert metadata["sha256"] == hashlib.sha256(
        salt + plaintext.encode("utf-8")
    ).hexdigest()
    assert plaintext not in json.dumps(proposed.model_dump(mode="json"))
    assert sealed["body"]["credentials"][0]["handle"] == "pentest:session-cookie"
    assert effects["secure_writes"] == []

    drifted = await service.invoke(
        descriptor.operation_id,
        sealed,
        context=context,
        confirmed=True,
        expected_fingerprint="not-the-stored-fingerprint",
        secrets={pointer: plaintext},
    )
    assert drifted.status == "conflict"
    assert drifted.error and drifted.error.kind == "fingerprint_mismatch"

    for supplied in (
        {},
        {pointer: "wrong-cookie"},
        {pointer: plaintext, "/body/unexpected": "extra-cookie"},
    ):
        mismatch = await service.invoke(
            descriptor.operation_id,
            sealed,
            context=context,
            confirmed=True,
            expected_fingerprint=proposed.proposal.fingerprint,
            secrets=supplied,
        )
        assert mismatch.status == "failed"
        assert mismatch.error and mismatch.error.kind == "secure_input_confirmation"
        assert mismatch.proposal is None
        assert all(
            secret not in json.dumps(mismatch.model_dump(mode="json"))
            for secret in supplied.values()
        )
    assert effects["secure_writes"] == []

    confirmed = await service.invoke(
        descriptor.operation_id,
        sealed,
        context=context,
        confirmed=True,
        expected_fingerprint=proposed.proposal.fingerprint,
        secrets={pointer: plaintext},
    )
    assert confirmed.status == "completed"
    assert confirmed.data["accepted"] is True
    assert confirmed.data["handle"] == "pentest:session-cookie"
    assert confirmed.data["echo"] == "[redacted-secure-input]"
    assert plaintext not in json.dumps(confirmed.model_dump(mode="json"))
    assert effects["secure_writes"] == [{
        "name": "authorized-campaign",
        "imported": [plaintext],
        "handles": ["pentest:session-cookie"],
    }]


@pytest.mark.asyncio
async def test_long_secure_echo_is_redacted_before_result_and_message_truncation(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    plaintext = "raw-secure-echo-" + "0123456789abcdef" * 80 + "-tail"
    assert len(plaintext) > 1024
    pointer = "/body/credential_imports/0/value"

    async def invoke_confirmed(path: str) -> tuple[OperationResult, OperationResult]:
        descriptor = await _http_descriptor(service, context, "POST", path)
        proposed = await service.invoke(
            descriptor.operation_id, _secure_arguments(plaintext), context=context
        )
        assert proposed.status == "awaiting_confirmation"
        assert proposed.proposal is not None
        confirmed = await service.invoke(
            descriptor.operation_id,
            proposed.proposal.arguments,
            context=context,
            confirmed=True,
            expected_fingerprint=proposed.proposal.fingerprint,
            secrets={pointer: plaintext},
        )
        return proposed, confirmed

    success_proposal, success = await invoke_confirmed("/synthetic/credentials")
    error_proposal, failure = await invoke_confirmed("/synthetic/credentials/error")

    assert success.status == "completed"
    assert success.data["echo"] == "[redacted-secure-input]"
    assert failure.status == "failed"
    assert failure.error is not None
    assert failure.error.message == "[redacted-secure-input]"
    truncated_prefix = plaintext[:1021]
    for proposal in (success_proposal, error_proposal):
        assert plaintext not in json.dumps(proposal.model_dump(mode="json"))
    for result in (success, failure):
        durable_result = json.dumps(result.model_dump(mode="json"))
        durable_message = session_router._operation_result_text(result)
        for artifact in (durable_result, durable_message):
            assert plaintext not in artifact
            assert truncated_prefix not in artifact


@pytest.mark.asyncio
async def test_secure_inputs_fail_closed_for_non_http_and_non_json_delivery(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, effects = operation_env
    service = OperationService(platform, app)
    context = _context(app, role="admin", team_id=None)
    secure_schema = {
        "type": "object",
        "properties": {"value": {"type": "string", "writeOnly": True}},
        "required": ["value"],
        "additionalProperties": False,
    }
    tool = await service.describe("tool:synthetic.write", context=context)
    service._static[tool.operation_id] = with_fingerprint(
        tool.model_copy(update={"input_schema": secure_schema})
    )
    upload = await _http_descriptor(service, context, "POST", "/synthetic/upload")
    service._static[upload.operation_id] = with_fingerprint(
        upload.model_copy(update={"input_schema": secure_schema})
    )

    tool_result = await service.invoke(
        tool.operation_id, {"value": "do-not-persist"}, context=context
    )
    upload_result = await service.invoke(
        upload.operation_id, {"value": "do-not-persist"}, context=context
    )

    for result in (tool_result, upload_result):
        assert result.status == "failed"
        assert result.error and result.error.kind == "secure_inputs_unsupported"
        assert result.proposal is None
        assert "do-not-persist" not in json.dumps(result.model_dump(mode="json"))
    assert platform.write_tool.calls == []
    assert effects["uploads"] == []


@pytest.mark.asyncio
async def test_session_secure_confirmation_persists_no_plaintext_and_never_replays(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
    test_db: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    del test_db
    app, platform, effects = operation_env
    app.include_router(session_router.router)
    app.state.platform = platform
    app.state.limiter = session_router.limiter
    auth = AuthContext(
        user_id="admin-user",
        role="admin",
        auth_type="user",
        team_id=None,
    )
    app.dependency_overrides[require_user_or_api_key] = lambda: auth
    service = OperationService(platform, app)
    monkeypatch.setattr(
        session_router, "build_operation_service", lambda _platform, _app: service
    )

    async def no_personal_principal(*args: Any, **kwargs: Any) -> None:
        return None

    monkeypatch.setattr(session_router, "resolve_icuhub_principal", no_personal_principal)
    with session_scope() as session:
        session.add(SessionRecord(
            id="secure-session",
            user_id=auth.user_id,
            title="Secure operations",
            created_at=utc_now(),
        ))
        session.commit()
    context = _context(app, role="admin", team_id=None)
    descriptor = await _http_descriptor(
        service, context, "POST", "/synthetic/credentials"
    )
    plaintext = "session=api-cookie-never-persist"
    pointer = "/body/credential_imports/0/value"

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://testserver"
    ) as client:
        async def propose() -> dict[str, Any]:
            response = await client.post(
                f"/sessions/secure-session/operations/{descriptor.operation_id}/invoke",
                json={"arguments": _secure_arguments(plaintext)},
            )
            assert response.status_code == 200, response.text
            assert plaintext not in response.text
            return response.json()["data"]

        first = await propose()
        first_action = first["action"]
        wrong = await client.post(
            f"/sessions/secure-session/actions/{first_action['id']}/confirm",
            json={"secrets": {pointer: "wrong-cookie"}},
        )
        assert wrong.status_code == 200, wrong.text
        assert wrong.json()["data"]["result"]["error"]["kind"] == "secure_input_confirmation"
        replay_after_failure = await client.post(
            f"/sessions/secure-session/actions/{first_action['id']}/confirm",
            json={"secrets": {pointer: plaintext}},
        )
        assert replay_after_failure.json()["data"]["action"]["status"] == "failed"
        assert effects["secure_writes"] == []

        second = await propose()
        second_action = second["action"]
        confirmed = await client.post(
            f"/sessions/secure-session/actions/{second_action['id']}/confirm",
            json={"secrets": {pointer: plaintext}},
        )
        assert confirmed.status_code == 200, confirmed.text
        assert confirmed.json()["data"]["action"]["status"] == "completed"
        assert plaintext not in confirmed.text
        replay = await client.post(
            f"/sessions/secure-session/actions/{second_action['id']}/confirm",
            json={"secrets": {pointer: plaintext}},
        )
        assert replay.status_code == 200
        assert replay.json()["data"]["action"]["status"] == "completed"
        assert replay.json()["data"]["message"] is None

    assert len(effects["secure_writes"]) == 1
    with session_scope() as session:
        actions = list(session.query(SessionOperationRecord).all())
        messages = list(session.query(SessionMessageRecord).all())
    persisted = json.dumps(
        [action.__dict__ for action in actions]
        + [message.__dict__ for message in messages],
        default=str,
    )
    assert plaintext not in persisted
    assert "wrong-cookie" not in persisted
    assert len(actions) == 2
    assert actions[0].arguments["body"]["credential_imports"][0]["value"][
        "__aila_secure_input__"
    ]


@pytest.mark.asyncio
async def test_write_is_side_effect_free_until_exact_confirmation(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, effects = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    descriptor = await _http_descriptor(
        service, context, "POST", "/synthetic/items/{item_id}"
    )
    arguments = {
        "path": {"item_id": "item-1"},
        "body": {"value": "new"},
    }

    proposed = await service.invoke(descriptor.operation_id, arguments, context=context)
    assert proposed.status == "awaiting_confirmation"
    assert proposed.proposal is not None
    assert proposed.proposal.arguments == arguments
    assert effects["writes"] == []

    confirmed = await service.invoke(
        descriptor.operation_id,
        proposed.proposal.arguments,
        context=context,
        confirmed=True,
        expected_fingerprint=proposed.proposal.fingerprint,
    )

    assert confirmed.status == "completed"
    assert confirmed.data["idempotency_key"] == "idem-1"
    assert confirmed.data["correlation_id"] == "operation:session-1:message-1"
    assert effects["writes"] == [{"item_id": "item-1", "body": "new"}]


@pytest.mark.asyncio
async def test_invalid_arguments_never_reach_the_route(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, effects = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    descriptor = await _http_descriptor(
        service, context, "POST", "/synthetic/items/{item_id}"
    )

    result = await service.invoke(
        descriptor.operation_id,
        {"path": {"item_id": "item-1"}, "body": {"value": 42}},
        context=context,
    )

    assert result.status == "failed"
    assert result.error and result.error.kind == "validation"
    assert result.proposal is None
    assert effects["writes"] == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "item_id",
    [
        "p/writeups/w",
        "p%2Fwriteups%2Fw",
        "p%252Fwriteups%252Fw",
        r"p\writeups\w",
        "..",
    ],
)
async def test_segment_breaking_path_values_cannot_execute_an_alternate_route(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
    item_id: str,
) -> None:
    app, platform, effects = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    descriptor = await _http_descriptor(
        service, context, "POST", "/synthetic/items/{item_id}"
    )
    arguments = {"path": {"item_id": item_id}, "body": {"value": "attack"}}

    result = await service.invoke(
        descriptor.operation_id,
        arguments,
        context=context,
        confirmed=True,
        expected_fingerprint=descriptor.fingerprint,
    )

    assert result.status == "failed"
    assert result.error and result.error.kind == "validation"
    assert effects["writes"] == []
    assert effects["nested_writes"] == []


@pytest.mark.asyncio
@pytest.mark.parametrize("file_path", ["../escape", "safe/../escape", "safe/%2e%2e/escape"])
async def test_path_converter_rejects_dot_segment_traversal(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
    file_path: str,
) -> None:
    app, platform, effects = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    descriptor = await _http_descriptor(
        service, context, "POST", "/synthetic/files/{file_path}"
    )

    result = await service.invoke(
        descriptor.operation_id,
        {"path": {"file_path": file_path}},
        context=context,
        confirmed=True,
        expected_fingerprint=descriptor.fingerprint,
    )

    assert result.status == "failed"
    assert result.error and result.error.kind == "validation"
    assert effects["files"] == []


@pytest.mark.asyncio
async def test_path_converter_preserves_safe_nested_paths(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, effects = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    descriptor = await _http_descriptor(
        service, context, "POST", "/synthetic/files/{file_path}"
    )

    result = await service.invoke(
        descriptor.operation_id,
        {"path": {"file_path": "safe/nested"}},
        context=context,
        confirmed=True,
        expected_fingerprint=descriptor.fingerprint,
    )

    assert result.status == "completed"
    assert result.data == {"value": "safe/nested"}
    assert effects["files"] == ["safe/nested"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("path", "expected_delivery", "expected_task_id"),
    [
        ("/synthetic/tasks", "task", "task-200"),
        ("/synthetic/tasks/inferred", "json", "task-inferred"),
    ],
)
async def test_http_200_queued_work_is_accepted_with_durable_identity(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
    path: str,
    expected_delivery: str,
    expected_task_id: str,
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    descriptor = await _http_descriptor(service, context, "POST", path)
    assert descriptor.delivery == expected_delivery

    proposal = await service.invoke(descriptor.operation_id, {}, context=context)
    result = await service.invoke(
        descriptor.operation_id,
        {},
        context=context,
        confirmed=True,
        expected_fingerprint=descriptor.fingerprint,
    )

    assert proposal.status == "awaiting_confirmation"
    assert result.status == "accepted"
    assert result.error is None
    assert result.data == {"task_id": expected_task_id, "status": "queued"}


@pytest.mark.asyncio
async def test_task_delivery_without_durable_identity_is_not_completed(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    descriptor = await _http_descriptor(
        service, context, "POST", "/synthetic/tasks/missing-identity"
    )

    result = await service.invoke(
        descriptor.operation_id,
        {},
        context=context,
        confirmed=True,
        expected_fingerprint=descriptor.fingerprint,
    )

    assert result.status == "unknown"
    assert result.error and result.error.kind == "missing_task_identity"


@pytest.mark.asyncio
async def test_http_mutation_exception_after_dispatch_is_unknown(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, effects = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    descriptor = await _http_descriptor(
        service, context, "POST", "/synthetic/mutate-and-raise"
    )

    proposal = await service.invoke(descriptor.operation_id, {}, context=context)
    assert effects["writes"] == []
    result = await service.invoke(
        descriptor.operation_id,
        {},
        context=context,
        confirmed=True,
        expected_fingerprint=proposal.proposal.fingerprint if proposal.proposal else None,
    )

    assert result.status == "unknown"
    assert result.error and result.error.kind == "asgi_invocation_error"
    assert effects["writes"] == [{"item_id": "raised", "body": "attempted"}]


@pytest.mark.asyncio
async def test_schema_drift_conflicts_before_execution(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, effects = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    descriptor = await _http_descriptor(
        service, context, "POST", "/synthetic/items/{item_id}"
    )
    old_fingerprint = descriptor.fingerprint
    changed_schema = json.loads(json.dumps(descriptor.input_schema))
    changed_schema["properties"]["body"]["properties"]["value"]["maxLength"] = 2
    service._static[descriptor.operation_id] = with_fingerprint(
        descriptor.model_copy(update={"input_schema": changed_schema})
    )

    result = await service.invoke(
        descriptor.operation_id,
        {"path": {"item_id": "item-1"}, "body": {"value": "new"}},
        context=context,
        confirmed=True,
        expected_fingerprint=old_fingerprint,
    )

    assert result.status == "conflict"
    assert result.error and result.error.kind == "fingerprint_mismatch"
    assert effects["writes"] == []


@pytest.mark.asyncio
async def test_results_are_sanitized_and_bounded(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    descriptor = await _http_descriptor(service, context, "GET", "/synthetic/large")

    result = await service.invoke(descriptor.operation_id, {}, context=context)

    assert result.status == "completed"
    assert result.data["truncated"] is True
    assert len(json.dumps(result.data)) < 64 * 1024


@pytest.mark.asyncio
async def test_upload_placeholders_and_streams_require_ui_without_execution(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, effects = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    upload = await _http_descriptor(service, context, "POST", "/synthetic/upload")
    placeholder = {
        "body": {
            "file": {
                "__aila_binary__": {
                    "name": "sample.bin",
                    "size": 12,
                    "media_type": "application/octet-stream",
                }
            }
        }
    }

    proposal = await service.invoke(upload.operation_id, placeholder, context=context)
    handed_off = await service.invoke(
        upload.operation_id,
        placeholder,
        context=context,
        confirmed=True,
        expected_fingerprint=proposal.proposal.fingerprint if proposal.proposal else None,
    )
    stream = await _http_descriptor(service, context, "GET", "/synthetic/stream")
    stream_handoff = await service.invoke(
        stream.operation_id, {}, context=context, confirmed=True
    )
    download = await _http_descriptor(service, context, "GET", "/synthetic/download")
    download_handoff = await service.invoke(
        download.operation_id, {}, context=context, confirmed=True
    )

    assert upload.delivery == "upload"
    assert proposal.status == "awaiting_confirmation"
    assert handed_off.status == "requires_ui"
    assert handed_off.proposal is None
    assert handed_off.data["arguments"] == placeholder
    assert handed_off.data["descriptor"]["binding"] == {
        "method": "POST",
        "path": "/synthetic/upload",
    }
    assert stream_handoff.status == "requires_ui"
    assert stream_handoff.proposal is None
    assert download.delivery == "download"
    assert download_handoff.status == "requires_ui"
    assert download_handoff.proposal is None
    assert effects["uploads"] == []


@pytest.mark.asyncio
async def test_upload_placeholder_accepts_fastapi_content_media_type_schema(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, effects = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    upload = await _http_descriptor(service, context, "POST", "/synthetic/upload")
    input_schema = json.loads(json.dumps(upload.input_schema))
    input_schema["properties"]["body"]["properties"]["file"] = {
        "type": "string",
        "contentMediaType": "application/octet-stream",
    }
    service._static[upload.operation_id] = with_fingerprint(
        upload.model_copy(update={"input_schema": input_schema})
    )
    placeholder = {
        "body": {
            "file": {
                "__aila_binary__": {
                    "name": "sample.bin",
                    "size": 12,
                    "media_type": "application/octet-stream",
                }
            }
        }
    }

    result = await service.invoke(upload.operation_id, placeholder, context=context)

    assert result.status == "awaiting_confirmation"
    assert result.error is None
    assert result.proposal and result.proposal.arguments == placeholder
    assert effects["uploads"] == []


@pytest.mark.asyncio
async def test_direct_tools_keep_existing_operator_authorization(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    operator = _context(app)

    read = await service.invoke("tool:synthetic.read", {"value": "safe"}, context=operator)
    denied = await service.invoke(
        "tool:synthetic.write", {"value": "no"}, context=operator, confirmed=True
    )
    assert denied.status == "denied"
    assert platform.write_tool.calls == []

    admin = _context(app, role="admin", team_id=None)
    write_proposal = await service.invoke(
        "tool:synthetic.write", {"value": "yes"}, context=admin
    )
    write = await service.invoke(
        "tool:synthetic.write",
        {"value": "yes"},
        context=admin,
        confirmed=True,
        expected_fingerprint=write_proposal.proposal.fingerprint
        if write_proposal.proposal
        else None,
    )

    assert read.status == "completed"
    assert platform.read_tool.calls == [{"value": "safe"}]
    assert write_proposal.status == "awaiting_confirmation"
    assert write.status == "completed"
    assert platform.write_tool.calls == [{"value": "yes"}]


@pytest.mark.asyncio
async def test_direct_tool_admin_gate_uses_canonical_claim_with_selected_team(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    selected_god = _context(
        app, role="admin", team_id="team-selected", is_platform_admin=True
    )
    proposal = await service.invoke(
        "tool:synthetic.write", {"value": "selected"}, context=selected_god
    )
    selected_result = await service.invoke(
        "tool:synthetic.write",
        {"value": "selected"},
        context=selected_god,
        confirmed=True,
        expected_fingerprint=proposal.proposal.fingerprint
        if proposal.proposal
        else None,
    )

    assert proposal.status == "awaiting_confirmation"
    assert selected_result.status == "completed"
    assert platform.write_tool.calls == [{"value": "selected"}]

    for permanent_admin in (
        _context(app, role="admin", team_id="team-home", is_platform_admin=False),
        _context(app, role="admin", team_id=None, is_platform_admin=False),
    ):
        denied = await service.invoke(
            "tool:synthetic.write",
            {"value": "forbidden"},
            context=permanent_admin,
            confirmed=True,
        )
        assert denied.status == "denied"
        assert denied.error and denied.error.kind == "authorization"
    assert platform.write_tool.calls == [{"value": "selected"}]


@pytest.mark.asyncio
async def test_nested_secrets_are_rejected_for_every_static_origin_before_proposal(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, effects = operation_env
    service = OperationService(platform, app)
    context = _context(app, role="admin", team_id=None)
    http_descriptor = await _http_descriptor(
        service, context, "POST", "/synthetic/items/{item_id}"
    )
    plaintext = "nested-plaintext-never-persist"
    cases = [
        (
            "module:synthetic.run",
            {"payload": {"value": {"integration": {"password": plaintext}}}, "options": {}},
        ),
        (
            http_descriptor.operation_id,
            {
                "path": {"item_id": "item-1"},
                "body": {"value": {"integration": {"password": plaintext}}},
            },
        ),
        (
            "tool:synthetic.integration",
            {"action": "upsert", "integration": {"password": plaintext}},
        ),
    ]

    for operation_id, arguments in cases:
        result = await service.invoke(operation_id, arguments, context=context)
        assert result.status == "failed"
        assert result.error and result.error.kind == "secret_arguments_rejected"
        assert result.proposal is None
        assert plaintext not in json.dumps(result.model_dump(mode="json"))

    assert effects["writes"] == []
    assert platform.action_calls == []
    assert platform.integration_tool.calls == []


@pytest.mark.asyncio
async def test_opaque_secret_reference_ids_remain_valid_proposal_arguments(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    arguments = {
        "action": "upsert",
        "integration": {
            "name": "system-1",
            "password_secret_id": "opaque-password-reference",
            "private_key_secret_id": "opaque-key-reference",
            "credential_ref": "opaque-credential-reference",
        },
    }

    result = await service.invoke(
        "tool:synthetic.integration",
        arguments,
        context=_context(app, role="admin", team_id=None),
    )

    assert result.status == "awaiting_confirmation"
    assert result.proposal and result.proposal.arguments == arguments
    assert platform.integration_tool.calls == []


@pytest.mark.asyncio
async def test_session_rejects_plaintext_without_persisting_an_action_row(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
    test_db: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    del test_db
    app, platform, _ = operation_env
    app.include_router(session_router.router)
    app.state.platform = platform
    app.state.limiter = session_router.limiter
    auth = AuthContext(
        user_id="admin-user",
        role="admin",
        auth_type="user",
        team_id=None,
    )
    app.dependency_overrides[require_user_or_api_key] = lambda: auth
    service = OperationService(platform, app)
    monkeypatch.setattr(
        session_router, "build_operation_service", lambda _platform, _app: service
    )

    async def no_personal_principal(*args: Any, **kwargs: Any) -> None:
        return None

    monkeypatch.setattr(session_router, "resolve_icuhub_principal", no_personal_principal)
    with session_scope() as session:
        session.add(SessionRecord(
            id="secret-session",
            user_id=auth.user_id,
            title="Secret rejection",
            created_at=utc_now(),
        ))
        session.commit()

    plaintext = "session-plaintext-never-persist"
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://testserver"
    ) as client:
        response = await client.post(
            "/sessions/secret-session/operations/tool:synthetic.integration/invoke",
            json={
                "arguments": {
                    "action": "upsert",
                    "integration": {"password": plaintext},
                }
            },
        )

    assert response.status_code == 200, response.text
    payload = response.json()["data"]
    assert payload["action"] is None
    assert payload["result"]["status"] == "failed"
    assert payload["result"]["error"]["kind"] == "secret_arguments_rejected"
    assert plaintext not in response.text
    with session_scope() as session:
        actions = list(session.query(SessionOperationRecord).all())
        messages = list(session.query(SessionMessageRecord).all())
    assert actions == []
    assert messages
    assert plaintext not in json.dumps(
        [message.__dict__ for message in messages], default=str
    )


@pytest.mark.asyncio
async def test_operator_role_flag_does_not_make_mutation_read_only(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    audit_statuses: list[str] = []
    monkeypatch.setattr(
        runtime_adapter,
        "record_audit_event",
        lambda *args, **kwargs: audit_statuses.append(kwargs["status"]),
    )

    proposal = await service.invoke(
        "tool:synthetic.operator_mutation", {"value": "attempt"}, context=context
    )
    assert proposal.status == "awaiting_confirmation"
    assert platform.operator_mutation_tool.calls == []
    result = await service.invoke(
        "tool:synthetic.operator_mutation",
        {"value": "attempt"},
        context=context,
        confirmed=True,
        expected_fingerprint=proposal.proposal.fingerprint if proposal.proposal else None,
    )

    assert result.status == "unknown"
    assert platform.operator_mutation_tool.calls == [{"value": "attempt"}]
    assert audit_statuses == ["unknown"]


@pytest.mark.asyncio
async def test_module_mutation_exception_after_dispatch_is_unknown(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    arguments = {"payload": {"value": "attempt"}, "options": {}}
    proposal = await service.invoke("module:synthetic.run", arguments, context=context)
    platform.action_error = True

    result = await service.invoke(
        "module:synthetic.run",
        arguments,
        context=context,
        confirmed=True,
        expected_fingerprint=proposal.proposal.fingerprint if proposal.proposal else None,
    )

    assert result.status == "unknown"
    assert len(platform.action_calls) == 1


@pytest.mark.asyncio
async def test_synthetic_module_needs_no_chat_specific_change(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    context = _context(app)
    arguments = {"payload": {"value": "hello"}, "options": {}}

    proposal = await service.invoke("module:synthetic.run", arguments, context=context)
    result = await service.invoke(
        "module:synthetic.run",
        arguments,
        context=context,
        confirmed=True,
        expected_fingerprint=proposal.proposal.fingerprint if proposal.proposal else None,
    )

    assert proposal.status == "awaiting_confirmation"
    assert result.status == "completed"
    assert result.data["run_id"] == "run-1"
    assert platform.action_calls == [
        {
            "action_id": "synthetic.run",
            "payload": {"value": "hello"},
            "options": {},
            "operation_context": context,
        }
    ]


def test_duplicate_operation_ids_fail_coverage() -> None:
    descriptor = OperationDescriptor(
        operation_id="tool:duplicate",
        origin="tool",
        summary="Duplicate",
        input_schema={"type": "object"},
        binding=ToolOperationBinding(tool_key="duplicate"),
    )
    catalog = OperationCatalog()
    catalog.add(descriptor, "one")
    catalog.add(descriptor, "two")

    with pytest.raises(OperationCatalogError):
        catalog.validate()
    assert catalog.report().duplicates[0].sources == ("one", "two")


class _McpProvider:
    def __init__(self, descriptor: OperationDescriptor) -> None:
        self.descriptor = descriptor
        self.list_calls = 0
        self.strict_calls: list[bool] = []
        self.invoke_calls = 0
        self.enabled = True
        self.list_error: Exception | None = None

    async def list_operations(
        self, context: OperationContext, *, strict: bool = False
    ) -> list[OperationDescriptor]:
        self.list_calls += 1
        self.strict_calls.append(strict)
        if self.list_error is not None:
            raise self.list_error
        return [self.descriptor] if self.enabled else []

    async def invoke(
        self,
        descriptor: OperationDescriptor,
        arguments: dict[str, Any],
        context: OperationContext,
        idempotency_namespace: str,
    ) -> OperationResult:
        self.invoke_calls += 1
        return OperationResult(
            status="completed", operation_id=descriptor.operation_id, data={"ok": True}
        )


def _mcp_descriptor() -> OperationDescriptor:
    return OperationDescriptor(
        operation_id="mcp.icuhub.cases_create",
        origin="mcp",
        server_id="icuhub",
        summary="Create a case",
        input_schema={"type": "object", "additionalProperties": True},
        risk="write",
        grant_required=True,
        binding=McpOperationBinding(server_id="icuhub", tool_name="cases_create"),
        fingerprint="remote-spec-v1",
        provider_state={"grant_id": "grant-1", "spec": {"name": "cases_create"}},
    )


@pytest.mark.asyncio
async def test_mcp_secrets_are_rejected_before_proposal_and_api_keys_denied(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    provider = _McpProvider(_mcp_descriptor())
    service.mcp_provider = provider

    secret = await service.invoke(
        provider.descriptor.operation_id,
        {"integration": {"password": "do-not-persist"}},
        context=_context(app),
    )
    denied = await service.invoke(
        provider.descriptor.operation_id,
        {},
        context=_context(app, auth_type="api_key"),
    )

    assert secret.status == "failed"
    assert secret.error and secret.error.kind == "secret_arguments_rejected"
    assert secret.proposal is None
    assert denied.status == "denied"
    assert denied.error and denied.error.kind == "interactive_user_required"
    assert provider.invoke_calls == 0
    assert provider.list_calls == 1


@pytest.mark.asyncio
async def test_mcp_live_spec_fingerprint_change_requires_new_proposal(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    provider = _McpProvider(_mcp_descriptor())
    service.mcp_provider = provider
    context = _context(app, icuhub_grant_id="grant-1")

    initial = await service.describe(provider.descriptor.operation_id, context=context)
    provider.descriptor = provider.descriptor.model_copy(
        update={"fingerprint": "remote-spec-v2"}
    )
    drifted = await service.invoke(
        provider.descriptor.operation_id,
        {},
        context=context,
        confirmed=True,
        expected_fingerprint=initial.fingerprint,
    )

    assert drifted.status == "conflict"
    assert drifted.error and drifted.error.kind == "fingerprint_mismatch"
    assert provider.invoke_calls == 0


@pytest.mark.asyncio
async def test_strict_catalog_drift_conflicts_while_search_stays_best_effort(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    provider = _McpProvider(_mcp_descriptor())
    provider.list_error = OperationCatalogDriftError("upstream schema hash changed")
    service.mcp_provider = provider
    context = _context(app)

    page = await service.search_page("", context=context, limit=100)
    result = await service.invoke(provider.descriptor.operation_id, {}, context=context)

    assert all(item.origin != "mcp" for item in page.items)
    assert page.catalog_complete is False
    assert page.catalog_errors[0].kind == "drift"
    assert "schema hash changed" in page.catalog_errors[0].message
    assert result.status == "conflict"
    assert result.error and result.error.kind == "catalog_drift"
    assert provider.strict_calls == [False, True]
    assert provider.invoke_calls == 0


@pytest.mark.asyncio
async def test_strict_catalog_outage_is_authorization_unavailable_not_grant_inactive(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    provider = _McpProvider(_mcp_descriptor())
    provider.list_error = OperationCatalogUnavailableError(retryable=True)
    service.mcp_provider = provider

    result = await service.invoke(
        provider.descriptor.operation_id,
        {},
        context=_context(app, icuhub_grant_id="grant-1"),
        confirmed=True,
    )

    assert result.status == "failed"
    assert result.error and result.error.kind == "authorization_unavailable"
    assert result.error.retryable is True
    assert result.error.kind != "grant_inactive"
    assert provider.strict_calls == [True]
    assert provider.invoke_calls == 0


@pytest.mark.asyncio
async def test_mcp_regex_preflight_is_bounded_and_does_not_block_event_loop(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    descriptor = _mcp_descriptor().model_copy(
        update={
            "input_schema": {
                "type": "object",
                "properties": {
                    "value": {"type": "string", "pattern": "^(a+)+$"},
                },
                "required": ["value"],
                "additionalProperties": False,
            }
        }
    )
    provider = _McpProvider(descriptor)
    service.mcp_provider = provider
    context = _context(app)

    warmed = await service.invoke(
        descriptor.operation_id, {"value": "a"}, context=context
    )
    assert warmed.status == "awaiting_confirmation"
    heartbeat = asyncio.Event()

    async def pulse() -> None:
        await asyncio.sleep(0.001)
        heartbeat.set()

    pulse_task = asyncio.create_task(pulse())
    invocation = asyncio.create_task(service.invoke(
        descriptor.operation_id,
        {"value": "a" * 1000 + "!"},
        context=context,
    ))
    try:
        await asyncio.wait_for(heartbeat.wait(), timeout=0.2)
        catastrophic = await asyncio.wait_for(invocation, timeout=1.0)
    finally:
        await asyncio.gather(invocation, pulse_task, return_exceptions=True)

    long_input = await service.invoke(
        descriptor.operation_id,
        {"value": "a" * 5000},
        context=context,
    )

    assert catastrophic.status == "failed"
    assert catastrophic.error and catastrophic.error.kind == "validation"
    assert catastrophic.proposal is None
    assert long_input.status == "failed"
    assert long_input.error and long_input.error.kind == "validation"
    assert long_input.proposal is None
    assert provider.invoke_calls == 0


@pytest.mark.asyncio
async def test_mcp_search_snapshot_never_reused_for_describe(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    provider = _McpProvider(_mcp_descriptor())
    service.mcp_provider = provider
    context = _context(app)

    await service.search_page("", context=context, limit=100)
    await service.search_page("", context=context, limit=100)
    assert provider.list_calls == 1
    await service.describe(provider.descriptor.operation_id, context=context)

    assert provider.list_calls == 2
    assert provider.strict_calls == [False, True]


@pytest.mark.asyncio
async def test_mcp_confirmation_requires_exact_live_grant(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    service = OperationService(platform, app)
    provider = _McpProvider(_mcp_descriptor())
    service.mcp_provider = provider

    proposal = await service.invoke(provider.descriptor.operation_id, {}, context=_context(app))
    missing = await service.invoke(
        provider.descriptor.operation_id,
        {},
        context=_context(app),
        confirmed=True,
        expected_fingerprint=proposal.proposal.fingerprint if proposal.proposal else None,
    )
    provider.enabled = False
    revoked = await service.invoke(
        provider.descriptor.operation_id,
        {},
        context=_context(app, icuhub_grant_id="grant-1"),
        confirmed=True,
        expected_fingerprint=proposal.proposal.fingerprint if proposal.proposal else None,
    )

    assert missing.status == "denied"
    assert missing.error and missing.error.kind == "grant_binding_required"
    assert revoked.status == "denied"
    assert revoked.error and revoked.error.kind == "grant_inactive"
    assert provider.invoke_calls == 0


@pytest.mark.asyncio
async def test_forensics_secret_references_are_not_inline_credentials(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    profile = platform.module_registry.profile
    profile.module_id = "forensics"
    profile.action_id = "forensics.analyze"
    profile.payload_model = ForensicsPayload
    service = OperationService(platform, app)
    context = _context(app)

    descriptor = await service.describe("module:forensics.analyze", context=context)
    assert "integration" in descriptor.input_schema["properties"]["payload"]["properties"]

    profile.payload_model = _InlinePasswordPayload
    excluded_service = OperationService(platform, app)
    matches = await excluded_service.search("forensics.analyze", context=context, limit=100)

    assert not any(item.operation_id == "module:forensics.analyze" for item in matches)
    assert any(
        item.reason == "credential_or_secret_input_schema"
        for item in excluded_service.coverage_report.exclusions
    )


@pytest.mark.asyncio
async def test_module_exclusions_require_an_auditable_reason(
    operation_env: tuple[FastAPI, _Platform, dict[str, Any]],
) -> None:
    app, platform, _ = operation_env
    profile = platform.module_registry.profile
    profile.include_in_chat = False
    profile.chat_exclusion_reason = "validation_only_guidance_covered_by_http"
    service = OperationService(platform, app)

    descriptors = await service.search(
        "synthetic.run", context=_context(app, role="admin", team_id=None), limit=100
    )
    assert not any(item.origin == "module_action" for item in descriptors)
    assert any(
        item.origin == "module_action"
        and item.reason == "validation_only_guidance_covered_by_http"
        for item in service.coverage_report.exclusions
    )

    profile.include_in_chat = True
    with pytest.raises(OperationCatalogError):
        OperationService(platform, app)
