"""Secret-safe AILA admin contracts for ICUHUB configuration and probes."""
from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from urllib.parse import urlparse

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

__all__ = [
    "ICUHUBMcpToolView",
    "ICUHUBMcpProbe",
    "ICUHUBProbeView",
    "ICUHUBRestProbe",
    "ICUHUBSettingsUpdate",
    "ICUHUBSettingsView",
]


class ICUHUBSettingsView(BaseModel):
    enabled: bool
    mcp_enabled: bool
    mcp_allow_writes: bool
    base_url: str
    request_timeout_seconds: float
    verify_tls: bool
    ca_bundle: str | None
    credential_configured: bool
    credential_source: str
    configuration_sources: dict[str, str]


class ICUHUBSettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool | None = None
    mcp_enabled: bool | None = None
    mcp_allow_writes: bool | None = None
    base_url: str | None = None
    request_timeout_seconds: float | None = Field(default=None, gt=0, le=600)
    verify_tls: bool | None = None
    ca_bundle: str | None = None
    credential: str | None = Field(default=None, max_length=16384)

    @model_validator(mode="after")
    def reject_null_non_secret_fields(self) -> ICUHUBSettingsUpdate:
        for name in (
            "enabled",
            "mcp_enabled",
            "mcp_allow_writes",
            "base_url",
            "request_timeout_seconds",
            "verify_tls",
        ):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError(f"{name} cannot be null; omit the field to preserve it")
        return self

    @field_validator("base_url")
    @classmethod
    def validate_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip().rstrip("/")
        parsed = urlparse(value)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            raise ValueError("base_url must be an absolute http(s) URL")
        if parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise ValueError("base_url cannot contain credentials, query, or fragment")
        return value


class ICUHUBRestProbe(BaseModel):
    status: Literal["ready", "disabled", "not_configured", "error"]
    http_status: int | None = None
    detail: str | None = None
    connector_count: int | None = None
    connection_count: int | None = None


class ICUHUBMcpProbe(BaseModel):
    status: Literal["ready", "disabled", "not_configured", "error"]
    tool_count: int | None = None
    detail: str | None = None


class ICUHUBProbeView(BaseModel):
    checked_at: datetime
    rest: ICUHUBRestProbe
    mcp: ICUHUBMcpProbe


class ICUHUBMcpToolView(BaseModel):
    name: str
    description: str = ""
    input_schema: dict[str, Any] = Field(default_factory=dict)
    annotations: dict[str, Any] = Field(default_factory=dict)
