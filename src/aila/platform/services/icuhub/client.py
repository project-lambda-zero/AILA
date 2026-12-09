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
from urllib.parse import quote, urlencode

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
    IcuHubConnectionMetadata,
    IcuHubDeploymentIdentity,
    IcuHubGrantMetadata,
    IcuHubIssuedToken,
    IcuHubLinkCompletion,
    IcuHubSourceArchive,
    normalize_deployment_identity,
)

__all__ = ["IcuHubClient"]

_LINK_SCOPES = "offline_access connections.read connections.manage operations.execute actions.execute"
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


class _TokenPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    access_token: str = Field(repr=False)
    token_type: str
    expires_in: int = Field(ge=1, le=300)
    expires_at: datetime | None = None
    scope: str
    grant_id: str
    sub: str


class _CodePayload(_TokenPayload):
    tenant_id: str
    connection_ids: list[str] = Field(default_factory=list)
    account_label: str | None = None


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
            raw = f"{settings.client_id}:{client_secret}".encode()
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
        state: str,
        nonce: str,
        code_challenge: str,
    ) -> IcuHubAuthorization:
        settings = await load_deployment_settings(self._registry)
        query = urlencode(
            {
                "response_type": "code",
                "client_id": settings.client_id,
                "redirect_uri": settings.callback_url,
                "scope": _LINK_SCOPES,
                "state": state,
                "nonce": nonce,
                "code_challenge": code_challenge,
                "code_challenge_method": "S256",
            }
        )
        return IcuHubAuthorization(
            authorization_url=settings.base_url + "/oauth/authorize?" + query,
            expires_at=datetime.now(UTC) + timedelta(minutes=10),
        )

    async def exchange_authorization_code(
        self, *, code: str, code_verifier: str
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
            },
        )
        payload = self._json(reply)
        if not isinstance(payload, dict) or "refresh_token" in payload or "id_token" in payload:
            raise IcuHubUnavailableError("ICUHUB returned an invalid account-link response")
        try:
            parsed = _CodePayload.model_validate(payload)
        except ValueError as exc:
            raise IcuHubUnavailableError("ICUHUB returned an invalid account-link response") from exc
        if parsed.token_type.lower() != "bearer":
            raise IcuHubUnavailableError("ICUHUB returned an unsupported token type")
        # The initial access token is deliberately discarded. Only the opaque
        # grant and nonsecret identity metadata cross the service boundary.
        return IcuHubLinkCompletion(
            grant_id=parsed.grant_id,
            icuhub_subject=parsed.sub,
            tenant_id=parsed.tenant_id,
            scopes=parsed.scope.split(),
            connection_ids=parsed.connection_ids,
            account_label=parsed.account_label,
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
            json_body={
                "grant_id": principal.grant_id,
                "audience": audience,
                "scope": normalized_scope,
            },
        )
        try:
            parsed = _TokenPayload.model_validate(self._json(reply))
        except ValueError as exc:
            raise IcuHubUnavailableError("ICUHUB returned an invalid token response") from exc
        if parsed.grant_id != principal.grant_id or parsed.sub != principal.icuhub_subject:
            raise IcuHubGrantInactiveError("Token response does not match the execution principal")
        if parsed.token_type.lower() != "bearer":
            raise IcuHubUnavailableError("ICUHUB returned an unsupported token type")
        try:
            returned_scope = self._normalize_scope(parsed.scope)
        except ValueError as exc:
            raise IcuHubUnavailableError("ICUHUB returned invalid token scopes") from exc
        if not set(returned_scope.split()).issubset(set(normalized_scope.split())):
            raise IcuHubUnavailableError("ICUHUB expanded the requested token scopes")
        expires_at = parsed.expires_at or datetime.now(UTC) + timedelta(
            seconds=parsed.expires_in
        )
        remaining = (expires_at - datetime.now(UTC)).total_seconds()
        if remaining < 1 or remaining > 300:
            raise IcuHubUnavailableError("ICUHUB returned an invalid token expiry")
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
        connections = payload.get("connections", [])
        if not isinstance(connections, list) or any(
            not isinstance(item, dict) for item in connections
        ):
            raise IcuHubUnavailableError("ICUHUB returned invalid grant connections")
        connection_ids = [item.get("connection_id") for item in connections]
        if any(not isinstance(value, str) or not value for value in connection_ids):
            raise IcuHubUnavailableError("ICUHUB returned invalid grant connections")
        scope = payload.get("scope")
        if not isinstance(scope, str):
            raise IcuHubUnavailableError("ICUHUB returned invalid grant scopes")
        try:
            return IcuHubGrantMetadata(
                grant_id=payload["grant_id"],
                icuhub_subject=payload["sub"],
                client_id=payload["client_id"],
                status=payload["status"],
                scopes=scope.split(),
                expires_at=payload.get("expires_at"),
                account_label=payload.get("account_label"),
                connection_ids=connection_ids,
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise IcuHubUnavailableError("ICUHUB returned invalid grant metadata") from exc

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
                manifest_version=payload.get("manifest_version"),
                health_status=payload.get("health_status"),
                last_health_at=payload.get("last_health_at"),
                enrollment_status=payload.get("enrollment_status"),
                configured_secrets=payload.get("configured_secrets", []),
                created_at=payload.get("created_at"),
                updated_at=payload.get("updated_at"),
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise IcuHubUnavailableError("ICUHUB returned invalid connection metadata") from exc

    async def list_connections(
        self, principal: IcuHubExecutionPrincipal
    ) -> list[IcuHubConnectionMetadata]:
        settings = await load_deployment_settings(self._registry)
        token = await self._issue_token(
            settings, principal, "icuhub-api", "connections.read"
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
            settings, principal, "icuhub-api", "operations.execute"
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
