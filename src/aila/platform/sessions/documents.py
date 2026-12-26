"""Bounded, text-only parsing for staged conversation documents.

This package deliberately performs document parsing only. It does not perform
malware analysis, execute active content, resolve external links, or render
untrusted bytes into the console origin.
"""
from __future__ import annotations

import csv
import io
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import time as wall_time
import zipfile
from collections.abc import Iterable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass
from datetime import date, datetime, time
from pathlib import Path
from typing import Any
from xml.etree.ElementTree import ParseError

import psutil
import yaml
from docx import Document
from docx.opc.exceptions import PackageNotFoundError
from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException
from pypdf import PdfReader
from pypdf.errors import PdfReadError

__all__ = [
    "AttachmentLimits",
    "DocumentChunk",
    "DocumentEmptyTextError",
    "DocumentEncryptedError",
    "DocumentError",
    "DocumentLimitError",
    "DocumentMalformedError",
    "DocumentTypeError",
    "ParsedDocument",
    "detect_document_type",
    "parse_document",
    "safe_attachment_filename",
]


@dataclass(frozen=True, slots=True)
class AttachmentLimits:
    """Hard resource ceilings applied before and during document parsing."""

    max_file_bytes: int = 8 * 1024 * 1024
    max_total_chars: int = 1_000_000
    max_chunk_chars: int = 8_000
    max_chunks: int = 256
    max_pdf_pages: int = 100
    max_pdf_decoded_page_bytes: int = 16 * 1024 * 1024
    pdf_timeout_seconds: float = 20.0
    pdf_memory_bytes: int = 512 * 1024 * 1024
    max_rows: int = 10_000
    max_columns: int = 256
    max_sheets: int = 64
    max_archive_members: int = 512
    max_uncompressed_bytes: int = 64 * 1024 * 1024
    max_structured_events: int = 100_000
    max_attachment_read_chars: int = 16_000
    unbound_ttl_hours: int = 24


@dataclass(frozen=True, slots=True)
class DocumentChunk:
    content: str
    source_locator: dict[str, Any]


@dataclass(frozen=True, slots=True)
class ParsedDocument:
    media_type: str
    kind: str
    chunks: tuple[DocumentChunk, ...]
    metadata: dict[str, Any]


class DocumentError(ValueError):
    """A safe, operator-readable document rejection."""

    code = "invalid_document"

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message[:1000]


class DocumentTypeError(DocumentError):
    code = "unsupported_type"


class DocumentLimitError(DocumentError):
    code = "limit_exceeded"


class DocumentMalformedError(DocumentError):
    code = "malformed_document"


class DocumentEncryptedError(DocumentError):
    code = "encrypted_document"


class DocumentEmptyTextError(DocumentError):
    code = "empty_text"


_TEXT_EXTENSIONS = {
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".markdown": "text/markdown",
    ".log": "text/plain",
    ".py": "text/plain",
    ".js": "text/plain",
    ".jsx": "text/plain",
    ".ts": "text/plain",
    ".tsx": "text/plain",
    ".java": "text/plain",
    ".go": "text/plain",
    ".rs": "text/plain",
    ".c": "text/plain",
    ".h": "text/plain",
    ".cc": "text/plain",
    ".cpp": "text/plain",
    ".hpp": "text/plain",
    ".cs": "text/plain",
    ".sh": "text/plain",
    ".bash": "text/plain",
    ".ps1": "text/plain",
    ".sql": "text/plain",
    ".rb": "text/plain",
    ".php": "text/plain",
    ".toml": "text/plain",
    ".ini": "text/plain",
    ".cfg": "text/plain",
}
_MIME_EXTENSIONS = {
    "text/plain": ".txt",
    "text/markdown": ".md",
    "text/csv": ".csv",
    "application/json": ".json",
    "application/yaml": ".yaml",
    "application/x-yaml": ".yaml",
    "text/yaml": ".yaml",
    "application/pdf": ".pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
}
_FORMAT_MEDIA = {
    ".csv": "text/csv",
    ".json": "application/json",
    ".yaml": "application/yaml",
    ".yml": "application/yaml",
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}
_CONTROL_CHARACTERS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def safe_attachment_filename(filename: str) -> str:
    """Return a display-only basename, never a storage path."""
    value = filename.replace("\\", "/").rsplit("/", 1)[-1].strip()
    if not value or value in {".", ".."} or len(value) > 255 or _CONTROL_CHARACTERS.search(value):
        raise DocumentTypeError("Attachment filename must be a safe basename of at most 255 characters.")
    return value


def _validate_zip(data: bytes, limits: AttachmentLimits) -> tuple[zipfile.ZipFile, list[str]]:
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
        members = archive.infolist()
    except (zipfile.BadZipFile, OSError, ValueError) as exc:
        raise DocumentMalformedError("The Office document is not a valid ZIP package.") from exc
    if len(members) > limits.max_archive_members:
        raise DocumentLimitError("The Office document exceeds the archive member cap.")
    uncompressed = 0
    for member in members:
        if member.flag_bits & 0x1:
            raise DocumentEncryptedError("Encrypted Office documents are not supported.")
        if member.file_size < 0 or member.compress_size < 0:
            raise DocumentMalformedError("The Office document has an invalid archive entry.")
        uncompressed += member.file_size
        if uncompressed > limits.max_uncompressed_bytes:
            raise DocumentLimitError("The Office document exceeds the uncompressed byte cap.")
    names = [member.filename for member in members]
    if any(name.lower().endswith("vbaproject.bin") for name in names):
        raise DocumentTypeError("Macro-bearing Office documents are not supported.")
    return archive, names


def detect_document_type(
    filename: str,
    media_type: str | None,
    data: bytes,
    limits: AttachmentLimits,
) -> tuple[str, str]:
    """Detect an allowed type from signatures plus a constrained suffix/MIME."""
    filename = safe_attachment_filename(filename)
    suffix = Path(filename).suffix.lower()
    declared = (media_type or "").split(";", 1)[0].strip().lower()
    if data.startswith(b"%PDF-"):
        return ".pdf", _FORMAT_MEDIA[".pdf"]
    if data.startswith(b"PK\x03\x04") or suffix in {".docx", ".xlsx"}:
        archive, names = _validate_zip(data, limits)
        archive.close()
        if "word/document.xml" in names:
            if suffix and suffix != ".docx":
                raise DocumentTypeError("DOCX content does not match the filename extension.")
            return ".docx", _FORMAT_MEDIA[".docx"]
        if "xl/workbook.xml" in names:
            if suffix and suffix != ".xlsx":
                raise DocumentTypeError("XLSX content does not match the filename extension.")
            return ".xlsx", _FORMAT_MEDIA[".xlsx"]
        if suffix in {".docx", ".xlsx"} or declared in _MIME_EXTENSIONS:
            raise DocumentMalformedError("The Office package lacks its required document workbook/body part.")
        raise DocumentTypeError("Generic ZIP files are not supported conversation attachments.")
    if suffix == ".pdf" or declared == "application/pdf":
        raise DocumentMalformedError("The PDF signature is missing or invalid.")
    effective = suffix or _MIME_EXTENSIONS.get(declared, "")
    if effective not in {*_TEXT_EXTENSIONS, ".csv", ".json", ".yaml", ".yml"}:
        raise DocumentTypeError("Only UTF-8 text, CSV, JSON, YAML, PDF, DOCX, and XLSX are supported.")
    return effective, _FORMAT_MEDIA.get(effective) or _TEXT_EXTENSIONS.get(effective, "text/plain")


def _reject_json_constant(value: str) -> None:
    raise DocumentMalformedError(f"JSON constant {value} is not valid standard JSON.")


def _text_units(text: str) -> Iterator[tuple[str, dict[str, Any]]]:
    for number, line in enumerate(text.splitlines(), 1):
        if line.strip():
            yield line, {"kind": "line", "index": number}


def _decode_text(data: bytes) -> str:
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise DocumentMalformedError("Text attachments must contain valid UTF-8.") from exc
    if _CONTROL_CHARACTERS.search(text):
        raise DocumentTypeError("Text attachments contain binary or unsupported control characters.")
    return text


def _merge_key(locator: dict[str, Any]) -> tuple[tuple[str, Any], ...] | None:
    if locator.get("kind") not in {"line", "paragraph", "row"}:
        return None
    return tuple(
        sorted(
            (key, value)
            for key, value in locator.items()
            if key not in {"kind", "index", "start", "end", "char_start", "char_end"}
        )
    )


def _pack_units(
    units: Iterable[tuple[str, dict[str, Any]]],
    limits: AttachmentLimits,
) -> tuple[DocumentChunk, ...]:
    chunks: list[DocumentChunk] = []
    current_text = ""
    current_locator: dict[str, Any] | None = None
    total_chars = 0

    def append(text: str, locator: dict[str, Any]) -> None:
        nonlocal total_chars
        total_chars += len(text)
        if total_chars > limits.max_total_chars:
            raise DocumentLimitError("Extracted document text exceeds the character cap.")
        chunks.append(DocumentChunk(text, locator))
        if len(chunks) > limits.max_chunks:
            raise DocumentLimitError("Extracted document text exceeds the chunk cap.")

    def flush() -> None:
        nonlocal current_text, current_locator
        if current_text and current_locator is not None:
            append(current_text, current_locator)
        current_text = ""
        current_locator = None

    for raw_text, locator in units:
        text = raw_text.strip()
        if not text:
            continue
        if len(text) > limits.max_chunk_chars:
            flush()
            for start in range(0, len(text), limits.max_chunk_chars):
                piece = text[start:start + limits.max_chunk_chars]
                piece_locator = {**locator, "char_start": start, "char_end": start + len(piece)}
                append(piece, piece_locator)
            continue
        can_merge = bool(
            current_text
            and current_locator is not None
            and current_locator.get("kind") == locator.get("kind")
            and _merge_key(current_locator) == _merge_key(locator)
            and _merge_key(locator) is not None
        )
        separator = "\n" if can_merge else ""
        if can_merge and len(current_text) + 1 + len(text) <= limits.max_chunk_chars:
            if current_locator is None:
                raise RuntimeError("Mergeable chunk is missing its source locator")
            if total_chars + len(current_text) + 1 + len(text) > limits.max_total_chars:
                raise DocumentLimitError("Extracted document text exceeds the character cap.")
            start_index = current_locator.get("start", current_locator.get("index", locator["index"]))
            current_text += separator + text
            current_locator = {
                key: value
                for key, value in current_locator.items()
                if key not in {"index", "start", "end"}
            }
            current_locator["start"] = start_index
            current_locator["end"] = locator["index"]
        else:
            flush()
            current_text = text
            current_locator = dict(locator)
    flush()
    if not chunks:
        raise DocumentEmptyTextError("The document contains no extractable text.")
    return tuple(chunks)


def _finish(
    kind: str,
    media_type: str,
    units: Iterable[tuple[str, dict[str, Any]]],
    limits: AttachmentLimits,
    **metadata: Any,
) -> ParsedDocument:
    chunks = _pack_units(units, limits)
    return ParsedDocument(
        media_type=media_type,
        kind=kind,
        chunks=chunks,
        metadata={
            "kind": kind,
            "chunk_count": len(chunks),
            "character_count": sum(len(chunk.content) for chunk in chunks),
            "truncated": False,
            **metadata,
        },
    )


def _parse_csv(text: str, media_type: str, limits: AttachmentLimits) -> ParsedDocument:
    def units() -> Iterator[tuple[str, dict[str, Any]]]:
        reader = csv.reader(io.StringIO(text, newline=""), strict=True)
        for number, row in enumerate(reader, 1):
            if number > limits.max_rows:
                raise DocumentLimitError("CSV input exceeds the row cap.")
            if len(row) > limits.max_columns:
                raise DocumentLimitError("CSV input exceeds the column cap.")
            if any(cell for cell in row):
                yield json.dumps(row, ensure_ascii=False), {"kind": "row", "index": number}

    try:
        return _finish("csv", media_type, units(), limits)
    except csv.Error as exc:
        raise DocumentMalformedError("CSV parsing failed; the document is malformed.") from exc


def _validate_yaml(text: str, limits: AttachmentLimits) -> None:
    depth = 0
    try:
        for count, event in enumerate(yaml.parse(text, Loader=yaml.SafeLoader), 1):
            if count > limits.max_structured_events:
                raise DocumentLimitError("YAML input exceeds the structural event cap.")
            if isinstance(event, (yaml.MappingStartEvent, yaml.SequenceStartEvent)):
                depth += 1
                if depth > 100:
                    raise DocumentLimitError("YAML input exceeds the nesting depth cap.")
            elif isinstance(event, (yaml.MappingEndEvent, yaml.SequenceEndEvent)):
                depth -= 1
    except yaml.YAMLError as exc:
        raise DocumentMalformedError("YAML parsing failed; the document is malformed.") from exc


def _pdf_page_decoded_bytes(page: Any, limits: AttachmentLimits) -> int:
    contents = page.get_contents()
    if contents is None:
        return 0
    streams = contents if isinstance(contents, list) else [contents]
    total = 0
    for stream in streams:
        get_data = getattr(stream, "get_data", None)
        if not callable(get_data):
            continue
        decoded = get_data()
        total += len(decoded)
        if total > limits.max_pdf_decoded_page_bytes:
            raise DocumentLimitError("PDF page decoded content exceeds the per-page byte cap.")
    return total


def _parse_pdf_in_process(data: bytes, media_type: str, limits: AttachmentLimits) -> ParsedDocument:
    try:
        reader = PdfReader(io.BytesIO(data), strict=True)
        if reader.is_encrypted:
            raise DocumentEncryptedError("Encrypted PDF documents are not supported.")
        page_count = len(reader.pages)
        if page_count > limits.max_pdf_pages:
            raise DocumentLimitError("PDF input exceeds the page cap.")

        def units() -> Iterator[tuple[str, dict[str, Any]]]:
            for number, page in enumerate(reader.pages, 1):
                _pdf_page_decoded_bytes(page, limits)
                text = page.extract_text() or ""
                if _CONTROL_CHARACTERS.search(text):
                    text = _CONTROL_CHARACTERS.sub("", text)
                if text.strip():
                    yield text, {"kind": "page", "index": number}

        return _finish(
            "pdf",
            media_type,
            units(),
            limits,
            page_count=page_count,
        )
    except DocumentError:
        raise
    except (PdfReadError, OSError, ValueError, TypeError, EOFError, KeyError, IndexError) as exc:
        raise DocumentMalformedError("PDF parsing failed; the document is malformed.") from exc


def _pdf_worker_command(limits: AttachmentLimits) -> list[str]:
    return [
        sys.executable,
        "-m",
        "aila.platform.sessions._pdf_worker",
        json.dumps(asdict(limits), separators=(",", ":")),
    ]


def _pdf_worker_environment() -> dict[str, str]:
    environment = os.environ.copy()
    source_root = str(Path(__file__).resolve().parents[3])
    existing = environment.get("PYTHONPATH")
    environment["PYTHONPATH"] = source_root + (os.pathsep + existing if existing else "")
    return environment


def _validate_pdf_protocol(
    result: Any,
    limits: AttachmentLimits,
) -> ParsedDocument:
    if not isinstance(result, dict) or result.get("kind") != "pdf":
        raise DocumentMalformedError("PDF worker returned an invalid result envelope.")
    media_type = result.get("media_type")
    metadata = result.get("metadata")
    raw_chunks = result.get("chunks")
    if (
        not isinstance(media_type, str)
        or not isinstance(metadata, dict)
        or not isinstance(raw_chunks, list)
        or not raw_chunks
        or len(raw_chunks) > limits.max_chunks
    ):
        raise DocumentMalformedError("PDF worker returned invalid document metadata.")
    chunks: list[DocumentChunk] = []
    total_chars = 0
    for raw in raw_chunks:
        if not isinstance(raw, dict) or set(raw) != {"content", "source_locator"}:
            raise DocumentMalformedError("PDF worker returned an invalid chunk envelope.")
        content = raw["content"]
        locator = raw["source_locator"]
        if not isinstance(content, str) or not content or not isinstance(locator, dict):
            raise DocumentMalformedError("PDF worker returned invalid chunk content.")
        if len(content) > limits.max_chunk_chars:
            raise DocumentLimitError("PDF worker exceeded the chunk character cap.")
        total_chars += len(content)
        if total_chars > limits.max_total_chars:
            raise DocumentLimitError("PDF worker exceeded the total character cap.")
        chunks.append(DocumentChunk(content, locator))
    return ParsedDocument(media_type, "pdf", tuple(chunks), metadata)


def _parse_pdf(data: bytes, media_type: str, limits: AttachmentLimits) -> ParsedDocument:
    if limits.pdf_timeout_seconds <= 0 or limits.pdf_memory_bytes <= 0:
        raise ValueError("PDF subprocess time and memory limits must be positive.")
    protocol_cap = min(
        64 * 1024 * 1024,
        max(1024 * 1024, limits.max_total_chars * 4 + limits.max_chunks * 4096 + 65536),
    )
    process: subprocess.Popen[bytes] | None = None
    try:
        with tempfile.TemporaryFile() as output:
            process = subprocess.Popen(
                _pdf_worker_command(limits),
                stdin=subprocess.PIPE,
                stdout=output,
                stderr=subprocess.DEVNULL,
                env=_pdf_worker_environment(),
            )
            executor = ThreadPoolExecutor(max_workers=1)
            future = executor.submit(process.communicate, data)
            deadline = wall_time.monotonic() + limits.pdf_timeout_seconds
            failure: DocumentError | None = None
            try:
                while not future.done():
                    if wall_time.monotonic() >= deadline:
                        failure = DocumentLimitError("PDF parsing exceeded the wall-clock cap.")
                        break
                    try:
                        rss = psutil.Process(process.pid).memory_info().rss
                    except psutil.NoSuchProcess:
                        break
                    if rss > limits.pdf_memory_bytes:
                        failure = DocumentLimitError("PDF parsing exceeded the memory cap.")
                        break
                    wall_time.sleep(0.02)
                if failure is not None:
                    try:
                        child = psutil.Process(process.pid)
                        for descendant in child.children(recursive=True):
                            try:
                                descendant.kill()
                            except psutil.Error:
                                pass
                        child.kill()
                    except psutil.Error:
                        pass
                    try:
                        future.result(timeout=1)
                    except (subprocess.SubprocessError, OSError):
                        pass
                    raise failure
                future.result()
            finally:
                executor.shutdown(wait=True, cancel_futures=True)
            returncode = process.wait()
            output.seek(0)
            raw_response = output.read(protocol_cap + 1)
        if len(raw_response) > protocol_cap:
            raise DocumentLimitError("PDF worker response exceeded the protocol cap.")
        if returncode != 0:
            raise DocumentMalformedError("PDF worker exited without a valid result.")
        response = json.loads(raw_response)
        if not isinstance(response, dict):
            raise DocumentMalformedError("PDF worker returned an invalid protocol response.")
        if response.get("ok") is False:
            error = response.get("error")
            if not isinstance(error, dict) or not isinstance(error.get("message"), str):
                raise DocumentMalformedError("PDF worker returned an invalid error response.")
            error_types = {
                DocumentTypeError.code: DocumentTypeError,
                DocumentLimitError.code: DocumentLimitError,
                DocumentMalformedError.code: DocumentMalformedError,
                DocumentEncryptedError.code: DocumentEncryptedError,
                DocumentEmptyTextError.code: DocumentEmptyTextError,
            }
            error_type = error_types.get(error.get("code"), DocumentMalformedError)
            raise error_type(error["message"][:1000])
        if response.get("ok") is not True:
            raise DocumentMalformedError("PDF worker returned an invalid protocol status.")
        parsed = _validate_pdf_protocol(response.get("result"), limits)
        if parsed.media_type != media_type:
            raise DocumentMalformedError("PDF worker returned an unexpected media type.")
        return parsed
    except DocumentError:
        raise
    except (OSError, subprocess.SubprocessError, psutil.Error, ValueError, TypeError) as exc:
        raise DocumentMalformedError("PDF subprocess or protocol handling failed.") from exc
    finally:
        if process is not None and process.poll() is None:
            try:
                process.kill()
            except OSError:
                pass
            try:
                process.wait(timeout=1)
            except (OSError, subprocess.SubprocessError):
                pass


def _parse_docx(data: bytes, media_type: str, limits: AttachmentLimits) -> ParsedDocument:
    try:
        document = Document(io.BytesIO(data))
    except (PackageNotFoundError, OSError, ValueError, TypeError, KeyError, ParseError, zipfile.BadZipFile) as exc:
        raise DocumentMalformedError("DOCX parsing failed; the document is malformed.") from exc

    def units() -> Iterator[tuple[str, dict[str, Any]]]:
        paragraph_count = 0
        row_count = 0
        for number, paragraph in enumerate(document.paragraphs, 1):
            paragraph_count = number
            if number > limits.max_rows:
                raise DocumentLimitError("DOCX input exceeds the paragraph cap.")
            if paragraph.text.strip():
                yield paragraph.text, {"kind": "paragraph", "index": number}
        for table_number, table in enumerate(document.tables, 1):
            for row_number, row in enumerate(table.rows, 1):
                row_count += 1
                if row_count > limits.max_rows:
                    raise DocumentLimitError("DOCX table input exceeds the row cap.")
                values = [cell.text.strip() for cell in row.cells]
                if len(values) > limits.max_columns:
                    raise DocumentLimitError("DOCX table input exceeds the column cap.")
                if any(values):
                    yield " | ".join(values), {"kind": "row", "index": row_number, "table": table_number}
        # Accessing the package here ensures malformed relationships fail during
        # parsing rather than being silently accepted as an empty document.
        if not paragraph_count and not row_count and not document.part.package.parts:
            raise DocumentMalformedError("DOCX package has no document parts.")

    try:
        return _finish("docx", media_type, units(), limits)
    except DocumentError:
        raise
    except (OSError, ValueError, TypeError, KeyError, IndexError, ParseError) as exc:
        raise DocumentMalformedError("DOCX extraction failed; the document is malformed.") from exc


def _cell_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, (datetime, date, time)):
        return value.isoformat()
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    return str(value)


def _parse_xlsx(data: bytes, media_type: str, limits: AttachmentLimits) -> ParsedDocument:
    try:
        workbook = load_workbook(
            io.BytesIO(data),
            read_only=True,
            data_only=True,
            keep_links=False,
        )
    except (InvalidFileException, OSError, ValueError, TypeError, KeyError, ParseError, zipfile.BadZipFile) as exc:
        raise DocumentMalformedError("XLSX parsing failed; the workbook is malformed.") from exc
    if len(workbook.sheetnames) > limits.max_sheets:
        workbook.close()
        raise DocumentLimitError("XLSX input exceeds the worksheet cap.")

    def units() -> Iterator[tuple[str, dict[str, Any]]]:
        total_rows = 0
        for sheet in workbook.worksheets:
            for row_number, row in enumerate(
                sheet.iter_rows(max_col=limits.max_columns + 1, values_only=True),
                1,
            ):
                total_rows += 1
                if total_rows > limits.max_rows:
                    raise DocumentLimitError("XLSX input exceeds the total row cap.")
                values = [_cell_text(value) for value in row]
                if len(values) > limits.max_columns and any(values[limits.max_columns:]):
                    raise DocumentLimitError("XLSX input exceeds the column cap.")
                values = values[:limits.max_columns]
                if any(values):
                    yield " | ".join(values), {
                        "kind": "row",
                        "index": row_number,
                        "sheet": sheet.title,
                    }

    try:
        return _finish(
            "xlsx",
            media_type,
            units(),
            limits,
            sheet_count=len(workbook.sheetnames),
        )
    except DocumentError:
        raise
    except (OSError, ValueError, TypeError, KeyError, IndexError, ParseError, zipfile.BadZipFile) as exc:
        raise DocumentMalformedError("XLSX extraction failed; the workbook is malformed.") from exc
    finally:
        workbook.close()


def parse_document(
    data: bytes,
    *,
    filename: str,
    media_type: str | None,
    limits: AttachmentLimits | None = None,
) -> ParsedDocument:
    """Validate and fully parse one bounded document or raise ``DocumentError``."""
    limits = limits or AttachmentLimits()
    if not data:
        raise DocumentEmptyTextError("The attachment is empty.")
    if len(data) > limits.max_file_bytes:
        raise DocumentLimitError("Attachment exceeds the configured byte cap.")
    if limits.max_chunk_chars <= 0 or limits.max_chunks <= 0 or limits.max_total_chars <= 0:
        raise ValueError("Document character and chunk caps must be positive.")
    suffix, detected_media = detect_document_type(filename, media_type, data, limits)
    filename = safe_attachment_filename(filename)
    if suffix == ".pdf":
        return _parse_pdf(data, detected_media, limits)
    if suffix == ".docx":
        return _parse_docx(data, detected_media, limits)
    if suffix == ".xlsx":
        return _parse_xlsx(data, detected_media, limits)
    text = _decode_text(data)
    if suffix == ".csv":
        return _parse_csv(text, detected_media, limits)
    if suffix == ".json":
        try:
            json.loads(text, parse_constant=_reject_json_constant)
        except (json.JSONDecodeError, RecursionError) as exc:
            raise DocumentMalformedError("JSON parsing failed; the document is malformed.") from exc
    elif suffix in {".yaml", ".yml"}:
        _validate_yaml(text, limits)
    return _finish(
        suffix.lstrip(".") or "text",
        detected_media,
        _text_units(text),
        limits,
        source_name=filename,
    )
