"""Caller-scoped universal operation catalog routes."""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status

from aila.api.auth import AuthContext, require_user_or_api_key
from aila.api.deps import get_platform
from aila.api.schemas.envelope import DataEnvelope
from aila.api.schemas.operations import OperationDescriptor, OperationSearchResult
from aila.platform.operations import (
    OperationAuthorizationError,
    OperationCatalogDriftError,
    OperationCatalogUnavailableError,
    OperationContext,
    OperationNotFoundError,
    OperationOrigin,
    OperationSemanticUnavailableError,
    OperationService,
    build_operation_service,
)
from aila.platform.runtime import AILAPlatform

__all__ = ["router"]

router = APIRouter(
    prefix="/operations",
    tags=["operations"],
    dependencies=[Depends(require_user_or_api_key)],
)


@router.get("", response_model=DataEnvelope[OperationSearchResult], summary="Discover operations")
async def list_operations(
    request: Request,
    query: str = Query(default="", max_length=500),
    module_id: str | None = Query(default=None),
    origin: OperationOrigin | None = Query(default=None),
    mode: Literal["lexical", "semantic", "hybrid"] = Query(default="lexical"),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[OperationSearchResult]:
    service = _service(request, get_platform(request))
    try:
        result = await service.search_page(
            query,
            context=_context(request, auth),
            module_id=module_id,
            origin=origin,
            mode=mode,
            limit=limit,
            offset=offset,
        )
    except OperationSemanticUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="semantic_unavailable",
        ) from exc
    return DataEnvelope(data=result)


@router.get(
    "/{operation_id:path}",
    response_model=DataEnvelope[OperationDescriptor],
    summary="Describe one operation",
)
async def describe_operation(
    operation_id: str,
    request: Request,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[OperationDescriptor]:
    service = _service(request, get_platform(request))
    try:
        descriptor = await service.describe(operation_id, context=_context(request, auth))
        return DataEnvelope(data=descriptor)
    except OperationNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Operation not found or excluded",
        ) from exc
    except OperationAuthorizationError as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Operation role requirement not satisfied",
        ) from exc
    except OperationCatalogDriftError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Operation schema or binding changed; retry discovery",
        ) from exc
    except OperationCatalogUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Operation authorization catalog is temporarily unavailable",
        ) from exc


def _service(request: Request, platform: AILAPlatform | None) -> OperationService:
    service = getattr(request.state, "operation_service", None)
    if not isinstance(service, OperationService):
        if platform is None:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Platform not initialized",
            )
        service = build_operation_service(platform, request.app)
        request.state.operation_service = service
    return service


def _context(request: Request, auth: AuthContext) -> OperationContext:
    auth_headers = {
        name: value
        for name, value in request.headers.items()
        if name.casefold() in {"authorization", "cookie", "x-csrf-token", "x-api-key"}
    }
    return OperationContext(
        user_id=auth.user_id,
        team_id=auth.team_id,
        role=auth.role,
        auth_type=auth.auth_type,
        is_platform_admin=auth.is_platform_admin,
        asgi_app=request.app,
        auth_headers=auth_headers,
        idempotency_key=request.headers.get("Idempotency-Key"),
    )
