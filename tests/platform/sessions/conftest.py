"""Small SQLite fixtures for the platform session foundation services."""
from __future__ import annotations

from collections.abc import AsyncGenerator

import pytest_asyncio
from sqlalchemy import event
from sqlalchemy.ext.asyncio import create_async_engine
from sqlmodel import SQLModel
from sqlmodel.ext.asyncio.session import AsyncSession

from aila.platform.tasks.models import TaskRecord
from aila.storage.db_models import (
    SessionAttachmentChunkRecord,
    SessionAttachmentRecord,
    SessionMessageRecord,
    SessionOperationRecord,
    SessionQuestionRecord,
    SessionRecord,
    SessionTurnRecord,
)
from aila.storage.event_models import EventOutboxRecord, EventStreamRecord

_TABLES = [
    TaskRecord.__table__,
    SessionRecord.__table__,
    SessionTurnRecord.__table__,
    SessionMessageRecord.__table__,
    SessionOperationRecord.__table__,
    SessionQuestionRecord.__table__,
    SessionAttachmentRecord.__table__,
    SessionAttachmentChunkRecord.__table__,
    EventStreamRecord.__table__,
    EventOutboxRecord.__table__,
]


@pytest_asyncio.fixture
async def session_db() -> AsyncGenerator[AsyncSession, None]:
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")

    @event.listens_for(engine.sync_engine, "connect")
    def _enable_foreign_keys(dbapi_connection, _record) -> None:
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    async with engine.begin() as connection:
        await connection.run_sync(lambda sync: SQLModel.metadata.create_all(sync, tables=_TABLES))
    async with AsyncSession(engine, expire_on_commit=False) as session:
        yield session
    await engine.dispose()
