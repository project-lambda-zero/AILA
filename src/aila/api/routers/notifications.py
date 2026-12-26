"""Notifications router for AILA REST API.

Provides per-user notification persistence with read/unread tracking.

Per RT-05 / D-32: user-scoped -- never returns other users' notifications (T-138-18).
Per req 44: system-produced alerts (user_id="__system__", written by cost.py
missing-pricing and budget_alert.py 80%/100%) are visible to every authenticated
user as read-only rows; mutations stay scoped to the row owner.
Per D-27: DataEnvelope response.
Per D-26: offset/limit pagination.
Per D-31: slowapi rate limiting.
"""
from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import func
from sqlmodel import or_, select

from aila.api.auth import AuthContext, require_user_or_api_key
from aila.api.limiter import limiter
from aila.api.schemas.endpoints import NotificationResponse, UnreadNotificationsResponse
from aila.api.schemas.envelope import DataEnvelope, PaginatedMeta
from aila.platform.contracts import utc_now
from aila.storage.database import async_session_scope
from aila.storage.db_models import NotificationRecord

__all__ = ["router"]

_log = logging.getLogger(__name__)

# System-produced alerts (cost.py missing-pricing, budget_alert.py 80%/100%)
# carry this user_id. They are visible to every authenticated user as read-only
# rows (req 44); real user rows stay scoped to their owner (T-138-18).
_SYSTEM_USER_ID = "__system__"

router = APIRouter(prefix="/notifications", tags=["notifications"], dependencies=[Depends(require_user_or_api_key)])


def _record_to_response(r: NotificationRecord) -> NotificationResponse:
    return NotificationResponse(
        id=r.id,
        user_id=r.user_id,
        title=r.title,
        body=r.body,
        category=r.category,
        source_module=r.source_module,
        source_entity_id=r.source_entity_id,
        is_read=r.is_read,
        created_at=r.created_at,
        read_at=r.read_at,
    )


@router.get(
    "",
    response_model=DataEnvelope[list[NotificationResponse]],
    summary="List notifications for current user",
)
@limiter.limit("120/minute")
async def list_notifications(
    request: Request,
    is_read: bool | None = None,
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[list[NotificationResponse]]:
    """List notifications visible to the current user: their own rows plus
    read-only __system__ alerts (req 44). Optionally filter by is_read state.
    """
    async with async_session_scope() as session:
        # #204: count + page in SQL. Previously loaded every matching row
        # into Python and sliced ``[offset:offset+limit]``.
        base_filter = [
            or_(
                NotificationRecord.user_id == auth.user_id,
                NotificationRecord.user_id == _SYSTEM_USER_ID,
            )
        ]
        if is_read is not None:
            base_filter.append(NotificationRecord.is_read == is_read)

        count_stmt = select(func.count(NotificationRecord.id)).where(*base_filter)
        total = int((await session.exec(count_stmt)).one())

        stmt = (
            select(NotificationRecord)
            .where(*base_filter)
            .order_by(NotificationRecord.created_at.desc())  # type: ignore[attr-defined]
            .offset(offset)
            .limit(limit)
        )
        page_rows = (await session.exec(stmt)).all()

    meta = PaginatedMeta(total=total, offset=offset, limit=limit).model_dump()
    return DataEnvelope(data=[_record_to_response(r) for r in page_rows], meta=meta)


@router.get(
    "/unread",
    response_model=DataEnvelope[UnreadNotificationsResponse],
    summary="Get unread notification count and latest 10 unread",
)
@limiter.limit("120/minute")
async def get_unread_notifications(
    request: Request,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[UnreadNotificationsResponse]:
    """Return unread count and the 10 most recent unread notifications.

    Per T-138-18: user rows are strictly scoped to auth.user_id. Per req 44:
    unread __system__ alerts are included so cost/budget warnings surface.
    """
    async with async_session_scope() as session:
        # #204: SQL count + LIMIT 10 instead of loading every unread row.
        unread_filter = [
            or_(
                NotificationRecord.user_id == auth.user_id,
                NotificationRecord.user_id == _SYSTEM_USER_ID,
            ),
            NotificationRecord.is_read.is_(False),
        ]
        count_stmt = select(func.count(NotificationRecord.id)).where(*unread_filter)
        unread_count = int((await session.exec(count_stmt)).one())

        latest_stmt = (
            select(NotificationRecord)
            .where(*unread_filter)
            .order_by(NotificationRecord.created_at.desc())  # type: ignore[attr-defined]
            .limit(10)
        )
        latest_10 = (await session.exec(latest_stmt)).all()

    return DataEnvelope(
        data=UnreadNotificationsResponse(
            unread_count=unread_count,
            items=[_record_to_response(r) for r in latest_10],
        ),
        meta={"unread_count": unread_count},
    )


@router.post(
    "/{notification_id}/read",
    response_model=DataEnvelope[NotificationResponse],
    summary="Mark a notification as read",
)
@limiter.limit("120/minute")
async def mark_notification_read(
    request: Request,
    notification_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[NotificationResponse]:
    """Mark a notification as read. Sets read_at timestamp.

    Per T-138-18: validates notification belongs to auth.user_id or is a __system__ alert.
    """
    async with async_session_scope() as session:
        record = await session.get(NotificationRecord, notification_id)
        if record is None or (record.user_id != auth.user_id and record.user_id != _SYSTEM_USER_ID):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Notification '{notification_id}' not found",
            )
        if not record.is_read:
            record.is_read = True
            record.read_at = utc_now()
            session.add(record)
            await session.commit()
            await session.refresh(record)

    return DataEnvelope(data=_record_to_response(record))


@router.post(
    "/read-all",
    response_model=DataEnvelope[dict[str, int]],
    summary="Mark all notifications as read",
)
@limiter.limit("30/minute")
async def mark_all_notifications_read(
    request: Request,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> DataEnvelope[dict[str, int]]:
    """Mark all unread notifications for the current user and visible system alerts as read."""
    now = utc_now()
    async with async_session_scope() as session:
        stmt = select(NotificationRecord).where(
            or_(
                NotificationRecord.user_id == auth.user_id,
                NotificationRecord.user_id == _SYSTEM_USER_ID,
            ),
            NotificationRecord.is_read == False,
        )
        unread = (await session.exec(stmt)).all()
        count = len(unread)
        for record in unread:
            record.is_read = True
            record.read_at = now
            session.add(record)
        if count > 0:
            await session.commit()

    return DataEnvelope(data={"marked_read": count}, meta={"user_id": auth.user_id})


@router.delete(
    "/{notification_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a notification",
)
@limiter.limit("60/minute")
async def delete_notification(
    request: Request,
    notification_id: str,
    auth: AuthContext = Depends(require_user_or_api_key),
) -> None:
    """Delete a notification. Per T-138-18: validates ownership before deletion."""
    async with async_session_scope() as session:
        record = await session.get(NotificationRecord, notification_id)
        if record is None or (record.user_id != auth.user_id and record.user_id != _SYSTEM_USER_ID):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Notification '{notification_id}' not found",
            )
        await session.delete(record)
        await session.commit()
