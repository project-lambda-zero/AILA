"""Configuration and exhaustive asynchronous HTTP client for standalone ICUHUB."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import tempfile
from email.message import Message
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal, TypeVar
from urllib.parse import quote, urlparse

import httpx
from pydantic import BaseModel, ConfigDict, Field, SecretStr, TypeAdapter, field_validator

from aila.storage.registry import ConfigRegistry
from aila.storage.secrets import SecretStore

from ..contracts.icuhub import (
    ActionState,
    Approval,
    ApprovalDecision,
    AuditEntry,
    AuditVerification,
    Connection,
    ConnectionCreate,
    ConnectionUpdate,
    ConnectorDescriptor,
    EvidenceBundle,
    Finding,
    HealthStatus,
    ImportAccepted,
    OperationDescriptor,
    PolicyDecision,
    PolicyRule,
    PolicyRuleCreate,
    PolicyRulePatch,
    RouteCreate,
    RoutePatch,
    SourceArchiveRequest,
    SourceArchiveResponse,
    SyncAccepted,
    SyncRequest,
    TicketRoute,
    WebhookEndpoint,
    WebhookRotation,
)
from .http import build_async_http_client
from .source_archive import is_supported_source_archive
from .ssrf import endpoint_of

__all__ = [
    "ICUHUB_CREDENTIAL_KEY",
    "ICUHUBClient",
    "ICUHUBError",
    "ICUHUBSettings",
    "ICUHUBTransportError",
    "ROUTE_COVERAGE",
    "build_icuhub_http_client",
    "resolve_icuhub_settings",
]

ICUHUB_CREDENTIAL_KEY = "icuhub_bearer_token"
_MAX_REPORT_BYTES = 64 * 1024 * 1024
_ARCHIVE_CHUNK_BYTES = 1024 * 1024
_MAX_ARCHIVE_ERROR_BYTES = 64 * 1024
_ARCHIVE_CONTENT_TYPES = frozenset({
    "application/zip",
    "application/gzip",
    "application/x-gzip",
    "application/x-tar",
    "application/octet-stream",
})
T = TypeVar("T")


class ICUHUBSettings(BaseModel):
    """Resolved non-secret configuration plus a write-only bearer value."""

    model_config = ConfigDict(arbitrary_types_allowed=True)

    enabled: bool = False
    mcp_enabled: bool = False
    mcp_allow_writes: bool = False
    base_url: str = "http://127.0.0.1:8080"
    request_timeout_seconds: float = Field(default=30.0, gt=0, le=600)
    source_archive_max_bytes: int = Field(default=512 * 1024 * 1024, gt=0)
    source_archive_max_uncompressed_bytes: int = Field(default=2 * 1024 * 1024 * 1024, gt=0)
    source_archive_max_members: int = Field(default=200_000, gt=0)
    user_agent: str = "AILA-ICUHUB"
    verify_tls: bool = True
    ca_bundle: str | None = None
    credential: SecretStr | None = None
    credential_configured: bool = False
    credential_source: str = "none"
    configuration_sources: dict[str, str] = Field(default_factory=dict)

    @field_validator("base_url")
    @classmethod
    def validate_base_url(cls, value: str) -> str:
        value = value.strip().rstrip("/")
        parsed = urlparse(value)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            raise ValueError("ICUHUB base URL must be an absolute http(s) URL")
        if parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ValueError("ICUHUB base URL cannot contain credentials, query, or fragment")
        return value


async def resolve_icuhub_settings(
    *,
    registry: ConfigRegistry | None = None,
    secret_store: SecretStore | None = None,
) -> ICUHUBSettings:
    """Resolve current values on every call so workers honor configuration changes."""

    registry = registry or ConfigRegistry()
    secret_store = secret_store or SecretStore()
    keys = (
        "icuhub_enabled",
        "icuhub_mcp_enabled",
        "icuhub_mcp_allow_writes",
        "icuhub_base_url",
        "icuhub_timeout_seconds",
        "icuhub_source_archive_max_bytes",
        "icuhub_source_archive_max_uncompressed_bytes",
        "icuhub_source_archive_max_members",
        "icuhub_verify_tls",
        "icuhub_ca_bundle",
        "user_agent",
    )
    values = await asyncio.gather(*(registry.get("platform", key) for key in keys))
    resolved = dict(zip(keys, values, strict=True))
    environment_credential = os.environ.get("ICUHUB_API_KEY", "").strip() or None
    stored_credential = None
    if environment_credential is None:
        stored_credential = await secret_store.resolve_provider_secret(ICUHUB_CREDENTIAL_KEY)
    credential = environment_credential if environment_credential is not None else stored_credential
    source = "environment" if environment_credential is not None else "secret_store" if credential else "none"
    sources = {
        key: "environment" if f"AILA_PLATFORM_{key.upper()}" in os.environ else "config"
        for key in keys[:-1]
    }
    base_url = os.environ.get("ICUHUB_URL") or resolved["icuhub_base_url"]
    if "ICUHUB_URL" in os.environ:
        sources["icuhub_base_url"] = "environment"
    return ICUHUBSettings(
        enabled=resolved["icuhub_enabled"],
        mcp_enabled=resolved["icuhub_mcp_enabled"],
        mcp_allow_writes=resolved["icuhub_mcp_allow_writes"],
        base_url=base_url,
        request_timeout_seconds=resolved["icuhub_timeout_seconds"],
        source_archive_max_bytes=resolved["icuhub_source_archive_max_bytes"],
        source_archive_max_uncompressed_bytes=resolved["icuhub_source_archive_max_uncompressed_bytes"],
        source_archive_max_members=resolved["icuhub_source_archive_max_members"],
        user_agent=resolved["user_agent"],
        verify_tls=resolved["icuhub_verify_tls"],
        ca_bundle=resolved["icuhub_ca_bundle"] or None,
        credential=SecretStr(credential) if credential else None,
        credential_configured=bool(credential),
        credential_source=source,
        configuration_sources=sources,
    )


def build_icuhub_http_client(
    settings: ICUHUBSettings,
    *,
    timeout: float | None = None,
) -> httpx.AsyncClient:
    """Build a guarded client with an exact allowance for the configured service."""

    verify: bool | str = settings.ca_bundle or settings.verify_tls
    return build_async_http_client(
        settings,
        verify=verify,
        timeout=timeout,
        allow_endpoints=endpoint_of(settings.base_url),
    )


class ICUHUBError(RuntimeError):
    """Sanitized RFC 9457 upstream error."""

    def __init__(
        self,
        status_code: int,
        *,
        problem_type: str = "about:blank",
        title: str = "ICUHUB request failed",
        detail: str | None = None,
    ) -> None:
        self.status_code = status_code
        self.problem_type = problem_type
        self.title = title
        self.detail = detail
        message = f"ICUHUB HTTP {status_code}: {title}"
        if detail:
            message = f"{message} -- {detail}"
        super().__init__(message)


class ICUHUBTransportError(RuntimeError):
    """Transport failure with request credentials and bodies excluded."""


@lru_cache(maxsize=128)
def _adapter(model: type[T] | Any) -> TypeAdapter[T]:
    return TypeAdapter(model)


def _segment(value: str) -> str:
    return quote(value, safe="")


def _model_payload(model: BaseModel) -> dict[str, Any]:
    payload = model.model_dump(mode="json", exclude_unset=True, exclude={"secrets", "value"})
    if isinstance(model, (ConnectionCreate, ConnectionUpdate)) and "secrets" in model.model_fields_set:
        secrets = model.secrets or {}
        payload["secrets"] = {key: value.get_secret_value() for key, value in secrets.items()}
    if hasattr(model, "value") and "value" in model.model_fields_set:
        value = getattr(model, "value")
        payload["value"] = value.get_secret_value() if isinstance(value, SecretStr) else value
    return payload


def _archive_file_name(headers: httpx.Headers) -> tuple[str, str]:
    content_type = headers.get("Content-Type", "application/octet-stream").split(";", 1)[0].strip().lower()
    if content_type not in _ARCHIVE_CONTENT_TYPES:
        raise ValueError("ICUHUB source archive returned an unsupported Content-Type")

    disposition = Message()
    disposition["content-disposition"] = headers.get("Content-Disposition", "")
    file_name = disposition.get_filename()
    if file_name:
        file_name = file_name.replace("\\", "/").rsplit("/", 1)[-1].strip()
    if not file_name or file_name in {".", ".."}:
        file_name = {
            "application/zip": "source.zip",
            "application/gzip": "source.tar.gz",
            "application/x-gzip": "source.tar.gz",
            "application/x-tar": "source.tar",
        }.get(content_type, "")
    if not is_supported_source_archive(file_name):
        raise ValueError("ICUHUB source archive filename has an unsupported extension")

    lower_name = file_name.lower()
    if content_type == "application/zip" and not lower_name.endswith(".zip"):
        raise ValueError("ICUHUB ZIP response has a non-ZIP filename")
    if content_type in {"application/gzip", "application/x-gzip"} and not lower_name.endswith((".tar.gz", ".tgz")):
        raise ValueError("ICUHUB gzip response has a non-tar filename")
    if content_type == "application/x-tar" and not lower_name.endswith(".tar"):
        raise ValueError("ICUHUB tar response has a non-tar filename")
    return file_name, content_type


class ICUHUBClient:
    """Explicit typed methods for every current ICUHUB REST operation."""

    def __init__(
        self,
        settings: ICUHUBSettings,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.settings = settings
        if transport is None:
            self._client = build_icuhub_http_client(settings)
        else:
            self._client = httpx.AsyncClient(
                transport=transport,
                timeout=settings.request_timeout_seconds,
                headers={"User-Agent": settings.user_agent},
                follow_redirects=True,
            )

    async def __aenter__(self) -> ICUHUBClient:
        return self

    async def __aexit__(self, *_: object) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        await self._client.aclose()

    def _headers(self, *, authenticate: bool = True) -> dict[str, str]:
        headers = {"Accept": "application/json, application/problem+json"}
        if authenticate and self.settings.credential is not None:
            headers["Authorization"] = f"Bearer {self.settings.credential.get_secret_value()}"
        return headers

    def _sanitize(self, value: str) -> str:
        if self.settings.credential is not None:
            value = value.replace(self.settings.credential.get_secret_value(), "[redacted]")
        return value

    async def _raise_archive_error(self, response: httpx.Response) -> None:
        body = bytearray()
        async for chunk in response.aiter_bytes():
            remaining = _MAX_ARCHIVE_ERROR_BYTES - len(body)
            if remaining <= 0:
                break
            body.extend(chunk[:remaining])
        try:
            problem = json.loads(bytes(body))
        except (UnicodeDecodeError, ValueError):
            problem = {}
        detail = problem.get("detail") if isinstance(problem, dict) else None
        raise ICUHUBError(
            response.status_code,
            problem_type=str(problem.get("type", "about:blank")) if isinstance(problem, dict) else "about:blank",
            title=str(problem.get("title", response.reason_phrase)) if isinstance(problem, dict) else response.reason_phrase,
            detail=self._sanitize(str(detail)) if detail is not None else None,
        )

    @staticmethod
    def _invalid_archive_response(response: httpx.Response, detail: str) -> ICUHUBError:
        return ICUHUBError(
            response.status_code,
            title="Invalid ICUHUB source archive response",
            detail=detail,
        )

    async def _request(
        self,
        method: str,
        path: str,
        response_model: type[T] | Any = None,
        *,
        params: dict[str, Any] | None = None,
        json: dict[str, Any] | None = None,
        content: bytes | None = None,
        headers: dict[str, str] | None = None,
        authenticate: bool = True,
    ) -> T:
        request_headers = self._headers(authenticate=authenticate)
        request_headers.update(headers or {})
        clean_params = {key: value for key, value in (params or {}).items() if value is not None}
        try:
            response = await self._client.request(
                method,
                f"{self.settings.base_url}{path}",
                params=clean_params or None,
                json=json,
                content=content,
                headers=request_headers,
            )
        except httpx.HTTPError as exc:
            raise ICUHUBTransportError(
                f"ICUHUB {method} {path} transport failed: {type(exc).__name__}"
            ) from exc
        if not response.is_success:
            try:
                problem = response.json()
            except ValueError:
                problem = {}
            detail = problem.get("detail") if isinstance(problem, dict) else None
            raise ICUHUBError(
                response.status_code,
                problem_type=str(problem.get("type", "about:blank")) if isinstance(problem, dict) else "about:blank",
                title=str(problem.get("title", response.reason_phrase)) if isinstance(problem, dict) else response.reason_phrase,
                detail=self._sanitize(str(detail)) if detail is not None else None,
            )
        if response_model is None or response.status_code == 204:
            return None  # type: ignore[return-value]
        try:
            payload = response.json()
            return _adapter(response_model).validate_python(payload)
        except ValueError as exc:
            raise ICUHUBError(response.status_code, title="Invalid ICUHUB response") from exc

    async def list_connections(self) -> list[Connection]:
        return await self._request("GET", "/v1/connections", list[Connection])

    async def create_connection(self, body: ConnectionCreate) -> Connection:
        return await self._request("POST", "/v1/connections", Connection, json=_model_payload(body))

    async def get_connection(self, connection_id: str) -> Connection:
        return await self._request("GET", f"/v1/connections/{_segment(connection_id)}", Connection)

    async def update_connection(self, connection_id: str, body: ConnectionUpdate) -> Connection:
        return await self._request("PATCH", f"/v1/connections/{_segment(connection_id)}", Connection, json=_model_payload(body))

    async def delete_connection(self, connection_id: str, *, force: bool = False) -> None:
        await self._request("DELETE", f"/v1/connections/{_segment(connection_id)}", params={"force": force} if force else None)

    async def rotate_connection_secret(self, connection_id: str, field: str, value: SecretStr | str) -> None:
        secret = value if isinstance(value, SecretStr) else SecretStr(value)
        await self._request("PUT", f"/v1/connections/{_segment(connection_id)}/secrets/{_segment(field)}", json={"value": secret.get_secret_value()})

    async def replace_connection_credential(self, connection_id: str, value: SecretStr | str) -> None:
        secret = value if isinstance(value, SecretStr) else SecretStr(value)
        await self._request("PUT", f"/v1/connections/{_segment(connection_id)}/credential", json={"value": secret.get_secret_value()})

    async def check_connection_health(self, connection_id: str) -> dict[str, Any]:
        return await self._request("POST", f"/v1/connections/{_segment(connection_id)}/health", dict[str, Any])

    async def list_connection_operations(self, connection_id: str) -> list[OperationDescriptor]:
        return await self._request("GET", f"/v1/connections/{_segment(connection_id)}/operations", list[OperationDescriptor])

    async def dispatch_operation(
        self,
        connection_id: str,
        name: str,
        *,
        args: dict[str, Any] | None = None,
        correlation_id: str,
        idempotency_key: str | None = None,
        mode: Literal["live", "replay"] = "live",
    ) -> dict[str, Any]:
        if not correlation_id.strip():
            raise ValueError("correlation_id is required")
        headers = {"X-Correlation-Id": correlation_id}
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key
        if mode == "replay":
            headers["X-ICUHUB-Mode"] = "replay"
        return await self._request("POST", f"/v1/connections/{_segment(connection_id)}/operations/{_segment(name)}", dict[str, Any], json={"args": args or {}}, headers=headers)

    async def trigger_sync(self, connection_id: str, body: SyncRequest) -> SyncAccepted:
        return await self._request("POST", f"/v1/connections/{_segment(connection_id)}/sync", SyncAccepted, json=_model_payload(body))

    async def upload_report(self, connection_id: str, *, importer: str, filename: str = "report.bin", content: bytes) -> ImportAccepted:
        if not content:
            raise ValueError("report content must not be empty")
        if len(content) > _MAX_REPORT_BYTES:
            raise ValueError("report content exceeds ICUHUB's 64 MiB limit")
        return await self._request("POST", f"/v1/connections/{_segment(connection_id)}/reports", ImportAccepted, params={"importer": importer, "filename": filename}, content=content, headers={"Content-Type": "application/octet-stream"})

    async def download_source_archive(
        self,
        connection_id: str,
        body: SourceArchiveRequest,
        *,
        destination_dir: Path,
    ) -> SourceArchiveResponse:
        """Stream one source archive to disk without buffering it in memory."""
        destination_dir = Path(destination_dir)
        destination_dir.mkdir(parents=True, exist_ok=True)
        max_bytes = self.settings.source_archive_max_bytes
        descriptor = _segment(connection_id)
        request_headers = self._headers()
        request_headers["Accept"] = "application/zip, application/gzip, application/x-tar, application/octet-stream"
        fd, temporary_name = tempfile.mkstemp(
            prefix=".icuhub-source-",
            suffix=".partial",
            dir=destination_dir,
        )
        temporary_path = Path(temporary_name)
        try:
            with os.fdopen(fd, "wb") as output:
                async with self._client.stream(
                    "POST",
                    f"{self.settings.base_url}/v1/connections/{descriptor}/source-archive",
                    json=_model_payload(body),
                    headers=request_headers,
                ) as response:
                    if not response.is_success:
                        await self._raise_archive_error(response)
                    try:
                        file_name, content_type = _archive_file_name(response.headers)
                        resolved_ref = response.headers["X-ICUHUB-Resolved-Ref"].strip()
                        expected_sha256 = response.headers["X-ICUHUB-Sha256"].strip().lower()
                        repository = response.headers["X-ICUHUB-Repository"].strip()
                        if not resolved_ref or not repository:
                            raise ValueError("required source metadata is empty")
                        if len(expected_sha256) != 64 or any(c not in "0123456789abcdef" for c in expected_sha256):
                            raise ValueError("source SHA256 header is invalid")
                        content_length = response.headers.get("Content-Length")
                        if content_length is not None and int(content_length) > max_bytes:
                            raise self._invalid_archive_response(
                                response,
                                f"source archive exceeds the {max_bytes}-byte compressed limit",
                            )
                    except KeyError as exc:
                        raise self._invalid_archive_response(
                            response,
                            f"required metadata header {exc.args[0]} is missing",
                        ) from exc
                    except ValueError as exc:
                        raise self._invalid_archive_response(response, str(exc)) from exc

                    digest = hashlib.sha256()
                    size_bytes = 0
                    async for chunk in response.aiter_bytes(_ARCHIVE_CHUNK_BYTES):
                        size_bytes += len(chunk)
                        if size_bytes > max_bytes:
                            raise self._invalid_archive_response(
                                response,
                                f"source archive exceeds the {max_bytes}-byte compressed limit",
                            )
                        digest.update(chunk)
                        output.write(chunk)
                    if size_bytes == 0:
                        raise self._invalid_archive_response(response, "source archive is empty")
                    actual_sha256 = digest.hexdigest()
                    if actual_sha256 != expected_sha256:
                        raise self._invalid_archive_response(
                            response,
                            "source archive SHA256 does not match the ICUHUB metadata",
                        )

            archive_path = destination_dir / file_name
            try:
                result = SourceArchiveResponse(
                    archive_path=archive_path,
                    file_name=file_name,
                    content_type=content_type,
                    resolved_ref=resolved_ref,
                    sha256=actual_sha256,
                    repository=repository,
                    size_bytes=size_bytes,
                )
            except ValueError as exc:
                raise self._invalid_archive_response(
                    response, "source metadata failed validation",
                ) from exc
            os.replace(temporary_path, archive_path)
            return result
        except httpx.HTTPError as exc:
            raise ICUHUBTransportError(
                f"ICUHUB POST /v1/connections/{{connection_id}}/source-archive transport failed: {type(exc).__name__}"
            ) from exc
        finally:
            temporary_path.unlink(missing_ok=True)

    async def create_webhook(self, connection_id: str) -> WebhookEndpoint:
        return await self._request("POST", f"/v1/connections/{_segment(connection_id)}/webhooks", WebhookEndpoint)

    async def list_connectors(self) -> list[ConnectorDescriptor]:
        return await self._request("GET", "/v1/connectors", list[ConnectorDescriptor])

    async def get_action(self, action_id: str) -> ActionState:
        return await self._request("GET", f"/v1/actions/{_segment(action_id)}", ActionState)

    async def list_findings(self, *, connection_id: str | None = None, status: str | None = None, limit: int = 100) -> list[Finding]:
        return await self._request("GET", "/v1/findings", list[Finding], params={"connection_id": connection_id, "status": status, "limit": limit})

    async def export_case_evidence(self, case_id: str) -> EvidenceBundle:
        return await self._request("GET", f"/v1/cases/{_segment(case_id)}/evidence-export", EvidenceBundle)

    async def list_approvals(self, *, limit: int = 100) -> list[Approval]:
        return await self._request("GET", "/v1/approvals", list[Approval], params={"limit": limit})

    async def decide_approval(self, approval_id: str, body: ApprovalDecision) -> PolicyDecision:
        return await self._request("POST", f"/v1/approvals/{_segment(approval_id)}/decision", PolicyDecision, json=_model_payload(body))

    async def approve_approval(self, approval_id: str, *, reason: str | None = None, change_ref: str | None = None) -> PolicyDecision:
        return await self._request("POST", f"/v1/approvals/{_segment(approval_id)}/approve", PolicyDecision, json={"reason": reason, "change_ref": change_ref})

    async def reject_approval(self, approval_id: str, *, reason: str | None = None, change_ref: str | None = None) -> PolicyDecision:
        return await self._request("POST", f"/v1/approvals/{_segment(approval_id)}/reject", PolicyDecision, json={"reason": reason, "change_ref": change_ref})

    async def list_policy_rules(self) -> list[PolicyRule]:
        return await self._request("GET", "/v1/policy/rules", list[PolicyRule])

    async def create_policy_rule(self, body: PolicyRuleCreate) -> PolicyRule:
        return await self._request("POST", "/v1/policy/rules", PolicyRule, json=_model_payload(body))

    async def patch_policy_rule(self, rule_id: str, body: PolicyRulePatch) -> dict[str, Any]:
        return await self._request("PATCH", f"/v1/policy/rules/{_segment(rule_id)}", dict[str, Any], json=_model_payload(body))

    async def delete_policy_rule(self, rule_id: str) -> None:
        await self._request("DELETE", f"/v1/policy/rules/{_segment(rule_id)}")

    async def list_routes(self) -> list[TicketRoute]:
        return await self._request("GET", "/v1/routes", list[TicketRoute])

    async def create_route(self, body: RouteCreate) -> TicketRoute:
        return await self._request("POST", "/v1/routes", TicketRoute, json=_model_payload(body))

    async def patch_route(self, route_id: str, body: RoutePatch) -> TicketRoute:
        return await self._request("PATCH", f"/v1/routes/{_segment(route_id)}", TicketRoute, json=_model_payload(body))

    async def delete_route(self, route_id: str) -> None:
        await self._request("DELETE", f"/v1/routes/{_segment(route_id)}")

    async def list_audit(self, *, limit: int = 100, after_seq: int | None = None) -> list[AuditEntry]:
        return await self._request("GET", "/v1/audit", list[AuditEntry], params={"limit": limit, "after_seq": after_seq})

    async def verify_audit(self) -> AuditVerification:
        return await self._request("GET", "/v1/audit/verify", AuditVerification)

    async def rotate_webhook(self, endpoint_id: str) -> WebhookRotation:
        return await self._request("POST", f"/v1/webhooks/{_segment(endpoint_id)}/rotate", WebhookRotation)

    async def ingest_webhook(self, endpoint_id: str, *, content: bytes, headers: dict[str, str]) -> int:
        response = await self._client.post(f"{self.settings.base_url}/hooks/{_segment(endpoint_id)}", content=content, headers=headers)
        if not response.is_success:
            raise ICUHUBError(response.status_code, title="ICUHUB webhook rejected")
        return response.status_code

    async def health(self) -> HealthStatus:
        return await self._request("GET", "/healthz", HealthStatus, authenticate=False)

    async def readiness(self) -> HealthStatus:
        return await self._request("GET", "/readyz", HealthStatus, authenticate=False)

    async def get_openapi(self) -> dict[str, Any]:
        return await self._request("GET", "/openapi.json", dict[str, Any], authenticate=False)


ROUTE_COVERAGE: dict[str, str] = {
    "GET /v1/connections": "list_connections",
    "POST /v1/connections": "create_connection",
    "GET /v1/connections/{connection_id}": "get_connection",
    "PATCH /v1/connections/{connection_id}": "update_connection",
    "DELETE /v1/connections/{connection_id}": "delete_connection",
    "PUT /v1/connections/{connection_id}/secrets/{field}": "rotate_connection_secret",
    "PUT /v1/connections/{connection_id}/credential": "replace_connection_credential",
    "POST /v1/connections/{connection_id}/health": "check_connection_health",
    "GET /v1/connections/{connection_id}/operations": "list_connection_operations",
    "POST /v1/connections/{connection_id}/operations/{name}": "dispatch_operation",
    "POST /v1/connections/{connection_id}/sync": "trigger_sync",
    "POST /v1/connections/{connection_id}/reports": "upload_report",
    "POST /v1/connections/{connection_id}/source-archive": "download_source_archive",
    "POST /v1/connections/{connection_id}/webhooks": "create_webhook",
    "GET /v1/connectors": "list_connectors",
    "GET /v1/actions/{action_id}": "get_action",
    "GET /v1/findings": "list_findings",
    "GET /v1/cases/{case_id}/evidence-export": "export_case_evidence",
    "GET /v1/approvals": "list_approvals",
    "POST /v1/approvals/{approval_id}/decision": "decide_approval",
    "POST /v1/approvals/{approval_id}/approve": "approve_approval",
    "POST /v1/approvals/{approval_id}/reject": "reject_approval",
    "GET /v1/policy/rules": "list_policy_rules",
    "POST /v1/policy/rules": "create_policy_rule",
    "PATCH /v1/policy/rules/{rule_id}": "patch_policy_rule",
    "DELETE /v1/policy/rules/{rule_id}": "delete_policy_rule",
    "GET /v1/routes": "list_routes",
    "POST /v1/routes": "create_route",
    "PATCH /v1/routes/{route_id}": "patch_route",
    "DELETE /v1/routes/{route_id}": "delete_route",
    "GET /v1/audit": "list_audit",
    "GET /v1/audit/verify": "verify_audit",
    "POST /v1/webhooks/{endpoint_id}/rotate": "rotate_webhook",
    "POST /hooks/{endpoint_id}": "ingest_webhook",
    "GET /healthz": "health",
    "GET /readyz": "readiness",
    "GET /openapi.json": "get_openapi",
}
