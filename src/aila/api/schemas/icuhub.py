"""Secret-minimized API schemas for personal ICUHUB account linking."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, SecretStr

__all__ = [
    "IcuHubBrowserTokenRequest",
    "IcuHubBrowserTokenResponse",
    "IcuHubConnectionView",
    "IcuHubDeploymentClientRequest",
    "IcuHubDeploymentClientView",
    "IcuHubLinkStartRequest",
    "IcuHubLinkStartResponse",
    "IcuHubLinkView",
]


class _ApiModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class IcuHubConnectionView(_ApiModel):
    id: str
    kind: str
    slug: str
    display_name: str
    status: str
    allowed_operations: list[str] | None
    manifest_version: str | None
    health_status: str | None
    last_health_at: datetime | None
    enrollment_status: str | None
    configured_secrets: list[str]
    last_synced_at: datetime


class IcuHubLinkView(_ApiModel):
    configured: bool
    service_url: str | None = None
    status: Literal[
        "not_configured",
        "unlinked",
        "active",
        "reauthorization_required",
        "revoked",
        "unavailable",
    ]
    account_label: str | None = None
    scopes: list[str] = Field(default_factory=list)
    grant_generation: int | None = None
    grant_id: str | None = Field(default=None, max_length=128)
    linked_at: datetime | None = None
    last_verified_at: datetime | None = None
    revoked_at: datetime | None = None
    status_reason: str | None = None
    connections: list[IcuHubConnectionView] = Field(default_factory=list)


class IcuHubLinkStartRequest(_ApiModel):
    authorization_mode: Literal["bootstrap", "full"] = "bootstrap"


class IcuHubLinkStartResponse(_ApiModel):
    authorization_url: str
    expires_at: datetime


class IcuHubBrowserTokenRequest(_ApiModel):
    scope: Literal["connections:read", "connections:manage", "operations:execute"]


class IcuHubBrowserTokenResponse(_ApiModel):
    access_token: str = Field(repr=False)
    token_type: Literal["Bearer"] = "Bearer"
    expires_at: datetime
    expires_in: int = Field(le=300)
    service_url: str
    scope: str


class IcuHubDeploymentClientRequest(_ApiModel):
    """Provision AILA's own confidential client, never a vendor credential."""

    base_url: str = Field(min_length=1, max_length=2048)
    client_id: str = Field(min_length=1, max_length=256)
    client_secret: SecretStr = Field(min_length=1, max_length=4096)
    callback_url: str = Field(min_length=1, max_length=2048)
    link_return_url: str = Field(min_length=1, max_length=2048)


class IcuHubDeploymentClientView(_ApiModel):
    configured: bool
    base_url: str
    client_id: str
    callback_url: str
    link_return_url: str
    credential_configured: bool
