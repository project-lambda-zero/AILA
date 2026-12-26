"""Personal grant validation for integration-capable automation schedules."""
from __future__ import annotations

from typing import TYPE_CHECKING

from aila.platform.automation.models import (
    ICUHUB_GRANT_INACTIVE_DISABLE_REASON,
    ICUHUB_GRANT_NOT_FOUND_DISABLE_REASON,
    ICUHUB_GRANT_REQUIRED_DISABLE_REASON,
    ICUHUB_PRINCIPAL_DISABLE_REASON,
)
from aila.platform.services.icuhub import (
    IcuHubGrantInactiveError,
    IcuHubGrantNotFoundError,
    IcuHubGrantRequiredError,
    IcuHubPrincipalError,
    resolve_icuhub_principal,
)

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from aila.platform.services.icuhub import IcuHubExecutionPrincipal

__all__ = [
    "permanent_grant_disable_reason",
    "require_schedule_principal",
]


async def require_schedule_principal(
    user_id: str,
    *,
    team_id: str | None,
    grant_id: str | None,
    session: AsyncSession | None = None,
) -> IcuHubExecutionPrincipal:
    """Resolve the creator's exact active grant without selecting a replacement."""
    if not grant_id:
        raise IcuHubGrantRequiredError(
            "Integration-capable schedules require an explicit ICUHUB grant"
        )
    return await resolve_icuhub_principal(
        user_id,
        team_id=team_id,
        grant_id=grant_id,
        session=session,
    )


def permanent_grant_disable_reason(exc: IcuHubPrincipalError) -> str:
    """Map permanent grant failures to stable operator-facing reason codes."""
    if isinstance(exc, IcuHubGrantRequiredError):
        return ICUHUB_GRANT_REQUIRED_DISABLE_REASON
    if isinstance(exc, IcuHubGrantNotFoundError):
        return ICUHUB_GRANT_NOT_FOUND_DISABLE_REASON
    if isinstance(exc, IcuHubGrantInactiveError):
        return ICUHUB_GRANT_INACTIVE_DISABLE_REASON
    return ICUHUB_PRINCIPAL_DISABLE_REASON
