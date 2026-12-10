"""Deployment-client configuration; only AILA's own credential uses SecretStore."""

from __future__ import annotations

from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, field_validator

from aila.storage.database import async_session_scope
from aila.storage.registry import ConfigRegistry
from aila.storage.secrets import SecretStore

from .errors import IcuHubConfigurationError

__all__ = [
    "ICUHUB_CONFIG_NAMESPACE",
    "IcuHubDeploymentSettings",
    "load_deployment_settings",
    "resolve_deployment_client_secret",
]

ICUHUB_CONFIG_NAMESPACE = "icuhub"


def _validate_http_url(value: str) -> str:
    value = value.strip().rstrip("/")
    if not value:
        return value
    parsed = urlsplit(value)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("ICUHUB URLs must be absolute HTTP(S) URLs")
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError("ICUHUB URLs cannot contain credentials, query strings, or fragments")
    if parsed.scheme != "https" and parsed.hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise ValueError("ICUHUB URLs require HTTPS outside loopback development")
    return value


class IcuHubDeploymentSettings(BaseModel):
    """Nonsecret ConfigRegistry fields for the single AILA deployment client."""

    model_config = ConfigDict(extra="forbid")

    base_url: str = ""
    client_id: str = ""
    client_secret_ref: str = ""
    callback_url: str = ""
    link_return_url: str = ""
    request_timeout_s: float = Field(default=15.0, gt=0, le=60)
    max_response_bytes: int = Field(default=4 * 1024 * 1024, ge=1024, le=16 * 1024 * 1024)
    max_archive_bytes: int = Field(default=128 * 1024 * 1024, ge=1024, le=512 * 1024 * 1024)

    @field_validator("base_url", "callback_url", "link_return_url")
    @classmethod
    def _valid_urls(cls, value: str) -> str:
        return _validate_http_url(value)

    @field_validator("client_id", "client_secret_ref")
    @classmethod
    def _bounded_identifier(cls, value: str) -> str:
        value = value.strip()
        if len(value) > 256:
            raise ValueError("ICUHUB deployment identifiers are limited to 256 characters")
        return value

    @property
    def configured(self) -> bool:
        return all(
            (self.base_url, self.client_id, self.client_secret_ref, self.callback_url, self.link_return_url)
        )

    @property
    def request_timeout_seconds(self) -> float:
        return self.request_timeout_s

    @property
    def user_agent(self) -> str:
        return "aila-icuhub-consumer"


async def load_deployment_settings(
    registry: ConfigRegistry | None = None,
    *,
    require_configured: bool = True,
) -> IcuHubDeploymentSettings:
    """Resolve nonsecret values through env -> DB -> schema defaults."""

    registry = registry or ConfigRegistry()
    values: dict[str, object] = {}
    for name, field in IcuHubDeploymentSettings.model_fields.items():
        default = field.default
        value = await registry.get(ICUHUB_CONFIG_NAMESPACE, name)
        values[name] = default if value is None else value
    try:
        settings = IcuHubDeploymentSettings.model_validate(values)
    except ValueError as exc:
        raise IcuHubConfigurationError("Invalid ICUHUB deployment configuration") from exc
    if require_configured and not settings.configured:
        raise IcuHubConfigurationError("ICUHUB deployment client is not configured")
    return settings


async def resolve_deployment_client_secret(
    settings: IcuHubDeploymentSettings,
    *,
    secret_store: SecretStore | None = None,
) -> str:
    """Resolve only the configured SecretRecord id; env/plaintext fallback is forbidden."""

    store = secret_store or SecretStore()
    async with async_session_scope() as session:
        value = await store.get_secret_by_id(session, settings.client_secret_ref)
    if not value:
        raise IcuHubConfigurationError("ICUHUB deployment client credential is unavailable")
    return value
