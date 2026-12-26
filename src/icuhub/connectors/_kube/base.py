"""Behavior shared by the Kubernetes and OpenShift connectors.

Both speak the same resource API: discovery, list and watch, RBAC, and the audit webhook.
Edition-specific parts stay in each package: the target kind, the OpenShift resource groups,
and the stream and action sets. This module owns credential resolution, the API client, the
cluster health probe, the audit-webhook verifier, and the stable identity used for action plans.

A cluster uses at most one bearer source (``bearer_token``, ``bearer_token_file``,
``kubeconfig``, or ``in_cluster``). With no bearer source, ``client_cert`` and ``client_key``
carry the mTLS identity: the HTTP transport presents that certificate and no header is added.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import AsyncIterator
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path
from typing import Any, ClassVar, Literal

from icuhub.connectors._kube.client import KubeApiClient
from icuhub.connectors._kube.models import KubeConfig
from icuhub.kit import (
    AuthFailed,
    BearerToken,
    CapabilityHealth,
    ConfigError,
    Connector,
    HealthReport,
    MapContext,
    PermissionDenied,
    RateLimited,
    SharedToken,
    TargetRecord,
    TransientVendorError,
    VendorContractError,
)
from icuhub.kit.auth import AuthStrategy
from icuhub.kit.webhook import WebhookVerifier

__all__ = ["CLUSTER_CAPABILITY", "SERVICE_ACCOUNT_TOKEN_PATH", "ClientCertificateAuth", "KubeBase"]

CLUSTER_CAPABILITY = "ClusterOps"
SERVICE_ACCOUNT_TOKEN_PATH = "/var/run/secrets/kubernetes.io/serviceaccount/token"

_ProbeStatus = Literal["failing", "not_evaluated", "degraded"]


@dataclass(frozen=True)
class ClientCertificateAuth:
    """No Authorization header: the HTTP transport authenticates with the client certificate."""

    async def apply(self, request_headers: dict[str, str], method: str, url: str) -> None:
        return None

    async def refresh(self) -> bool:
        return False


class KubeBase(Connector):
    """Shared Kubernetes connector behavior. Subclasses supply ``target_kind``."""

    config: KubeConfig
    target_kind: ClassVar[str]

    # -- credentials -----------------------------------------------------

    async def build_auth(self) -> AuthStrategy:
        cfg = self.config
        if not cfg.base_url:
            raise ConfigError("Kubernetes base_url is required")
        sources = [
            cfg.bearer_token is not None,
            cfg.bearer_token_file is not None,
            cfg.kubeconfig is not None,
            cfg.in_cluster,
        ]
        if sum(sources) > 1:
            raise ConfigError("configure at most one bearer credential source")
        token = await self._bearer_token()
        if token is not None:
            return BearerToken(token)
        if cfg.client_cert is None or cfg.client_key is None:
            raise ConfigError("configure a bearer credential source or client_cert with client_key")
        return ClientCertificateAuth()

    async def _bearer_token(self) -> str | None:
        cfg = self.config
        if cfg.bearer_token is not None:
            raw = await self.ctx.secrets.resolve(cfg.bearer_token)
            return _non_empty(raw.decode("utf-8").strip(), "bearer_token")
        if cfg.bearer_token_file is not None:
            return await _read_token_file(cfg.bearer_token_file)
        if cfg.in_cluster:
            return await _read_token_file(SERVICE_ACCOUNT_TOKEN_PATH)
        if cfg.kubeconfig is not None:
            raw = await self.ctx.secrets.resolve(cfg.kubeconfig)
            return _kubeconfig_token(raw, cfg.kubeconfig_context)
        return None

    @cached_property
    def api(self) -> KubeApiClient:
        cfg = self.config
        return KubeApiClient(
            self.http,
            page_size=cfg.page_size,
            max_pages=cfg.max_pages,
            max_watch_events=cfg.max_watch_events,
        )

    def map_context(self) -> MapContext:
        return MapContext(
            connection_id=self.ctx.connection_id,
            tenant_id=self.ctx.tenant_id,
            connector_kind=self.kind,
            target=None,
            received_at=self.ctx.clock(),
        )

    # -- health and discovery --------------------------------------------

    async def check(self) -> HealthReport:
        try:
            version = await self.api.server_version()
            await self.api.discover()
        except AuthFailed as exc:
            return _cluster_report("failing", type(exc).__name__)
        except PermissionDenied as exc:
            # A 403 on discovery proves nothing about closure: the capability is not evaluable.
            return _cluster_report("not_evaluated", type(exc).__name__)
        except (RateLimited, TransientVendorError, VendorContractError) as exc:
            return _cluster_report("degraded", type(exc).__name__)
        git_version = version.data.get("gitVersion")
        return HealthReport(
            status="healthy",
            capabilities={CLUSTER_CAPABILITY: CapabilityHealth(status="healthy")},
            vendor_version=git_version if isinstance(git_version, str) else None,
        )

    async def discover(self) -> AsyncIterator[TargetRecord]:
        cfg = self.config
        yield TargetRecord(
            source_uid=cfg.cluster_name,
            kind=self.target_kind,
            display_name=cfg.cluster_name,
            attributes={"namespaces": list(cfg.namespaces)},
        )

    # -- webhooks and identity -------------------------------------------

    def webhook_verifier(self, secret: bytes) -> WebhookVerifier | None:
        """Bearer mode verifies the shared ``Authorization`` header; mTLS verifies at the TLS listener.

        The audit backend sends no HMAC signature and no delivery ID, so dedupe uses the
        ``auditID`` and stage carried in the body.
        """
        if self.config.audit_webhook_auth == "mtls":
            return None
        if not secret:
            raise ConfigError("Kubernetes audit webhook bearer token must not be empty")
        return SharedToken("authorization", f"Bearer {secret.decode('utf-8')}")

    def action_identity(self, action: str, route_key: str) -> str:
        """Idempotency key for an action: stable across retries of the same route and tenant."""
        material = f"{self.ctx.tenant_id}\x1f{action}\x1f{route_key}".encode()
        return hashlib.sha256(material).hexdigest()


def _cluster_report(status: _ProbeStatus, reason: str) -> HealthReport:
    return HealthReport(
        status=status,
        capabilities={CLUSTER_CAPABILITY: CapabilityHealth(status=status, reason=reason)},
    )


def _non_empty(value: str, field: str) -> str:
    if not value:
        raise ConfigError(f"Kubernetes {field} resolved to an empty token")
    return value


async def _read_token_file(path: str) -> str:
    try:
        raw = await asyncio.to_thread(Path(path).read_text, encoding="utf-8")
    except OSError as exc:
        raise ConfigError(f"cannot read Kubernetes token file {path!r}") from exc
    return _non_empty(raw.strip(), "token file")


def _kubeconfig_token(raw: bytes, context_name: str | None) -> str | None:
    """Return the bearer token of the selected context's user.

    Only JSON kubeconfigs are parsed: no YAML parser is declared in the project, so a YAML
    kubeconfig is rejected with ConfigError. A user that authenticates with an embedded
    client certificate yields None, and the caller then requires ``client_cert`` and ``client_key``.
    """
    try:
        doc: dict[str, Any] = json.loads(raw)
    except ValueError as exc:
        raise ConfigError("kubeconfig must be JSON; YAML kubeconfigs are not parsed") from exc
    selected = context_name or doc.get("current-context")
    contexts = {entry.get("name"): entry.get("context", {}) for entry in doc.get("contexts", [])}
    if selected not in contexts:
        raise ConfigError(f"kubeconfig context {selected!r} is not defined")
    user_name = contexts[selected].get("user")
    users = {entry.get("name"): entry.get("user", {}) for entry in doc.get("users", [])}
    if user_name not in users:
        raise ConfigError(f"kubeconfig user {user_name!r} is not defined")
    token = users[user_name].get("token")
    if token is None:
        return None
    if not isinstance(token, str):
        raise ConfigError("kubeconfig user token must be a string")
    return _non_empty(token.strip(), "kubeconfig token")
