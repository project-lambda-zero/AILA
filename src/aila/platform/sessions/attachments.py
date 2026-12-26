"""Owner-scoped staged attachment storage, binding, and bounded reads."""
from __future__ import annotations

import hashlib
import logging
import os
import re
import tempfile
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

from sqlalchemy import delete
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import col, select
from sqlmodel.ext.asyncio.session import AsyncSession

from aila.config import get_settings
from aila.platform.contracts import utc_now
from aila.platform.services.runtime import run_blocking_io
from aila.platform.tasks.sweeps import SweepPriority, register_periodic_sweep
from aila.storage.database import async_session_scope
from aila.storage.db_models import (
    SessionAttachmentChunkRecord,
    SessionAttachmentRecord,
    SessionRecord,
)

from .documents import (
    AttachmentLimits,
    DocumentError,
    DocumentLimitError,
    parse_document,
    safe_attachment_filename,
)

__all__ = [
    "AttachmentChunkPage",
    "AttachmentChunkView",
    "AttachmentNotFoundError",
    "AttachmentRawDownload",
    "AttachmentStateError",
    "SessionAttachmentService",
    "attachment_public_metadata",
    "attachment_storage_root",
    "bind_attachments",
    "sweep_expired_unbound_attachments",
]

_STORAGE_KEY = re.compile(r"^[0-9a-f]{2}/[0-9a-f]{32}\.bin$")
_MAX_ERROR_CHARS = 1000
_SWEEP_BATCH = 500
_log = logging.getLogger(__name__)


class AttachmentNotFoundError(LookupError):
    """The attachment does not exist in the caller's exact user/team scope."""


class AttachmentStateError(ValueError):
    """The attachment is expired, unfinished, failed, or bound elsewhere."""


@dataclass(frozen=True, slots=True)
class AttachmentChunkView:
    sequence: int
    content: str
    source_locator: dict[str, Any]


@dataclass(frozen=True, slots=True)
class AttachmentChunkPage:
    attachment_id: str
    chunks: tuple[AttachmentChunkView, ...]
    next_sequence: int
    has_more: bool


@dataclass(frozen=True, slots=True)
class AttachmentRawDownload:
    content: bytes
    filename: str
    media_type: str
    sha256: str


def _team_condition(model: type[Any], team_id: str | None):
    return col(model.team_id).is_(None) if team_id is None else model.team_id == team_id


def _aware(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value


def attachment_public_metadata(record: SessionAttachmentRecord) -> dict[str, Any]:
    """Project safe metadata; raw storage identity never leaves the service."""
    return {
        "attachment_id": record.id,
        "filename": record.filename,
        "media_type": record.media_type,
        "size_bytes": record.size_bytes,
        "sha256": record.sha256,
        "status": record.status,
        "chunk_count": int(record.metadata_json.get("chunk_count", 0)),
        "character_count": int(record.metadata_json.get("character_count", 0)),
        "error": record.error,
        "session_id": record.session_id,
        "message_id": record.message_id,
        "created_at": record.created_at,
        "expires_at": record.expires_at,
    }


def _require_unexpired(record: SessionAttachmentRecord) -> None:
    if (
        record.bound_at is None
        and record.message_id is None
        and record.expires_at is not None
        and _aware(record.expires_at) <= _aware(utc_now())
    ):
        raise AttachmentStateError("The unbound attachment has expired.")


def attachment_storage_root() -> Path:
    """Resolve the shared API/worker raw-object directory from real settings."""
    return get_settings().secret_keyring_path.parent.parent / "session-attachments"


class _RawAttachmentStore:
    def __init__(self, root: Path) -> None:
        if not root.is_absolute():
            raise ValueError("Session attachment storage root must be an absolute shared path.")
        self.root = root

    def _resolved_root(self) -> Path:
        self.root.mkdir(parents=True, exist_ok=True)
        root = self.root.resolve(strict=True)
        if not root.is_dir():
            raise ValueError("Session attachment storage root must be a directory.")
        return root

    def write(self, content: bytes) -> str:
        root = self._resolved_root()
        storage_key = f"{uuid4().hex[:2]}/{uuid4().hex}.bin"
        destination = root / storage_key
        destination.parent.mkdir(parents=True, exist_ok=True)
        resolved_parent = destination.parent.resolve(strict=True)
        if resolved_parent.parent != root:
            raise ValueError("Attachment storage path escapes its configured root.")
        descriptor, temporary_name = tempfile.mkstemp(dir=resolved_parent, prefix=".upload-", suffix=".tmp")
        temporary = Path(temporary_name)
        try:
            with os.fdopen(descriptor, "wb") as handle:
                handle.write(content)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, destination)
        finally:
            temporary.unlink(missing_ok=True)
        return storage_key

    def path(self, storage_key: str) -> Path:
        if not _STORAGE_KEY.fullmatch(storage_key):
            raise ValueError("Invalid attachment storage identity.")
        root = self._resolved_root()
        candidate = root / storage_key
        if candidate.is_symlink():
            raise ValueError("Attachment storage object must not be a symlink.")
        path = candidate.resolve(strict=True)
        if path.parent.parent != root or not path.is_file():
            raise ValueError("Attachment storage path escapes its configured root.")
        return path

    def delete(self, storage_key: str) -> None:
        try:
            path = self.path(storage_key)
        except FileNotFoundError:
            _log.info("Raw attachment is already absent during deletion")
            return
        path.unlink()


async def _owned_session(
    db: AsyncSession,
    session_id: str,
    user_id: str,
    team_id: str | None,
) -> SessionRecord:
    record = (
        await db.exec(
            select(SessionRecord)
            .where(SessionRecord.id == session_id, SessionRecord.user_id == user_id)
            .where(_team_condition(SessionRecord, team_id))
        )
    ).one_or_none()
    if record is None:
        raise AttachmentNotFoundError("Session attachment scope was not found.")
    return record


async def _owned_attachment(
    db: AsyncSession,
    attachment_id: str,
    user_id: str,
    team_id: str | None,
    *,
    for_update: bool = False,
) -> SessionAttachmentRecord:
    statement = (
        select(SessionAttachmentRecord)
        .where(SessionAttachmentRecord.id == attachment_id, SessionAttachmentRecord.user_id == user_id)
        .where(_team_condition(SessionAttachmentRecord, team_id))
    )
    if for_update:
        statement = statement.with_for_update()
    record = (await db.exec(statement)).one_or_none()
    if record is None:
        raise AttachmentNotFoundError("Attachment was not found in the caller's scope.")
    return record


async def bind_attachments(
    db: AsyncSession,
    *,
    attachment_ids: list[str],
    user_id: str,
    team_id: str | None,
    session_id: str,
    turn_id: str,
    message_id: str,
) -> list[SessionAttachmentRecord]:
    """Bind ready documents inside the caller's turn transaction.

    This function flushes but does not commit. The caller must commit the turn,
    rich message, binding, and event together.
    """
    if len(attachment_ids) > 16 or len(set(attachment_ids)) != len(attachment_ids):
        raise AttachmentStateError("A message can bind at most 16 distinct attachments.")
    await _owned_session(db, session_id, user_id, team_id)
    now = utc_now()
    bound: list[SessionAttachmentRecord] = []
    for attachment_id in attachment_ids:
        record = await _owned_attachment(db, attachment_id, user_id, team_id, for_update=True)
        if record.status != "ready":
            raise AttachmentStateError("Only successfully parsed attachments can be bound.")
        if record.expires_at is not None and _aware(record.expires_at) <= _aware(now):
            raise AttachmentStateError("The unbound attachment has expired.")
        if record.session_id is not None and record.session_id != session_id:
            raise AttachmentStateError("The attachment belongs to another session.")
        if record.message_id is not None and record.message_id != message_id:
            raise AttachmentStateError("The attachment is already bound to another message.")
        record.session_id = session_id
        record.turn_id = turn_id
        record.message_id = message_id
        record.bound_at = record.bound_at or now
        record.expires_at = None
        record.updated_at = now
        db.add(record)
        bound.append(record)
    await db.flush()
    return bound


class SessionAttachmentService:
    """Stage raw bytes atomically and persist only bounded extracted text."""

    def __init__(self, root: Path, *, limits: AttachmentLimits | None = None) -> None:
        self.limits = limits or AttachmentLimits()
        self._store = _RawAttachmentStore(root)

    async def stage(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        team_id: str | None,
        filename: str,
        media_type: str | None,
        content: bytes,
        session_id: str | None = None,
    ) -> SessionAttachmentRecord:
        """Persist a ready attachment or a durable failed parse, never fake success."""
        filename = safe_attachment_filename(filename)
        if len(content) > self.limits.max_file_bytes:
            raise DocumentLimitError("Attachment exceeds the configured byte cap.")
        if session_id is not None:
            await _owned_session(db, session_id, user_id, team_id)
        storage_key = await run_blocking_io(self._store.write, content)
        now = utc_now()
        record = SessionAttachmentRecord(
            user_id=user_id,
            team_id=team_id,
            session_id=session_id,
            filename=filename,
            media_type=(media_type or "application/octet-stream").split(";", 1)[0].lower(),
            size_bytes=len(content),
            sha256=hashlib.sha256(content).hexdigest(),
            storage_key=storage_key,
            status="parsing",
            metadata_json={},
            created_at=now,
            updated_at=now,
            expires_at=now + timedelta(hours=self.limits.unbound_ttl_hours),
        )
        try:
            db.add(record)
            await db.commit()
        except SQLAlchemyError:
            await db.rollback()
            await run_blocking_io(self._store.delete, storage_key)
            raise

        try:
            parsed = await run_blocking_io(
                parse_document,
                content,
                filename=filename,
                media_type=media_type,
                limits=self.limits,
            )
        except DocumentError as exc:
            await db.rollback()
            failed = await _owned_attachment(db, record.id, user_id, team_id, for_update=True)
            failed.status = "failed"
            failed.error = exc.message[:_MAX_ERROR_CHARS]
            failed.metadata_json = {"chunk_count": 0, "error_code": exc.code}
            failed.updated_at = utc_now()
            db.add(failed)
            await db.commit()
            raise

        await db.rollback()
        ready = await _owned_attachment(db, record.id, user_id, team_id, for_update=True)
        if ready.status != "parsing":
            raise AttachmentStateError("Attachment parse state changed unexpectedly.")
        ready.status = "ready"
        ready.media_type = parsed.media_type
        ready.metadata_json = parsed.metadata
        ready.error = None
        ready.updated_at = utc_now()
        db.add(ready)
        for sequence, chunk in enumerate(parsed.chunks, 1):
            db.add(SessionAttachmentChunkRecord(
                attachment_id=ready.id,
                user_id=user_id,
                team_id=team_id,
                sequence=sequence,
                content=chunk.content,
                source_locator=chunk.source_locator,
            ))
        await db.commit()
        await db.refresh(ready)
        return ready

    async def get(
        self,
        db: AsyncSession,
        *,
        attachment_id: str,
        user_id: str,
        team_id: str | None,
    ) -> SessionAttachmentRecord:
        record = await _owned_attachment(db, attachment_id, user_id, team_id)
        _require_unexpired(record)
        return record

    async def download_raw(
        self,
        db: AsyncSession,
        *,
        attachment_id: str,
        user_id: str,
        team_id: str | None,
    ) -> AttachmentRawDownload:
        """Read verified bytes for an attachment response, never inline active content.

        Routes must send these bytes with ``Content-Disposition: attachment``
        and ``X-Content-Type-Options: nosniff``.
        """
        record = await _owned_attachment(db, attachment_id, user_id, team_id)
        _require_unexpired(record)
        if record.status != "ready":
            raise AttachmentStateError("Only ready attachments can be downloaded.")

        def read_verified() -> bytes:
            path = self._store.path(record.storage_key)
            with path.open("rb") as handle:
                content = handle.read(self.limits.max_file_bytes + 1)
            if len(content) > self.limits.max_file_bytes or len(content) != record.size_bytes:
                raise AttachmentStateError("Stored attachment size does not match its durable identity.")
            if hashlib.sha256(content).hexdigest() != record.sha256:
                raise AttachmentStateError("Stored attachment digest does not match its durable identity.")
            return content

        content = await run_blocking_io(read_verified)
        return AttachmentRawDownload(content, record.filename, record.media_type, record.sha256)

    async def remove_unbound(
        self,
        db: AsyncSession,
        *,
        attachment_id: str,
        user_id: str,
        team_id: str | None,
    ) -> bool:
        """Delete raw bytes before the row, retaining identity across retryable failures."""
        try:
            record = await _owned_attachment(db, attachment_id, user_id, team_id, for_update=True)
        except AttachmentNotFoundError:
            return False
        if record.bound_at is not None or record.message_id is not None:
            raise AttachmentStateError("Bound message attachments cannot be removed independently.")
        storage_key = record.storage_key
        if record.status != "deleting":
            record.status = "deleting"
            record.updated_at = utc_now()
            db.add(record)
            await db.commit()
        try:
            await run_blocking_io(self._store.delete, storage_key)
        except (OSError, ValueError) as exc:
            # The deleting row and storage key remain durable so an operator or
            # maintenance retry can finish the same deletion after an I/O fault.
            raise AttachmentStateError("Raw attachment deletion failed; retry removal.") from exc
        try:
            record = await _owned_attachment(db, attachment_id, user_id, team_id, for_update=True)
        except AttachmentNotFoundError:
            return False
        if record.status != "deleting" or record.storage_key != storage_key:
            raise AttachmentStateError("Attachment deletion state changed unexpectedly.")
        await db.exec(
            delete(SessionAttachmentChunkRecord).where(
                SessionAttachmentChunkRecord.attachment_id == record.id
            )
        )
        await db.delete(record)
        await db.commit()
        return True

    async def read_chunks(
        self,
        db: AsyncSession,
        *,
        attachment_id: str,
        user_id: str,
        team_id: str | None,
        after_sequence: int = 0,
        limit: int = 4,
        max_chars: int | None = None,
    ) -> AttachmentChunkPage:
        """Read a bounded page without loading the complete extracted document."""
        record = await _owned_attachment(db, attachment_id, user_id, team_id)
        _require_unexpired(record)
        if record.status != "ready":
            raise AttachmentStateError("Only ready attachments have readable chunks.")
        if after_sequence < 0 or not 1 <= limit <= 16:
            raise ValueError("Chunk pagination requires after_sequence >= 0 and limit within 1..16.")
        char_cap = max_chars or self.limits.max_attachment_read_chars
        if not 1 <= char_cap <= self.limits.max_attachment_read_chars:
            raise ValueError("Requested chunk character cap exceeds the service bound.")
        rows = (
            await db.exec(
                select(SessionAttachmentChunkRecord)
                .where(
                    SessionAttachmentChunkRecord.attachment_id == record.id,
                    SessionAttachmentChunkRecord.user_id == user_id,
                    SessionAttachmentChunkRecord.sequence > after_sequence,
                )
                .where(_team_condition(SessionAttachmentChunkRecord, team_id))
                .order_by(col(SessionAttachmentChunkRecord.sequence))
                .limit(limit + 1)
            )
        ).all()
        chunks: list[AttachmentChunkView] = []
        total_chars = 0
        for row in rows[:limit]:
            if chunks and total_chars + len(row.content) > char_cap:
                break
            if len(row.content) > char_cap:
                raise AttachmentStateError("Stored attachment chunk exceeds the read bound.")
            chunks.append(AttachmentChunkView(row.sequence, row.content, row.source_locator))
            total_chars += len(row.content)
        consumed = len(chunks)
        has_more = len(rows) > consumed
        next_sequence = chunks[-1].sequence if chunks else after_sequence
        return AttachmentChunkPage(record.id, tuple(chunks), next_sequence, has_more)

    async def cleanup_metadata(
        self,
        db: AsyncSession,
        *,
        session_id: str,
        user_id: str,
        team_id: str | None,
    ) -> dict[str, Any]:
        """Return raw keys and cascade ids needed by transactional session deletion."""
        await _owned_session(db, session_id, user_id, team_id)
        records = (
            await db.exec(
                select(SessionAttachmentRecord)
                .where(SessionAttachmentRecord.session_id == session_id, SessionAttachmentRecord.user_id == user_id)
                .where(_team_condition(SessionAttachmentRecord, team_id))
            )
        ).all()
        return {
            "session_id": session_id,
            "attachment_ids": [record.id for record in records],
            "storage_keys": [record.storage_key for record in records],
            "chunk_counts": {
                record.id: int(record.metadata_json.get("chunk_count", 0)) for record in records
            },
        }

    async def delete_raw(self, storage_key: str) -> None:
        """Delete one raw object; missing objects are idempotent success."""
        await run_blocking_io(self._store.delete, storage_key)


async def sweep_expired_unbound_attachments() -> int:
    """Atomically claim, erase, and remove expired unbound attachments.

    A fresh ``deleting`` row is a short ownership lease. Other workers skip it,
    while a crash or I/O failure leaves the storage identity durable for a later
    retry. Raw bytes are always removed before the metadata row is committed as
    deleted.
    """
    store = _RawAttachmentStore(attachment_storage_root())
    retry_cutoff = utc_now() - timedelta(minutes=5)
    deleted = 0
    for _ in range(_SWEEP_BATCH):
        now = utc_now()
        async with async_session_scope() as db:
            candidate = (
                await db.exec(
                    select(SessionAttachmentRecord)
                    .where(
                        SessionAttachmentRecord.message_id.is_(None),
                        SessionAttachmentRecord.bound_at.is_(None),
                        (
                            (
                                (SessionAttachmentRecord.status != "deleting")
                                & (SessionAttachmentRecord.expires_at <= now)
                            )
                            | (
                                (SessionAttachmentRecord.status == "deleting")
                                & (SessionAttachmentRecord.updated_at <= retry_cutoff)
                            )
                        ),
                    )
                    .order_by(col(SessionAttachmentRecord.created_at))
                    .limit(1)
                    .with_for_update(skip_locked=True)
                )
            ).first()
            if candidate is None:
                break
            attachment_id = candidate.id
            storage_key = candidate.storage_key
            claimed_at = now
            candidate.status = "deleting"
            candidate.updated_at = claimed_at
            db.add(candidate)
            await db.commit()

        try:
            await run_blocking_io(store.delete, storage_key)
        except (OSError, ValueError):
            _log.warning(
                "Expired attachment raw deletion failed; retaining tombstone for retry: %s",
                attachment_id,
                exc_info=True,
            )
            continue

        async with async_session_scope() as db:
            claimed = (
                await db.exec(
                    select(SessionAttachmentRecord)
                    .where(SessionAttachmentRecord.id == attachment_id)
                    .with_for_update()
                )
            ).one_or_none()
            if claimed is None:
                deleted += 1
                continue
            if (
                claimed.status != "deleting"
                or claimed.storage_key != storage_key
                or _aware(claimed.updated_at) != _aware(claimed_at)
            ):
                raise AttachmentStateError("Claimed attachment deletion state changed unexpectedly.")
            await db.exec(
                delete(SessionAttachmentChunkRecord).where(
                    SessionAttachmentChunkRecord.attachment_id == attachment_id
                )
            )
            await db.delete(claimed)
            await db.commit()
            deleted += 1
    return deleted


register_periodic_sweep(
    "sessions.expired_unbound_attachments",
    sweep_expired_unbound_attachments,
    order=SweepPriority.DELIVERY,
)
