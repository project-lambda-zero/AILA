"""Typed failures that distinguish permanent identity failures from transport faults."""

from __future__ import annotations

__all__ = [
    "IcuHubConfigurationError",
    "IcuHubDeploymentIdentityMismatchError",
    "IcuHubError",
    "IcuHubGrantInactiveError",
    "IcuHubGrantNotFoundError",
    "IcuHubGrantRequiredError",
    "IcuHubInvalidationError",
    "IcuHubPrincipalError",
    "IcuHubRequestError",
    "IcuHubUnavailableError",
]


class IcuHubError(RuntimeError):
    """Base class for safe ICUHUB integration failures."""


class IcuHubDeploymentIdentityMismatchError(IcuHubError):
    """The live deployment no longer matches the approved endpoint identity."""


class IcuHubConfigurationError(IcuHubError):
    """The AILA deployment client is missing or invalid."""


class IcuHubUnavailableError(IcuHubError):
    """A transient network, rate-limit, or upstream availability failure."""


class IcuHubRequestError(IcuHubError):
    """A permanent upstream rejection with an allowlisted safe error code."""

    def __init__(self, code: str, *, status_code: int | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.status_code = status_code


class IcuHubPrincipalError(IcuHubError):
    """Base class for permanent execution-principal resolution failures."""


class IcuHubGrantRequiredError(IcuHubPrincipalError):
    """No personal grant was selected or linked."""


class IcuHubGrantNotFoundError(IcuHubPrincipalError):
    """The requested grant is not an owned link for this user/team."""


class IcuHubGrantInactiveError(IcuHubPrincipalError):
    """The grant or its owning user/client is not currently active."""


class IcuHubInvalidationError(IcuHubError):
    """One or more dependent token/catalog/session invalidators failed."""
