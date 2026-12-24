"""Round-trip and failure tests for bounded staged session documents."""
from __future__ import annotations

import io
import sys
import zipfile
from contextlib import asynccontextmanager
from datetime import timedelta
from pathlib import Path

import pytest
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

import aila.platform.sessions.documents as documents
from aila.config import get_settings
from aila.platform.contracts import utc_now
from aila.platform.sessions import (
    AttachmentLimits,
    AttachmentNotFoundError,
    AttachmentStateError,
    DocumentEmptyTextError,
    DocumentEncryptedError,
    DocumentLimitError,
    DocumentMalformedError,
    SessionAttachmentService,
    parse_document,
    submit_turn,
)
from aila.platform.sessions import attachments as attachment_module
from aila.storage.db_models import SessionAttachmentRecord, SessionMessageRecord, SessionRecord


async def _session(db: AsyncSession) -> None:
    db.add(SessionRecord(id="session-1", user_id="alice", team_id="team-a", title="Documents"))
    await db.commit()


@pytest.mark.asyncio
async def test_text_stage_bind_and_bounded_read(session_db: AsyncSession, tmp_path: Path) -> None:
    await _session(session_db)
    service = SessionAttachmentService(
        tmp_path / "raw",
        limits=AttachmentLimits(max_chunk_chars=12, max_chunks=20, max_total_chars=1000),
    )
    record = await service.stage(
        session_db,
        user_id="alice",
        team_id="team-a",
        filename="notes.md",
        media_type="text/markdown",
        content=b"first line\nsecond line\nthird line\n",
        session_id="session-1",
    )
    assert record.status == "ready"
    assert record.metadata_json["chunk_count"] >= 2
    page = await service.read_chunks(
        session_db,
        attachment_id=record.id,
        user_id="alice",
        team_id="team-a",
        limit=1,
        max_chars=100,
    )
    assert page.chunks and page.has_more
    assert "first line" in page.chunks[0].content
    assert page.chunks[0].source_locator["kind"] == "line"

    submission = await submit_turn(
        session_db,
        session_id="session-1",
        user_id="alice",
        team_id="team-a",
        role="operator",
        auth_type="user",
        content="summarize",
        idempotency_key="with-document",
        attachment_ids=[record.id],
    )
    bound = await service.get(
        session_db,
        attachment_id=record.id,
        user_id="alice",
        team_id="team-a",
    )
    assert bound.turn_id == submission.turn.id
    assert bound.message_id == submission.turn.user_message_id
    assert bound.expires_at is None
    with pytest.raises(AttachmentStateError):
        await service.remove_unbound(
            session_db,
            attachment_id=record.id,
            user_id="alice",
            team_id="team-a",
        )
    message = (
        await session_db.exec(select(SessionMessageRecord).where(SessionMessageRecord.id == bound.message_id))
    ).one()
    assert message.parts_json[-1]["type"] == "attachment"
    assert message.parts_json[-1]["attachment_id"] == record.id

    with pytest.raises(AttachmentNotFoundError):
        await service.read_chunks(
            session_db,
            attachment_id=record.id,
            user_id="bob",
            team_id="team-a",
        )
    with pytest.raises(AttachmentNotFoundError):
        await service.read_chunks(
            session_db,
            attachment_id=record.id,
            user_id="alice",
            team_id="team-b",
        )


async def _roundtrip(
    db: AsyncSession,
    root: Path,
    filename: str,
    media_type: str,
    content: bytes,
    expected: str,
) -> None:
    service = SessionAttachmentService(root)
    record = await service.stage(
        db,
        user_id="alice",
        team_id="team-a",
        filename=filename,
        media_type=media_type,
        content=content,
    )
    page = await service.read_chunks(
        db,
        attachment_id=record.id,
        user_id="alice",
        team_id="team-a",
        limit=16,
        max_chars=16_000,
    )
    assert expected in "\n".join(chunk.content for chunk in page.chunks)


@pytest.mark.asyncio
async def test_raw_download_and_unbound_remove_are_owner_scoped(
    session_db: AsyncSession,
    tmp_path: Path,
) -> None:
    service = SessionAttachmentService(tmp_path)
    record = await service.stage(
        session_db,
        user_id="alice",
        team_id="team-a",
        filename="raw.txt",
        media_type="text/plain",
        content=b"verified raw bytes",
    )
    download = await service.download_raw(
        session_db,
        attachment_id=record.id,
        user_id="alice",
        team_id="team-a",
    )
    assert download.content == b"verified raw bytes"
    assert download.sha256 == record.sha256
    assert await service.remove_unbound(
        session_db,
        attachment_id=record.id,
        user_id="bob",
        team_id="team-a",
    ) is False
    assert await service.remove_unbound(
        session_db,
        attachment_id=record.id,
        user_id="alice",
        team_id="team-a",
    ) is True
    assert await service.remove_unbound(
        session_db,
        attachment_id=record.id,
        user_id="alice",
        team_id="team-a",
    ) is False


@pytest.mark.asyncio
async def test_unlink_failure_retains_identity_until_retry(
    session_db: AsyncSession,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service = SessionAttachmentService(tmp_path)
    record = await service.stage(
        session_db,
        user_id="alice",
        team_id="team-a",
        filename="retry.txt",
        media_type="text/plain",
        content=b"retry deletion",
    )
    original_delete = service._store.delete

    def fail_delete(_storage_key: str) -> None:
        raise OSError("injected unlink failure")

    monkeypatch.setattr(service._store, "delete", fail_delete)
    with pytest.raises(AttachmentStateError, match="retry removal"):
        await service.remove_unbound(
            session_db,
            attachment_id=record.id,
            user_id="alice",
            team_id="team-a",
        )
    retained = await service.get(
        session_db,
        attachment_id=record.id,
        user_id="alice",
        team_id="team-a",
    )
    assert retained.status == "deleting"
    assert retained.storage_key == record.storage_key
    monkeypatch.setattr(service._store, "delete", original_delete)
    assert await service.remove_unbound(
        session_db,
        attachment_id=record.id,
        user_id="alice",
        team_id="team-a",
    ) is True
    with pytest.raises(AttachmentNotFoundError):
        await service.get(
            session_db,
            attachment_id=record.id,
            user_id="alice",
            team_id="team-a",
        )


@pytest.mark.asyncio
async def test_interrupted_parsing_row_can_be_removed(
    session_db: AsyncSession,
    tmp_path: Path,
) -> None:
    service = SessionAttachmentService(tmp_path)
    record = await service.stage(
        session_db,
        user_id="alice",
        team_id="team-a",
        filename="interrupted.txt",
        media_type="text/plain",
        content=b"interrupted parse",
    )
    record.status = "parsing"
    session_db.add(record)
    await session_db.commit()
    assert await service.remove_unbound(
        session_db,
        attachment_id=record.id,
        user_id="alice",
        team_id="team-a",
    ) is True


@pytest.mark.asyncio
async def test_pdf_parse_and_read(session_db: AsyncSession, tmp_path: Path) -> None:
    pytest.importorskip("pypdf")
    canvas_module = pytest.importorskip("reportlab.pdfgen.canvas")
    output = io.BytesIO()
    canvas = canvas_module.Canvas(output)
    canvas.drawString(72, 720, "Digitally born PDF text")
    canvas.save()
    await _roundtrip(
        session_db,
        tmp_path,
        "document.pdf",
        "application/pdf",
        output.getvalue(),
        "Digitally born PDF text",
    )


@pytest.mark.asyncio
async def test_docx_parse_and_read(session_db: AsyncSession, tmp_path: Path) -> None:
    docx = pytest.importorskip("docx")
    document = docx.Document()
    document.add_paragraph("DOCX paragraph text")
    output = io.BytesIO()
    document.save(output)
    await _roundtrip(
        session_db,
        tmp_path,
        "document.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        output.getvalue(),
        "DOCX paragraph text",
    )


@pytest.mark.asyncio
async def test_xlsx_parse_and_read(session_db: AsyncSession, tmp_path: Path) -> None:
    openpyxl = pytest.importorskip("openpyxl")
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = "Evidence"
    sheet.append(["field", "value"])
    sheet.append(["finding", "XLSX cell text"])
    output = io.BytesIO()
    workbook.save(output)
    await _roundtrip(
        session_db,
        tmp_path,
        "document.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        output.getvalue(),
        "XLSX cell text",
    )


@pytest.mark.asyncio
async def test_malformed_encrypted_and_empty_pdf_fail_honestly(
    session_db: AsyncSession,
    tmp_path: Path,
) -> None:
    pypdf = pytest.importorskip("pypdf")
    canvas_module = pytest.importorskip("reportlab.pdfgen.canvas")
    service = SessionAttachmentService(tmp_path)
    with pytest.raises(DocumentMalformedError):
        await service.stage(
            session_db,
            user_id="alice",
            team_id="team-a",
            filename="broken.pdf",
            media_type="application/pdf",
            content=b"%PDF-not-a-real-document",
        )
    failed = (
        await session_db.exec(select(SessionAttachmentRecord).where(SessionAttachmentRecord.filename == "broken.pdf"))
    ).one()
    assert failed.status == "failed" and failed.error

    encrypted_output = io.BytesIO()
    writer = pypdf.PdfWriter()
    writer.add_blank_page(width=100, height=100)
    writer.encrypt("secret")
    writer.write(encrypted_output)
    with pytest.raises(DocumentEncryptedError):
        parse_document(
            encrypted_output.getvalue(),
            filename="encrypted.pdf",
            media_type="application/pdf",
        )

    empty_output = io.BytesIO()
    canvas = canvas_module.Canvas(empty_output)
    canvas.showPage()
    canvas.save()
    with pytest.raises(DocumentEmptyTextError):
        parse_document(empty_output.getvalue(), filename="blank.pdf", media_type="application/pdf")


@pytest.mark.asyncio
async def test_pdf_timeout_memory_and_child_failure_become_document_errors(
    session_db: AsyncSession,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service = SessionAttachmentService(
        tmp_path,
        limits=AttachmentLimits(pdf_timeout_seconds=0.05),
    )
    monkeypatch.setattr(
        documents,
        "_pdf_worker_command",
        lambda _limits: [sys.executable, "-c", "import time; time.sleep(30)"],
    )
    with pytest.raises(DocumentLimitError, match="wall-clock"):
        await service.stage(
            session_db,
            user_id="alice",
            team_id="team-a",
            filename="timeout.pdf",
            media_type="application/pdf",
            content=b"%PDF-timeout",
        )
    failed = (
        await session_db.exec(select(SessionAttachmentRecord).where(SessionAttachmentRecord.filename == "timeout.pdf"))
    ).one()
    assert failed.status == "failed"
    assert failed.metadata_json["error_code"] == DocumentLimitError.code

    monkeypatch.setattr(
        documents,
        "_pdf_worker_command",
        lambda _limits: [sys.executable, "-c", "import time; time.sleep(30)"],
    )
    with pytest.raises(DocumentLimitError, match="memory"):
        documents.parse_document(
            b"%PDF-memory",
            filename="memory.pdf",
            media_type="application/pdf",
            limits=AttachmentLimits(pdf_timeout_seconds=5, pdf_memory_bytes=1),
        )

    monkeypatch.setattr(
        documents,
        "_pdf_worker_command",
        lambda _limits: [sys.executable, "-c", "raise SystemExit(7)"],
    )
    with pytest.raises(DocumentMalformedError, match="worker exited"):
        documents.parse_document(
            b"%PDF-child-exit",
            filename="child.pdf",
            media_type="application/pdf",
        )


@pytest.mark.asyncio
async def test_lazy_xlsx_bad_zip_is_malformed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    openpyxl = pytest.importorskip("openpyxl")
    workbook = openpyxl.Workbook()
    workbook.active.append(["value"])
    output = io.BytesIO()
    workbook.save(output)

    class BrokenSheet:
        title = "Broken"

        def iter_rows(self, **_kwargs):
            raise zipfile.BadZipFile("lazy archive corruption")
            yield  # pragma: no cover

    class BrokenWorkbook:
        sheetnames = ["Broken"]
        worksheets = [BrokenSheet()]

        def close(self) -> None:
            return None

    monkeypatch.setattr(documents, "load_workbook", lambda *_args, **_kwargs: BrokenWorkbook())
    with pytest.raises(DocumentMalformedError, match="XLSX extraction failed"):
        documents.parse_document(
            output.getvalue(),
            filename="broken.xlsx",
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )


def test_character_and_file_caps() -> None:
    limits = AttachmentLimits(max_total_chars=5, max_chunk_chars=10)
    with pytest.raises(DocumentLimitError):
        parse_document(b"too much text", filename="cap.txt", media_type="text/plain", limits=limits)
    with pytest.raises(DocumentLimitError):
        parse_document(
            b"0123456789",
            filename="cap.txt",
            media_type="text/plain",
            limits=AttachmentLimits(max_file_bytes=9),
        )


def test_shared_attachment_root_uses_real_settings() -> None:
    expected = get_settings().secret_keyring_path.parent.parent / "session-attachments"
    assert attachment_module.attachment_storage_root() == expected


@pytest.mark.asyncio
async def test_expired_unbound_metadata_chunks_and_raw_reads_fail_closed(
    session_db: AsyncSession,
    tmp_path: Path,
) -> None:
    await _session(session_db)
    service = SessionAttachmentService(tmp_path)
    record = await service.stage(
        session_db,
        user_id="alice",
        team_id="team-a",
        filename="expired.txt",
        media_type="text/plain",
        content=b"expired bytes",
        session_id="session-1",
    )
    record.expires_at = utc_now() - timedelta(seconds=1)
    session_db.add(record)
    await session_db.commit()

    for read in (service.get, service.download_raw, service.read_chunks):
        with pytest.raises(AttachmentStateError, match="expired"):
            await read(
                session_db,
                attachment_id=record.id,
                user_id="alice",
                team_id="team-a",
            )
    with pytest.raises(AttachmentStateError, match="expired"):
        await submit_turn(
            session_db,
            session_id="session-1",
            user_id="alice",
            team_id="team-a",
            role="operator",
            auth_type="user",
            content="must not bind",
            idempotency_key="expired-bind",
            attachment_ids=[record.id],
        )


@pytest.mark.asyncio
async def test_expired_sweeper_retains_failed_unlink_for_retry(
    session_db: AsyncSession,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _session(session_db)
    service = SessionAttachmentService(tmp_path)
    record = await service.stage(
        session_db,
        user_id="alice",
        team_id="team-a",
        filename="sweep.txt",
        media_type="text/plain",
        content=b"delete exactly once",
        session_id="session-1",
    )
    record.expires_at = utc_now() - timedelta(seconds=1)
    session_db.add(record)
    await session_db.commit()
    storage_key = record.storage_key
    attachment_id = record.id
    monkeypatch.setattr(
        attachment_module,
        "attachment_storage_root",
        lambda: tmp_path,
    )
    @asynccontextmanager
    async def scope():
        async with AsyncSession(session_db.bind, expire_on_commit=False) as db:
            yield db

    monkeypatch.setattr(attachment_module, "async_session_scope", scope)
    original_delete = attachment_module._RawAttachmentStore.delete

    def fail_delete(self, key: str) -> None:  # noqa: ANN001
        raise OSError("injected unlink failure")

    monkeypatch.setattr(attachment_module._RawAttachmentStore, "delete", fail_delete)
    assert await attachment_module.sweep_expired_unbound_attachments() == 0
    await session_db.refresh(record)
    assert record.status == "deleting"
    assert service._store.path(storage_key).read_bytes() == b"delete exactly once"

    monkeypatch.setattr(attachment_module._RawAttachmentStore, "delete", original_delete)
    record.updated_at = utc_now() - timedelta(minutes=6)
    session_db.add(record)
    await session_db.commit()
    assert await attachment_module.sweep_expired_unbound_attachments() == 1
    assert (
        await session_db.exec(
            select(SessionAttachmentRecord).where(SessionAttachmentRecord.id == attachment_id)
        )
    ).first() is None
    with pytest.raises(FileNotFoundError):
        service._store.path(storage_key)
    # Missing raw objects and absent tombstones are idempotent on later ticks.
    assert await attachment_module.sweep_expired_unbound_attachments() == 0

