"""Global search router for AILA REST API.

Provides GET /search?q=term: searches across systems, findings, sessions,
and module-registered entities.

Per BE-06 / D-28: reader+ role, parameterized ILIKE queries (T-138-15).
Per D-27: DataEnvelope response.
Per D-26: offset/limit pagination.
Per D-31: slowapi rate limiting (T-138-24).
"""
from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, Query, Request

from aila.api.auth import AuthContext, TeamContext, require_user_or_api_key
from aila.api.constants import ROLE_ADMIN
from aila.api.limiter import limiter
from aila.api.schemas.endpoints import SearchResult
from aila.api.schemas.envelope import DataEnvelope, PaginatedMeta
from aila.platform.mcp.instance_catalog import McpServerInstance
from aila.storage.database import async_session_scope
from aila.storage.db_models import (
    IcuHubConnectionMetadataRecord,
    ManagedSystemRecord,
    SessionRecord,
    UserRecord,
)

__all__ = ["router"]

_log = logging.getLogger(__name__)

router = APIRouter(prefix="/search", tags=["search"], dependencies=[Depends(require_user_or_api_key)])

_MAX_PER_TYPE = 50  # T-138-24: limit results per entity type


@router.get("", response_model=DataEnvelope[list[SearchResult]], summary="Global search across platform entities")
@limiter.limit("60/minute")
async def global_search(
    request: Request,
    q: str = Query(min_length=1, max_length=200, description="Search query"),
    entity_types: str | None = Query(default=None, description="Comma-separated entity types to filter"),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[list[SearchResult]]:
    """Search across systems, findings, sessions, and module entities.

    Per T-138-15: uses parameterized ILIKE queries -- never string concatenation.
    Per T-138-24: max 50 results per entity type before pagination slice.
    """
    requested_types: set[str] | None = None
    if entity_types:
        requested_types = {t.strip() for t in entity_types.split(",") if t.strip()}

    results: list[SearchResult] = []
    pattern = f"%{q}%"
    platform = getattr(request.app.state, "platform", None)

    # #36: bind the caller's TeamContext to the session so the do_orm_execute
    # listener filters plain selects on ManagedSystemRecord and LatestFindingRecord
    # (via module.latest_findings). Aggregates and belt-and-suspenders filters
    # below carry an explicit team predicate. A god-tier admin (team_id=None,
    # TEAM-06) bypasses filtering.
    async with async_session_scope(team_context=TeamContext.from_auth(auth)) as session:
        # Search systems by name or host (parameterized -- no SQL injection).
        # #36: explicit god-tier-aware team_id predicate in addition to the
        # session listener, in case the listener is not registered.
        if requested_types is None or "system" in requested_types:
            from sqlalchemy import or_
            from sqlmodel import select

            stmt = (
                select(ManagedSystemRecord)
                .where(
                    or_(
                        ManagedSystemRecord.name.ilike(pattern),  # type: ignore[attr-defined]
                        ManagedSystemRecord.host.ilike(pattern),  # type: ignore[attr-defined]
                        ManagedSystemRecord.description.ilike(pattern),  # type: ignore[attr-defined]
                    )
                )
                .limit(_MAX_PER_TYPE)
            )
            if auth.team_id is not None:
                stmt = stmt.where(ManagedSystemRecord.team_id == auth.team_id)
            rows = (await session.exec(stmt)).all()
            for row in rows:
                results.append(
                    SearchResult(
                        entity_type="system",
                        entity_id=str(row.id),
                        title=row.name,
                        snippet=f"Host: {row.host} -- {row.description}",
                    )
                )

        # Search sessions by title
        if requested_types is None or "session" in requested_types:
            from sqlmodel import select

            stmt = (
                select(SessionRecord)
                .where(SessionRecord.title.ilike(pattern))  # type: ignore[attr-defined]
                .where(SessionRecord.user_id == auth.user_id)
                .where(SessionRecord.team_id == auth.team_id)
                .limit(_MAX_PER_TYPE)
            )
            rows = (await session.exec(stmt)).all()
            for row in rows:
                results.append(
                    SearchResult(
                        entity_type="session",
                        entity_id=row.id,
                        title=row.title,
                        snippet=f"Session created {row.created_at.date()}",
                    )
                )

        if auth.role == ROLE_ADMIN and (requested_types is None or "user" in requested_types):
            from sqlalchemy import or_
            from sqlmodel import select

            stmt = (
                select(UserRecord)
                .where(
                    or_(
                        UserRecord.username.ilike(pattern),  # type: ignore[attr-defined]
                        UserRecord.email.ilike(pattern),  # type: ignore[attr-defined]
                    )
                )
                .limit(_MAX_PER_TYPE)
            )
            if auth.team_id is not None:
                stmt = stmt.where(UserRecord.team_id == auth.team_id)
            rows = (await session.exec(stmt)).all()
            for row in rows:
                results.append(SearchResult(
                    entity_type="user",
                    entity_id=row.id,
                    title=row.username,
                    snippet=f"Role: {row.role} -- Status: {'active' if row.is_active else 'disabled'}",
                ))

        if auth.is_platform_admin and (
            requested_types is None or "connector" in requested_types
        ):
            from sqlalchemy import or_
            from sqlmodel import select

            stmt = (
                select(McpServerInstance)
                .where(
                    or_(
                        McpServerInstance.name.ilike(pattern),  # type: ignore[attr-defined]
                        McpServerInstance.endpoint.ilike(pattern),  # type: ignore[attr-defined]
                    )
                )
                .limit(_MAX_PER_TYPE)
            )
            async with async_session_scope(
                team_context=TeamContext(team_id=None, is_admin=True)
            ) as connector_session:
                rows = (await connector_session.exec(stmt)).all()
            for row in rows:
                results.append(SearchResult(
                    entity_type="connector",
                    entity_id=row.id,
                    title=row.name,
                    snippet=f"Transport: {row.transport} -- Approval: {row.approval_state}",
                ))

        if requested_types is None or "connection" in requested_types:
            from sqlalchemy import or_
            from sqlmodel import select

            stmt = (
                select(IcuHubConnectionMetadataRecord)
                .where(IcuHubConnectionMetadataRecord.user_id == auth.user_id)
                .where(
                    or_(
                        IcuHubConnectionMetadataRecord.display_name.ilike(pattern),  # type: ignore[attr-defined]
                        IcuHubConnectionMetadataRecord.slug.ilike(pattern),  # type: ignore[attr-defined]
                        IcuHubConnectionMetadataRecord.kind.ilike(pattern),  # type: ignore[attr-defined]
                    )
                )
                .limit(_MAX_PER_TYPE)
            )
            rows = (await session.exec(stmt)).all()
            for row in rows:
                results.append(SearchResult(
                    entity_type="connection",
                    entity_id=row.connection_id,
                    title=row.display_name,
                    snippet=f"Kind: {row.kind} -- Status: {row.status}",
                ))

        # Search findings through every module that exposes a `latest_findings`
        # capability -- resolved via the module registry, never by name. #36: the
        # call runs on the team-scoped session opened above, so the do_orm_execute
        # listener filters the plain LatestFindingRecord select; a god-tier admin
        # session sees every team's rows (TEAM-06). Findings are returned only
        # here, so each finding appears once.
        if platform is not None and (
            requested_types is None or "finding" in requested_types or "module" in requested_types
        ):
            providers = platform.runtime.module_registry.all_with("latest_findings")
            for module in providers:
                try:
                    findings = await module.latest_findings(
                        session, search_term=q, limit=_MAX_PER_TYPE
                    )
                except (OSError, RuntimeError, ValueError, TypeError, KeyError, AttributeError):
                    _log.debug(
                        "latest_findings search via module %r failed",
                        module.module_id,
                        exc_info=True,
                    )
                    continue
                for finding in findings[:_MAX_PER_TYPE]:
                    title = str(
                        finding.get("cve_id")
                        or finding.get("package_name")
                        or ""
                    )
                    snippet = (
                        f"{finding.get('package_name', '')} on "
                        f"{finding.get('system_name', '')} -- "
                        f"{str(finding.get('criticality') or '').lower()}"
                    )
                    results.append(
                        SearchResult(
                            entity_type="finding",
                            entity_id=str(finding.get("id") or ""),
                            title=title,
                            snippet=snippet,
                            module_id=module.module_id,
                        )
                    )

        # Module-owned entities (malware targets, VR investigations, ...) resolve
        # through every module that exposes `search_entities`, on the same
        # team-scoped session. The module decides what matches; the router keeps
        # only the requested entity types and stamps `module_id`. `module` selects
        # every module-provided hit, as it does for findings above.
        needle = q.strip()
        if platform is not None and needle:
            for module in platform.runtime.module_registry.all_with("search_entities"):
                try:
                    hits = await module.search_entities(
                        session, needle, team_id=auth.team_id, limit=_MAX_PER_TYPE
                    )
                except (OSError, RuntimeError, ValueError, TypeError, KeyError, AttributeError):
                    _log.debug(
                        "search_entities via module %r failed",
                        module.module_id,
                        exc_info=True,
                    )
                    continue
                for hit in hits:
                    if (
                        requested_types is not None
                        and "module" not in requested_types
                        and hit.entity_type not in requested_types
                    ):
                        continue
                    results.append(
                        SearchResult(
                            entity_type=hit.entity_type,
                            entity_id=hit.entity_id,
                            title=hit.title,
                            snippet=hit.snippet,
                            module_id=module.module_id,
                        )
                    )

    total = len(results)
    page_results = results[offset : offset + limit]
    meta = PaginatedMeta(total=total, offset=offset, limit=limit).model_dump()
    return DataEnvelope(data=page_results, meta=meta)
