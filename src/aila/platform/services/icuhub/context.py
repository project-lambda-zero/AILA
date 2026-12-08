"""Request/task-local personal ICUHUB identity with explicit ownership checks."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from contextvars import ContextVar
from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from aila.storage.database import async_session_scope
from aila.storage.db_models import IcuHubAccountLinkRecord, UserRecord

from .errors import (
    IcuHubGrantInactiveError,
    IcuHubGrantNotFoundError,
    IcuHubGrantRequiredError,
)

__all__ = [
    "ICUHUB_EXECUTION_PRINCIPAL",
    "IcuHubExecutionPrincipal",
    "bind_icuhub_principal",
    "resolve_icuhub_principal",
]


@dataclass(frozen=True, slots=True)
class IcuHubExecutionPrincipal:
    """A personal opaque grant reference; this object never carries a token."""

    user_id: str
    team_id: str | None
    grant_id: str
    icuhub_subject: str


ICUHUB_EXECUTION_PRINCIPAL: ContextVar[IcuHubExecutionPrincipal | None] = ContextVar(
    "aila_icuhub_execution_principal", default=None
)


@asynccontextmanager
async def bind_icuhub_principal(
    principal: IcuHubExecutionPrincipal | None,
) -> AsyncGenerator[None, None]:
    """Bind exactly one principal for a request/turn and restore the parent scope."""

    token = ICUHUB_EXECUTION_PRINCIPAL.set(principal)
    try:
        yield
    finally:
        ICUHUB_EXECUTION_PRINCIPAL.reset(token)


async def activate_icuhub_owner(session: AsyncSession, user_id: str) -> None:
    """Set transaction-local RLS identity without a connection-pool GUC leak."""

    await session.execute(
        text("SELECT set_config('app.user_id', :user_id, true)"), {"user_id": user_id}
    )


@asynccontextmanager
async def _owned_session(session: AsyncSession | None) -> AsyncGenerator[AsyncSession, None]:
    if session is not None:
        yield session
    else:
        async with async_session_scope() as owned:
            yield owned


async def resolve_icuhub_principal(
    user_id: str,
    *,
    team_id: str | None = None,
    grant_id: str | None = None,
    session: AsyncSession | None = None,
) -> IcuHubExecutionPrincipal:
    """Resolve an active personal grant owned by this exact AILA user and team.

    An explicit grant is never replaced with the user's newer grant. API-key and
    system callers do not have a real ``user_id`` and therefore cannot resolve one.
    """

    if not user_id or user_id == "system":
        raise IcuHubGrantRequiredError("A real AILA user is required for ICUHUB")
    async with _owned_session(session) as db:
        await activate_icuhub_owner(db, user_id)
        user = await db.get(UserRecord, user_id)
        if user is None or not user.is_active:
            raise IcuHubGrantInactiveError("AILA user is inactive or unavailable")
        current_team = getattr(user, "team_id", None)
        if current_team != team_id:
            raise IcuHubGrantNotFoundError("ICUHUB grant is not owned by this user and team")
        stmt = select(IcuHubAccountLinkRecord).where(
            IcuHubAccountLinkRecord.user_id == user_id,
            IcuHubAccountLinkRecord.team_id == team_id
            if team_id is not None
            else IcuHubAccountLinkRecord.team_id.is_(None),
        )
        result = await db.execute(stmt)
        link = result.scalars().first()
        if link is None:
            if grant_id is not None:
                raise IcuHubGrantNotFoundError("ICUHUB grant is not owned by this user")
            raise IcuHubGrantRequiredError("No personal ICUHUB grant is linked")
        if grant_id is not None and link.grant_id != grant_id:
            raise IcuHubGrantNotFoundError("ICUHUB grant has been superseded or is not owned")
        if link.status != "active":
            raise IcuHubGrantInactiveError("ICUHUB grant is not active")
        return IcuHubExecutionPrincipal(
            user_id=user_id,
            team_id=current_team,
            grant_id=link.grant_id,
            icuhub_subject=link.icuhub_subject,
        )
