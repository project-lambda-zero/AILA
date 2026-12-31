"""Typed, bounded HTTP client for ICUHUB OAuth, grants, and owner-scoped REST."""

from __future__ import annotations

import base64
import hashlib
import io
import json
import re
import zipfile
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import quote, quote_plus, urlencode

import httpx
from pydantic import BaseModel, ConfigDict, Field

from aila.platform.services.http import build_async_http_client
from aila.platform.services.ssrf import endpoint_of
from aila.storage.registry import ConfigRegistry
from aila.storage.secrets import SecretStore

from .config import (
    IcuHubDeploymentSettings,
    load_deployment_settings,
    resolve_deployment_client_secret,
)
from .context import IcuHubExecutionPrincipal
from .errors import (
    IcuHubConfigurationError,
    IcuHubDeploymentIdentityMismatchError,
    IcuHubGrantInactiveError,
    IcuHubRequestError,
    IcuHubUnavailableError,
)
from .models import (
    IcuHubAudience,
    IcuHubAuthorization,
    IcuHubAuthorizationMode,
    IcuHubConnectionMetadata,
    IcuHubDeploymentIdentity,
    IcuHubGrantMetadata,
    IcuHubIssuedToken,
    IcuHubLinkCompletion,
    IcuHubSourceArchive,
    normalize_deployment_identity,
)

__all__ = ["IcuHubClient"]

_AUTHORIZATION_SCOPES = {
    "bootstrap": "offline_access connections:read connections:manage",
    "full": "offline_access connections:read connections:manage operations:execute actions:execute",
}
_SAFE_CODE = re.compile(r"^[a-z][a-z0-9_.-]{0,63}$")
_SCOPE = re.compile(r"^[a-z][a-z0-9_.:-]{0,63}$")


@dataclass(slots=True)
class _HTTPSettings:
    request_timeout_seconds: float
    user_agent: str


@dataclass(frozen=True, slots=True)
class _Reply:
    status: int
    headers: httpx.Headers
    content: bytes


class _GrantManifestPayload(BaseModel):
    model_config = ConfigDict(extra="allow")

    version: str = Field(min_length=1, max_length=128)


class _GrantHealthPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    last_health_at: datetime | None = None
    status: str | None = Field(default=None, max_length=64)
    capabilities: dict[str, Any] = Field(default_factory=dict)
    vendor_version: str | None = Field(default=None, max_length=256)


class _GrantConnectionPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    connection_id: str = Field(min_length=1, max_length=128)
    kind: str = Field(min_length=1, max_length=64)
    slug: str = Field(min_length=1, max_length=64)
    display_name: str = Field(min_length=1, max_length=200)
    status: str = Field(min_length=1, max_length=64)
    allowed_operations: list[str] | None = None
    manifest: _GrantManifestPayload
    health: _GrantHealthPayload | None = None


class _TokenPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    access_token: str = Field(min_length=1, repr=False)
    token_type: str
    expires_in: int = Field(ge=1, le=300)
    audience: IcuHubAudience
    grant_id: str = Field(min_length=1, max_length=128)
    sub: str = Field(min_length=1, max_length=256)
    tenant_id: str = Field(min_length=1, max_length=128)
    connection_ids: list[str] = Field(max_length=50)
    scope: str

    @property
    def selected_connections(self) -> tuple[str, ...]:
        connections = tuple(self.connection_ids)
        if len(set(connections)) != len(connections) or any(
            not value.strip() or value.strip() != value or len(value) > 128
            for value in connections
        ):
            raise ValueError("Invalid ICUHUB token connections")
        if not self.tenant_id.strip() or self.tenant_id.strip() != self.tenant_id:
            raise ValueError("Invalid ICUHUB token tenant")
        return connections


class IcuHubClient:
    """Single-deployment client with no global bearer or token cache."""

    def __init__(
        self,
        *,
        config_registry: ConfigRegistry | None = None,
        secret_store: SecretStore | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._registry = config_registry
        self._secret_store = secret_store
        self._transport = transport

    async def deployment_identity(self) -> IcuHubDeploymentIdentity:
        settings = await load_deployment_settings(self._registry)
        return IcuHubDeploymentIdentity(
            base_url=settings.base_url,
            client_id=settings.client_id,
        )

    def _http_client(self, settings: IcuHubDeploymentSettings) -> httpx.AsyncClient:
        if self._transport is not None:
            return httpx.AsyncClient(
                transport=self._transport,
                timeout=settings.request_timeout_s,
                follow_redirects=False,
                headers={"User-Agent": settings.user_agent},
            )
        return build_async_http_client(
            _HTTPSettings(
                request_timeout_seconds=settings.request_timeout_s,
                user_agent=settings.user_agent,
            ),
            allow_endpoints=endpoint_of(settings.base_url),
            follow_redirects=False,
        )

    async def _request(
        self,
        settings: IcuHubDeploymentSettings,
        method: str,
        path: str,
        *,
        client_secret: str | None = None,
        bearer: str | None = None,
        form: dict[str, str] | None = None,
        json_body: dict[str, Any] | None = None,
        max_bytes: int | None = None,
    ) -> _Reply:
        if (client_secret is None) == (bearer is None):
            raise ValueError("Exactly one ICUHUB authentication mechanism is required")
        headers = {
            "Accept": "application/json, application/zip",
            "Cache-Control": "no-store",
        }
        if client_secret is not None:
            encoded_client_id = quote_plus(settings.client_id, safe="")
            encoded_secret = quote_plus(client_secret, safe="")
            raw = f"{encoded_client_id}:{encoded_secret}".encode("ascii")
            headers["Authorization"] = "Basic " + base64.b64encode(raw).decode("ascii")
        else:
            headers["Authorization"] = "Bearer " + (bearer or "")
        if form is not None:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        limit = settings.max_response_bytes if max_bytes is None else max_bytes
        try:
            async with self._http_client(settings) as client:
                request = client.build_request(
                    method,
                    settings.base_url + path,
                    headers=headers,
                    data=form,
                    json=json_body,
                )
                response = await client.send(request, stream=True)
                chunks: list[bytes] = []
                size = 0
                async for chunk in response.aiter_bytes():
                    size += len(chunk)
                    if size > limit:
                        await response.aclose()
                        raise IcuHubRequestError("response_too_large", status_code=502)
                    chunks.append(chunk)
                reply = _Reply(response.status_code, response.headers, b"".join(chunks))
                await response.aclose()
        except IcuHubRequestError:
            raise
        except ValueError as exc:
            raise IcuHubConfigurationError("ICUHUB deployment endpoint is not allowed") from exc
        except (httpx.TimeoutException, httpx.NetworkError, OSError) as exc:
            raise IcuHubUnavailableError("ICUHUB is unavailable") from exc
        except httpx.HTTPError as exc:
            raise IcuHubUnavailableError("ICUHUB HTTP transport failed") from exc
        if reply.status == 429 or reply.status >= 500:
            raise IcuHubUnavailableError("ICUHUB is temporarily unavailable")
        if 300 <= reply.status < 400:
            raise IcuHubRequestError("redirect_rejected", status_code=reply.status)
        if reply.status >= 400:
            code = self._error_code(reply)
            if code.startswith("grant_") or code in {
                "invalid_grant",
                "token_expired",
                "connection_disabled",
            }:
                raise IcuHubGrantInactiveError(code)
            raise IcuHubRequestError(code, status_code=reply.status)
        if reply.status == 202:
            code = self._error_code(reply)
            raise IcuHubRequestError(
                code if code == "approval_required" else "request_rejected",
                status_code=202,
            )
        return reply

    @staticmethod
    def _error_code(reply: _Reply) -> str:
        try:
            payload = json.loads(reply.content[:65536])
        except (ValueError, UnicodeDecodeError):
            return "request_rejected"
        if not isinstance(payload, dict):
            return "request_rejected"
        for key in ("code", "error", "type"):
            value = payload.get(key)
            if isinstance(value, str):
                value = value.rsplit("/", 1)[-1].lower().replace("-", "_")
                if _SAFE_CODE.fullmatch(value):
                    return value
        return "request_rejected"

    @staticmethod
    def _json(reply: _Reply) -> Any:
        try:
            return json.loads(reply.content)
        except (ValueError, UnicodeDecodeError) as exc:
            raise IcuHubUnavailableError("ICUHUB returned invalid JSON") from exc

    @staticmethod
    def _normalize_scope(scope: str) -> str:
        parts = scope.split()
        if not parts or len(set(parts)) != len(parts) or any(not _SCOPE.fullmatch(p) for p in parts):
            raise ValueError("Invalid ICUHUB scope")
        return " ".join(parts)

    async def start_authorization(
        self,
        *,
        authorization_mode: IcuHubAuthorizationMode,
        state: str,
        nonce: str,
        code_challenge: str,
    ) -> IcuHubAuthorization:
        settings = await load_deployment_settings(self._registry)
        parameters = {
            "response_type": "code",
            "client_id": settings.client_id,
            "redirect_uri": settings.callback_url,
            "scope": _AUTHORIZATION_SCOPES[authorization_mode],
            "state": state,
            "nonce": nonce,
            "code_challenge": code_challenge,
            "code_challenge_method": "S256",
        }
        if authorization_mode == "bootstrap":
            parameters["authorization_mode"] = "bootstrap"
        query = urlencode(parameters)
        return IcuHubAuthorization(
            authorization_url=settings.base_url + "/oauth/authorize?" + query,
            expires_at=datetime.now(UTC) + timedelta(minutes=10),
        )

    async def exchange_authorization_code(
        self,
        *,
        authorization_mode: IcuHubAuthorizationMode,
        code: str,
        code_verifier: str,
    ) -> IcuHubLinkCompletion:
        settings = await load_deployment_settings(self._registry)
        secret = await resolve_deployment_client_secret(
            settings, secret_store=self._secret_store
        )
        reply = await self._request(
            settings,
            "POST",
            "/oauth/token",
            client_secret=secret,
            form={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": settings.callback_url,
                "code_verifier": code_verifier,
                "audience": "icuhub-api",
            },
        )
        payload = self._json(reply)
        if not isinstance(payload, dict) or "refresh_token" in payload or "id_token" in payload:
            raise IcuHubUnavailableError("ICUHUB returned an invalid account-link response")
        try:
            parsed = _TokenPayload.model_validate(payload)
            connections = parsed.selected_connections
            returned_scope = self._normalize_scope(parsed.scope)
        except ValueError as exc:
            raise IcuHubUnavailableError("ICUHUB returned an invalid account-link response") from exc
        expected_scope = _AUTHORIZATION_SCOPES[authorization_mode]
        if (
            parsed.audience != "icuhub-api"
            or set(returned_scope.split()) != set(expected_scope.split())
            or (authorization_mode == "bootstrap" and bool(connections))
        ):
            raise IcuHubUnavailableError("ICUHUB returned an incompatible account-link grant")
        if parsed.token_type.lower() != "bearer":
            raise IcuHubUnavailableError("ICUHUB returned an unsupported token type")
        # The initial access token is deliberately discarded. Only the opaque
        # grant and nonsecret identity metadata cross the service boundary.
        return IcuHubLinkCompletion(
            grant_id=parsed.grant_id,
            icuhub_subject=parsed.sub,
            tenant_id=parsed.tenant_id,
            scopes=returned_scope.split(),
            connection_ids=list(connections),
        )

    async def _issue_token(
        self,
        settings: IcuHubDeploymentSettings,
        principal: IcuHubExecutionPrincipal,
        audience: IcuHubAudience,
        scope: str,
    ) -> IcuHubIssuedToken:
        normalized_scope = self._normalize_scope(scope)
        secret = await resolve_deployment_client_secret(
            settings, secret_store=self._secret_store
        )
        reply = await self._request(
            settings,
            "POST",
            "/v1/consumer/token",
            client_secret=secret,
            form={
                "grant_id": principal.grant_id,
                "audience": audience,
                "scope": normalized_scope,
            },
        )
        try:
            parsed = _TokenPayload.model_validate(self._json(reply))
            connections = parsed.selected_connections
            returned_scope = self._normalize_scope(parsed.scope)
        except ValueError as exc:
            raise IcuHubUnavailableError("ICUHUB returned an invalid token response") from exc
        if parsed.grant_id != principal.grant_id or parsed.sub != principal.icuhub_subject:
            raise IcuHubGrantInactiveError("Token response does not match the execution principal")
        if parsed.audience != audience:
            raise IcuHubUnavailableError("ICUHUB returned a token for the wrong audience")
        if parsed.token_type.lower() != "bearer":
            raise IcuHubUnavailableError("ICUHUB returned an unsupported token type")
        requested_scopes = set(normalized_scope.split())
        if not set(returned_scope.split()).issubset(requested_scopes):
            raise IcuHubUnavailableError("ICUHUB expanded the requested token scopes")
        if requested_scopes.intersection({"operations:execute", "actions:execute"}) and not connections:
            raise IcuHubUnavailableError("ICUHUB returned an execution token without connections")
        expires_at = datetime.now(UTC) + timedelta(seconds=parsed.expires_in)
        return IcuHubIssuedToken(
            access_token=parsed.access_token,
            expires_at=expires_at,
            expires_in=parsed.expires_in,
            scope=parsed.scope,
            grant_id=parsed.grant_id,
            subject=parsed.sub,
        )

    async def issue_token(
        self,
        principal: IcuHubExecutionPrincipal,
        audience: IcuHubAudience,
        scope: str,
        *,
        expected_identity: IcuHubDeploymentIdentity | None = None,
    ) -> IcuHubIssuedToken:
        settings = await load_deployment_settings(self._registry)
        if expected_identity is not None:
            current_identity = normalize_deployment_identity(
                IcuHubDeploymentIdentity(
                    base_url=settings.base_url,
                    client_id=settings.client_id,
                ),
            )
            if current_identity != normalize_deployment_identity(expected_identity):
                raise IcuHubDeploymentIdentityMismatchError(
                    "ICUHUB deployment identity changed; request fresh approval",
                )
        return await self._issue_token(settings, principal, audience, scope)

    async def get_grant(self, grant_id: str) -> IcuHubGrantMetadata:
        settings = await load_deployment_settings(self._registry)
        secret = await resolve_deployment_client_secret(
            settings, secret_store=self._secret_store
        )
        reply = await self._request(
            settings,
            "GET",
            "/v1/consumer/grants/" + quote(grant_id, safe=""),
            client_secret=secret,
        )
        payload = self._json(reply)
        if not isinstance(payload, dict):
            raise IcuHubUnavailableError("ICUHUB returned invalid grant metadata")
        try:
            subject = payload["sub"]
            if not isinstance(subject, str) or not subject:
                raise ValueError("Invalid ICUHUB grant subject")
            raw_connections = payload.get("connections", [])
            if not isinstance(raw_connections, list):
                raise ValueError("Invalid ICUHUB grant connections")
            connections = [
                self._grant_connection(item, owner_user_id=subject)
                for item in raw_connections
            ]
            scope = payload["scope"]
            if not isinstance(scope, str):
                raise ValueError("Invalid ICUHUB grant scope")
            metadata = IcuHubGrantMetadata(
                grant_id=payload["grant_id"],
                icuhub_subject=subject,
                client_id=payload["client_id"],
                status=payload["status"],
                scopes=self._normalize_scope(scope).split(),
                expires_at=payload.get("expires_at"),
                account_label=payload.get("account_label"),
                connections=connections,
            )
            if metadata.grant_id != grant_id:
                raise ValueError("ICUHUB grant response identity mismatch")
            return metadata
        except (KeyError, TypeError, ValueError) as exc:
            raise IcuHubUnavailableError("ICUHUB returned invalid grant metadata") from exc

    @staticmethod
    def _grant_connection(
        payload: object, *, owner_user_id: str
    ) -> IcuHubConnectionMetadata:
        try:
            parsed = _GrantConnectionPayload.model_validate(payload)
        except (TypeError, ValueError) as exc:
            raise IcuHubUnavailableError("ICUHUB returned invalid grant connections") from exc
        health = parsed.health
        return IcuHubConnectionMetadata(
            connection_id=parsed.connection_id,
            kind=parsed.kind,
            slug=parsed.slug,
            display_name=parsed.display_name,
            status=parsed.status,
            allowed_operations=parsed.allowed_operations,
            owner_user_id=owner_user_id,
            manifest_version=parsed.manifest.version,
            health_status=health.status if health is not None else None,
            last_health_at=health.last_health_at if health is not None else None,
        )

    async def revoke_grant(self, grant_id: str) -> None:
        settings = await load_deployment_settings(self._registry)
        secret = await resolve_deployment_client_secret(
            settings, secret_store=self._secret_store
        )
        await self._request(
            settings,
            "DELETE",
            "/v1/consumer/grants/" + quote(grant_id, safe=""),
            client_secret=secret,
        )

    @staticmethod
    def _connection(payload: object) -> IcuHubConnectionMetadata:
        if not isinstance(payload, dict):
            raise IcuHubUnavailableError("ICUHUB returned invalid connection metadata")
        try:
            return IcuHubConnectionMetadata(
                connection_id=payload["id"],
                kind=payload["kind"],
                slug=payload["slug"],
                display_name=payload["display_name"],
                status=payload["status"],
                allowed_operations=payload.get("allowed_operations"),
                owner_user_id=payload.get("owner_user_id"),
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise IcuHubUnavailableError("ICUHUB returned invalid connection metadata") from exc

    async def list_connections(
        self, principal: IcuHubExecutionPrincipal
    ) -> list[IcuHubConnectionMetadata]:
        settings = await load_deployment_settings(self._registry)
        token = await self._issue_token(
            settings, principal, "icuhub-api", "connections:read"
        )
        reply = await self._request(
            settings,
            "GET",
            "/v1/connections",
            bearer=token.access_token,
        )
        payload = self._json(reply)
        if not isinstance(payload, list):
            raise IcuHubUnavailableError("ICUHUB returned invalid connection metadata")
        return [self._connection(item) for item in payload]

    async def source_archive(
        self,
        principal: IcuHubExecutionPrincipal,
        connection_id: str,
        *,
        repository: str | None = None,
        ref: str | None = None,
    ) -> IcuHubSourceArchive:
        settings = await load_deployment_settings(self._registry)
        token = await self._issue_token(
            settings, principal, "icuhub-api", "operations:execute"
        )
        body = {
            key: value
            for key, value in {"repository": repository, "ref": ref}.items()
            if value is not None
        }
        reply = await self._request(
            settings,
            "POST",
            "/v1/connections/" + quote(connection_id, safe="") + "/source-archive",
            bearer=token.access_token,
            json_body=body,
            max_bytes=settings.max_archive_bytes,
        )
        if reply.headers.get("content-type", "").split(";", 1)[0] != "application/zip":
            raise IcuHubUnavailableError("ICUHUB returned a non-ZIP source archive")
        if not zipfile.is_zipfile(io.BytesIO(reply.content)):
            raise IcuHubUnavailableError("ICUHUB returned an invalid source archive")
        resolved_ref = reply.headers.get("x-icuhub-resolved-ref", "")
        repository_name = reply.headers.get("x-icuhub-repository", "")
        digest = reply.headers.get("x-icuhub-sha256", "").lower()
        if not resolved_ref or not repository_name or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise IcuHubUnavailableError("ICUHUB omitted source archive metadata")
        if any(
            not value.isascii() or any(ord(char) < 32 or ord(char) == 127 for char in value)
            for value in (resolved_ref, repository_name)
        ):
            raise IcuHubUnavailableError("ICUHUB returned unsafe source archive metadata")
        if hashlib.sha256(reply.content).hexdigest() != digest:
            raise IcuHubUnavailableError("ICUHUB source archive digest mismatch")
        return IcuHubSourceArchive(
            content=reply.content,
            resolved_ref=resolved_ref,
            sha256=digest,
            repository=repository_name,
        )
