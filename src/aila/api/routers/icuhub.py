"""Real-user APIs for personal ICUHUB linking and browser token issuance."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from typing import Literal, NoReturn, cast

import jwt
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse, RedirectResponse
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import select

from aila.api.auth import AuthContext, TeamContext, require_user_or_api_key
from aila.api.constants import (
    JWT_ALGORITHM,
    JWT_TYP_USER_REFRESH,
    ROLE_ADMIN,
)
from aila.api.deps import get_config_registry
from aila.api.middleware.csrf import AILA_REFRESH_COOKIE
from aila.api.schemas.auth import TeamScope, TeamScopesResponse
from aila.api.schemas.envelope import DataEnvelope
from aila.api.schemas.icuhub import (
    IcuHubBrowserTokenRequest,
    IcuHubBrowserTokenResponse,
    IcuHubConnectionView,
    IcuHubDeploymentClientRequest,
    IcuHubDeploymentClientView,
    IcuHubLinkStartRequest,
    IcuHubLinkStartResponse,
    IcuHubLinkView,
)
from aila.config import get_settings
from aila.platform.services.icuhub import (
    IcuHubConfigurationError,
    IcuHubDeploymentSettings,
    IcuHubError,
    IcuHubGrantInactiveError,
    IcuHubGrantNotFoundError,
    IcuHubGrantRequiredError,
    IcuHubLinkService,
    IcuHubLinkSnapshot,
    IcuHubRequestError,
    IcuHubTokenBroker,
    IcuHubUnavailableError,
    load_deployment_settings,
    resolve_icuhub_principal,
)
from aila.platform.services.icuhub.links import ICUHUB_TRANSACTION_COOKIE
from aila.storage.database import async_session_scope
from aila.storage.db_models import (
    IcuHubConnectionMetadataRecord,
    RefreshTokenRecord,
    TeamMemberRecord,
    TeamRecord,
    UserRecord,
)
from aila.storage.secrets import SecretStore

__all__ = ["router"]

router = APIRouter(tags=["icuhub"])


def _link_service(request: Request) -> IcuHubLinkService:
    return IcuHubLinkService(config_registry=get_config_registry(request))


async def _real_user(auth: AuthContext = Depends(require_user_or_api_key)) -> UserRecord:
    if auth.auth_type != "user":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Personal ICUHUB links require a real user session",
        )
    async with async_session_scope(
        team_context=TeamContext(team_id=None, is_admin=True)
    ) as session:
        user = await session.get(UserRecord, auth.user_id)
    if (
        user is None
        or not user.is_active
        or user.role != auth.role
        or getattr(user, "team_id", None) != auth.home_team_id
    ):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User session is invalid")
    return user


@router.get("/me/team-scopes", response_model=DataEnvelope[TeamScopesResponse])
async def get_team_scopes(
    auth: AuthContext = Depends(require_user_or_api_key),
    user: UserRecord = Depends(_real_user),
) -> DataEnvelope[TeamScopesResponse]:
    """List exactly the resource teams this real user may select."""
    async with async_session_scope(
        team_context=TeamContext(team_id=None, is_admin=True)
    ) as session:
        if auth.is_platform_admin:
            rows = list(
                (
                    await session.exec(
                        select(TeamRecord)
                        .where(TeamRecord.deleted_at.is_(None))
                        .order_by(TeamRecord.name, TeamRecord.id)
                    )
                ).all()
            )
        else:
            memberships = list(
                (
                    await session.exec(
                        select(TeamMemberRecord).where(TeamMemberRecord.user_id == user.id)
                    )
                ).all()
            )
            team_ids = list(
                dict.fromkeys(
                    [auth.home_team_id, *(membership.team_id for membership in memberships)]
                )
            )
            rows = list(
                (
                    await session.exec(
                        select(TeamRecord).where(
                            TeamRecord.id.in_(team_ids),
                            TeamRecord.deleted_at.is_(None),
                        )
                    )
                ).all()
                if team_ids
                else []
            )
            rows.sort(
                key=lambda row: (
                    row.id != auth.home_team_id,
                    row.name.casefold(),
                    row.id,
                )
            )
    return DataEnvelope(
        data=TeamScopesResponse(
            home_team_id=auth.home_team_id,
            is_platform_admin=auth.is_platform_admin,
            teams=[TeamScope(id=row.id, name=row.name) for row in rows],
            can_switch_team=auth.is_platform_admin or len(rows) > 1,
        )
    )


async def _god_tier_user(user: UserRecord = Depends(_real_user)) -> UserRecord:
    if user.role != ROLE_ADMIN or getattr(user, "team_id", None) is not None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="God-tier admin required")
    return user


def _string_list(raw: str | None) -> list[str]:
    if raw is None:
        return []
    value = json.loads(raw)
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        raise ValueError("Stored ICUHUB metadata is not a string list")
    return value


def _connection_view(row: IcuHubConnectionMetadataRecord) -> IcuHubConnectionView:
    return IcuHubConnectionView(
        id=row.connection_id,
        kind=row.kind,
        slug=row.slug,
        display_name=row.display_name,
        status=row.status,
        allowed_operations=_string_list(row.allowed_operations_json)
        if row.allowed_operations_json is not None
        else None,
        manifest_version=row.manifest_version,
        health_status=row.health_status,
        last_health_at=row.last_health_at,
        enrollment_status=row.enrollment_status,
        configured_secrets=_string_list(row.configured_secrets_json),
        last_synced_at=row.last_synced_at,
    )


def _snapshot_view(
    snapshot: IcuHubLinkSnapshot, *, service_url: str | None = None
) -> IcuHubLinkView:
    link = snapshot.link
    link_status = cast(
        Literal[
            "not_configured",
            "unlinked",
            "active",
            "reauthorization_required",
            "revoked",
            "unavailable",
        ],
        ("unlinked" if snapshot.configured else "not_configured") if link is None else link.status,
    )
    return IcuHubLinkView(
        configured=snapshot.configured,
        service_url=service_url,
        status=link_status,
        account_label=link.account_label if link else None,
        scopes=_string_list(link.scopes_json) if link else [],
        grant_generation=link.grant_generation if link else None,
        grant_id=link.grant_id if link and link.status == "active" else None,
        linked_at=link.linked_at if link else None,
        last_verified_at=link.last_verified_at if link else None,
        revoked_at=link.revoked_at if link else None,
        status_reason=link.status_reason if link else None,
        connections=[_connection_view(row) for row in snapshot.connections],
    )


def _raise_safe(exc: IcuHubError) -> NoReturn:
    if isinstance(exc, IcuHubUnavailableError):
        raise HTTPException(status_code=503, detail="ICUHUB is unavailable") from exc
    if isinstance(exc, IcuHubConfigurationError):
        raise HTTPException(status_code=503, detail="ICUHUB is not configured") from exc
    if isinstance(exc, IcuHubGrantNotFoundError):
        raise HTTPException(status_code=404, detail="ICUHUB link not found") from exc
    if isinstance(exc, (IcuHubGrantInactiveError, IcuHubGrantRequiredError)):
        raise HTTPException(status_code=409, detail="ICUHUB reauthorization is required") from exc
    if isinstance(exc, IcuHubRequestError):
        raise HTTPException(
            status_code=exc.status_code or 400, detail=exc.code
        ) from exc
    raise HTTPException(status_code=502, detail="ICUHUB operation failed") from exc


@router.get("/me/integrations/icuhub", response_model=DataEnvelope[IcuHubLinkView])
async def get_link(
    user: UserRecord = Depends(_real_user),
    service: IcuHubLinkService = Depends(_link_service),
) -> DataEnvelope[IcuHubLinkView]:
    try:
        snapshot = await service.status(user)
        settings = await service.settings(require_configured=False)
    except IcuHubConfigurationError:
        return DataEnvelope(data=IcuHubLinkView(configured=False, status="unavailable"))
    except IcuHubError as exc:
        _raise_safe(exc)
    except ValueError as exc:
        raise HTTPException(status_code=500, detail="Invalid stored ICUHUB metadata") from exc
    return DataEnvelope(data=_snapshot_view(
        snapshot,
        service_url=settings.base_url if settings.configured else None,
    ))


@router.post(
    "/me/integrations/icuhub/link",
    response_model=DataEnvelope[IcuHubLinkStartResponse],
)
async def start_link(
    response: Response,
    body: IcuHubLinkStartRequest | None = None,
    user: UserRecord = Depends(_real_user),
    service: IcuHubLinkService = Depends(_link_service),
) -> DataEnvelope[IcuHubLinkStartResponse]:
    try:
        started = await service.start_link(
            user,
            authorization_mode=body.authorization_mode if body is not None else "bootstrap",
        )
    except IcuHubError as exc:
        _raise_safe(exc)
    response.set_cookie(
        key=started.cookie_name,
        value=started.cookie_value,
        max_age=600,
        httponly=True,
        secure=True,
        samesite="lax",
        path=started.cookie_path,
    )
    response.headers["Cache-Control"] = "no-store"
    return DataEnvelope(
        data=IcuHubLinkStartResponse(
            authorization_url=started.authorization_url,
            expires_at=started.expires_at,
        )
    )


async def _callback_user(request: Request) -> UserRecord:
    raw = request.cookies.get(AILA_REFRESH_COOKIE)
    if not raw:
        raise HTTPException(status_code=401, detail="A real user session is required")
    try:
        payload = jwt.decode(raw, get_settings().jwt_secret_key, algorithms=[JWT_ALGORITHM])
    except jwt.InvalidTokenError as exc:
        raise HTTPException(status_code=401, detail="A real user session is required") from exc
    if payload.get("typ") != JWT_TYP_USER_REFRESH or not payload.get("user_id"):
        raise HTTPException(status_code=401, detail="A real user session is required")
    user_id = payload["user_id"]
    token_hash = hashlib.sha256(raw.encode()).hexdigest()
    async with async_session_scope() as session:
        refresh = (
            await session.exec(
                select(RefreshTokenRecord).where(RefreshTokenRecord.token_hash == token_hash)
            )
        ).first()
        user = await session.get(UserRecord, user_id)
    if (
        refresh is None
        or refresh.revoked_at is not None
        or refresh.user_id != user_id
        or refresh.expires_at <= datetime.now(UTC)
        or user is None
        or not user.is_active
    ):
        raise HTTPException(status_code=401, detail="A real user session is required")
    return user


def _clear_transaction(response: Response, request: Request) -> None:
    response.delete_cookie(
        key=ICUHUB_TRANSACTION_COOKIE,
        path=request.url.path,
        httponly=True,
        secure=True,
        samesite="lax",
    )
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"


@router.get("/me/integrations/icuhub/callback", include_in_schema=False)
async def finish_link(
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    service: IcuHubLinkService = Depends(_link_service),
) -> Response:
    try:
        settings = await service.settings()
    except (IcuHubError, SQLAlchemyError, OSError):
        response = JSONResponse(status_code=503, content={"detail": "ICUHUB linking is unavailable"})
        _clear_transaction(response, request)
        return response
    try:
        user = await _callback_user(request)
    except HTTPException as exc:
        response = JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})
        _clear_transaction(response, request)
        return response
    except (SQLAlchemyError, OSError):
        response = JSONResponse(status_code=503, content={"detail": "ICUHUB linking is unavailable"})
        _clear_transaction(response, request)
        return response
    outcome = "link_failed"
    if error is not None and state:
        try:
            service.validate_link_state(
                user,
                state=state,
                cookie_value=request.cookies.get(ICUHUB_TRANSACTION_COOKIE, ""),
            )
        except (IcuHubError, ValueError):
            response = JSONResponse(status_code=400, content={"detail": "Invalid ICUHUB link state"})
            _clear_transaction(response, request)
            return response
    if error is None and code and state:
        try:
            await service.complete_link(
                user,
                state=state,
                code=code,
                cookie_value=request.cookies.get(ICUHUB_TRANSACTION_COOKIE, ""),
            )
            outcome = "linked"
        except (IcuHubError, SQLAlchemyError, OSError, ValueError):
            outcome = "link_failed"
    response = RedirectResponse(
        service.return_url(settings, outcome), status_code=status.HTTP_303_SEE_OTHER
    )
    _clear_transaction(response, request)
    return response


@router.post(
    "/me/integrations/icuhub/browser-token",
    response_model=DataEnvelope[IcuHubBrowserTokenResponse],
)
async def browser_token(
    body: IcuHubBrowserTokenRequest,
    response: Response,
    user: UserRecord = Depends(_real_user),
    service: IcuHubLinkService = Depends(_link_service),
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[IcuHubBrowserTokenResponse]:
    response.headers["Cache-Control"] = "no-store, private"
    response.headers["Pragma"] = "no-cache"
    principal = None
    try:
        principal = await resolve_icuhub_principal(user.id, team_id=auth.team_id)
        issued = await IcuHubTokenBroker(service.client).issue(
            principal, "icuhub-api", body.scope
        )
        identity = await service.client.deployment_identity()
    except IcuHubGrantInactiveError as exc:
        if principal is not None:
            await service.mark_grant_inactive(
                user, grant_id=principal.grant_id, reason=str(exc)
            )
        _raise_safe(exc)
    except IcuHubError as exc:
        _raise_safe(exc)
    return DataEnvelope(
        data=IcuHubBrowserTokenResponse(
            access_token=issued.access_token,
            expires_at=issued.expires_at,
            expires_in=issued.expires_in,
            service_url=identity.base_url,
            scope=issued.scope,
        )
    )


@router.post(
    "/me/integrations/icuhub/resync",
    response_model=DataEnvelope[IcuHubLinkView],
)
async def resync_link(
    user: UserRecord = Depends(_real_user),
    service: IcuHubLinkService = Depends(_link_service),
) -> DataEnvelope[IcuHubLinkView]:
    try:
        snapshot = await service.resync(user)
        settings = await service.settings(require_configured=False)
    except IcuHubError as exc:
        _raise_safe(exc)
    return DataEnvelope(data=_snapshot_view(
        snapshot,
        service_url=settings.base_url if settings.configured else None,
    ))


@router.delete("/me/integrations/icuhub/link", status_code=204)
async def revoke_link(
    user: UserRecord = Depends(_real_user),
    service: IcuHubLinkService = Depends(_link_service),
) -> Response:
    try:
        await service.revoke(user)
    except IcuHubError as exc:
        _raise_safe(exc)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


@router.get(
    "/admin/integrations/icuhub/client",
    response_model=DataEnvelope[IcuHubDeploymentClientView],
)
async def get_deployment_client(
    request: Request,
    admin: UserRecord = Depends(_god_tier_user),
) -> DataEnvelope[IcuHubDeploymentClientView]:
    del admin
    settings = await load_deployment_settings(
        get_config_registry(request), require_configured=False
    )
    return DataEnvelope(
        data=IcuHubDeploymentClientView(
            configured=settings.configured,
            base_url=settings.base_url,
            client_id=settings.client_id,
            callback_url=settings.callback_url,
            link_return_url=settings.link_return_url,
            credential_configured=bool(settings.client_secret_ref),
        )
    )


@router.put(
    "/admin/integrations/icuhub/client",
    response_model=DataEnvelope[IcuHubDeploymentClientView],
)
async def put_deployment_client(
    request: Request,
    body: IcuHubDeploymentClientRequest,
    admin: UserRecord = Depends(_god_tier_user),
) -> DataEnvelope[IcuHubDeploymentClientView]:
    del admin
    registry = get_config_registry(request)
    try:
        IcuHubDeploymentSettings(
            base_url=body.base_url,
            client_id=body.client_id,
            client_secret_ref="pending",
            callback_url=body.callback_url,
            link_return_url=body.link_return_url,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="Invalid ICUHUB deployment configuration") from exc
    await registry.register("icuhub", IcuHubDeploymentSettings)
    store = SecretStore()
    async with async_session_scope() as session:
        record = await store.stage_secret(
            session,
            scope="icuhub-deployment",
            secret_key="aila-client",
            plaintext=body.client_secret.get_secret_value(),
        )
        await session.commit()
    for key, value in {
        "base_url": body.base_url,
        "client_id": body.client_id,
        "client_secret_ref": record.id,
        "callback_url": body.callback_url,
        "link_return_url": body.link_return_url,
    }.items():
        await registry.set("icuhub", key, value)
    settings = await load_deployment_settings(
        get_config_registry(request), require_configured=False
    )
    return DataEnvelope(
        data=IcuHubDeploymentClientView(
            configured=settings.configured,
            base_url=settings.base_url,
            client_id=settings.client_id,
            callback_url=settings.callback_url,
            link_return_url=settings.link_return_url,
            credential_configured=True,
        )
    )
