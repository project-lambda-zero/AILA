"""Secret-free, typed contracts for AILA's ICUHUB consumer integration."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

__all__ = [
    "IcuHubAudience",
    "IcuHubAuthorization",
    "IcuHubAuthorizationMode",
    "IcuHubConnectionMetadata",
    "IcuHubDeploymentIdentity",
    "IcuHubGrantMetadata",
    "IcuHubIssuedToken",
    "IcuHubLinkCompletion",
    "IcuHubSourceArchive",
    "normalize_deployment_identity",
]

IcuHubAudience = Literal["icuhub-api", "icuhub-mcp"]
IcuHubAuthorizationMode = Literal["bootstrap", "full"]


class _Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class IcuHubDeploymentIdentity(_Contract):
    """Nonsecret deployment identity safe for cache/session partitioning."""

    base_url: str
    client_id: str


def normalize_deployment_identity(
    identity: IcuHubDeploymentIdentity,
) -> IcuHubDeploymentIdentity:
    """Return the canonical nonsecret identity used by approval pins."""

    return IcuHubDeploymentIdentity(
        base_url=identity.base_url.strip().rstrip("/"),
        client_id=identity.client_id.strip(),
    )


class IcuHubAuthorization(_Contract):
    authorization_url: str
    expires_at: datetime


class IcuHubLinkCompletion(_Contract):
    """The durable part of an OAuth code exchange; tokens are deliberately absent."""

    grant_id: str = Field(min_length=1, max_length=128)
    icuhub_subject: str = Field(min_length=1, max_length=256)
    tenant_id: str = Field(min_length=1, max_length=128)
    scopes: list[str]
    connection_ids: list[str]
    account_label: str | None = Field(default=None, max_length=256)


class IcuHubIssuedToken(BaseModel):
    """An ephemeral token returned directly to one caller and never cached."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    access_token: str = Field(min_length=1, repr=False)
    expires_at: datetime
    expires_in: int = Field(ge=1, le=300)
    scope: str
    grant_id: str
    subject: str


class IcuHubConnectionMetadata(_Contract):
    """Allowlisted owner-scoped display metadata, never connection configuration."""

    connection_id: str
    kind: str
    slug: str
    display_name: str
    status: str
    allowed_operations: list[str] | None = None
    owner_user_id: str | None = None
    manifest_version: str | None = None
    health_status: str | None = None
    last_health_at: datetime | None = None
    enrollment_status: str | None = None
    configured_secrets: list[str] = Field(default_factory=list)
    created_at: datetime | None = None
    updated_at: datetime | None = None


class IcuHubGrantMetadata(_Contract):
    grant_id: str
    icuhub_subject: str
    client_id: str
    status: str
    scopes: list[str]
    expires_at: datetime | None = None
    account_label: str | None = None
    connection_ids: list[str] = Field(default_factory=list)


@dataclass(frozen=True, slots=True)
class IcuHubSourceArchive:
    """A bounded binary REST response; repr and logs never contain its bytes."""

    content: bytes = field(repr=False)
    resolved_ref: str
    sha256: str
    repository: str
