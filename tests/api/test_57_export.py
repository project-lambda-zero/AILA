"""Integration tests for vulnerability report export endpoints (Phase 57, Plans 02-03).

Tests EXPORT-01 (JSON streaming) and EXPORT-02 (CSV streaming) at both the
generator function level and the HTTP route level. Asynchronous PDF task and
artifact coverage lives in test_pdf_report_task.py.

Task 1 tests (generator-level, no HTTP):
    test_export_json_stream  -- stream_findings_json yields valid JSON array bytes
    test_export_csv_stream   -- stream_findings_csv yields bytes with CSV header
    test_export_streaming_multiple_chunks -- generators yield multiple chunks for >1 row
    test_export_empty_run    -- empty LatestFindingRecord table yields "[]" for JSON

Task 2 tests (HTTP-level, Plan 02):
    test_http_export_json    -- GET /vulnerability/reports/{run_id}?format=json -> 200 application/json
    test_http_export_csv     -- GET /vulnerability/reports/{run_id}?format=csv -> 200 text/csv + Content-Disposition
    test_http_no_format      -- GET /vulnerability/reports/{run_id} (no format) -> ReportSummaryResponse
    test_export_unknown_format   -- GET /vulnerability/reports/{run_id}?format=xml -> 422
    test_export_missing_run_id   -- GET /vulnerability/reports/nonexistent?format=json -> 404
"""
from __future__ import annotations

import csv
import io
import json

import pytest

from aila.modules.vulnerability.reporting.builder import VulnerabilityReportBuilder


# ---------------------------------------------------------------------------
# Task 1: Generator-level tests (no HTTP layer)
# ---------------------------------------------------------------------------


class TestStreamFindingsJson:
    """stream_findings_json yields a valid JSON array from the DB."""

    @pytest.mark.asyncio
    async def test_export_json_stream(self, seeded_findings):
        """Concatenated chunks form a parseable JSON array with correct field keys."""
        from aila.modules.vulnerability.reporting.export_service import stream_findings_json

        chunks = []
        async for chunk in stream_findings_json():
            chunks.append(chunk)

        raw = b"".join(chunks)
        data = json.loads(raw.decode("utf-8"))

        assert isinstance(data, list), "Expected a JSON array"
        assert len(data) == 3, f"Expected 3 findings, got {len(data)}"

        # Check canonical field keys are present
        first = data[0]
        for key in ("host", "cve_id", "criticality", "score", "package_name", "nvd_url"):
            assert key in first, f"Missing key '{key}' in JSON export row"

    @pytest.mark.asyncio
    async def test_export_json_stream_empty(self, test_db):
        """Empty LatestFindingRecord table yields b'[]' as the full output."""
        from aila.modules.vulnerability.reporting.export_service import stream_findings_json

        chunks = []
        async for chunk in stream_findings_json():
            chunks.append(chunk)

        raw = b"".join(chunks)
        data = json.loads(raw.decode("utf-8"))
        assert data == [], f"Expected empty array, got {data!r}"

    @pytest.mark.asyncio
    async def test_export_json_multiple_chunks(self, seeded_findings):
        """Generator yields at least one chunk per row plus bracket chunks."""
        from aila.modules.vulnerability.reporting.export_service import stream_findings_json

        chunks = []
        async for chunk in stream_findings_json():
            chunks.append(chunk)

        # With 3 rows: b"[", row0, b",\n", row1, b",\n", row2, b"]" = 7 chunks minimum
        assert len(chunks) > 1, "Generator must stream multiple chunks, not single-shot"


class TestStreamFindingsCsv:
    """stream_findings_csv yields bytes with CSV header matching FIELDNAMES."""

    @pytest.mark.asyncio
    async def test_export_csv_stream(self, seeded_findings):
        """First chunk contains CSV header matching VulnerabilityReportBuilder.FIELDNAMES."""
        from aila.modules.vulnerability.reporting.export_service import stream_findings_csv

        chunks = []
        async for chunk in stream_findings_csv():
            chunks.append(chunk)

        raw = b"".join(chunks)
        text = raw.decode("utf-8")

        reader = csv.reader(io.StringIO(text))
        header = next(reader)
        assert header == VulnerabilityReportBuilder.FIELDNAMES, (
            f"CSV header mismatch.\nExpected: {VulnerabilityReportBuilder.FIELDNAMES}\nGot: {header}"
        )

    @pytest.mark.asyncio
    async def test_export_csv_has_data_rows(self, seeded_findings):
        """CSV output contains rows for all seeded findings."""
        from aila.modules.vulnerability.reporting.export_service import stream_findings_csv

        chunks = []
        async for chunk in stream_findings_csv():
            chunks.append(chunk)

        raw = b"".join(chunks)
        text = raw.decode("utf-8")

        reader = csv.DictReader(io.StringIO(text))
        rows = list(reader)
        assert len(rows) == 3, f"Expected 3 data rows in CSV, got {len(rows)}"

    @pytest.mark.asyncio
    async def test_export_csv_field_mapping(self, seeded_findings):
        """CSV numeric_score column maps from LatestFindingRecord.score."""
        from aila.modules.vulnerability.reporting.export_service import stream_findings_csv

        chunks = []
        async for chunk in stream_findings_csv():
            chunks.append(chunk)

        raw = b"".join(chunks)
        text = raw.decode("utf-8")

        reader = csv.DictReader(io.StringIO(text))
        rows = list(reader)
        # numeric_score in CSV must be non-empty (mapped from LatestFindingRecord.score)
        for row in rows:
            assert row["numeric_score"] != "", f"numeric_score must be set; row={row}"

    @pytest.mark.asyncio
    async def test_export_csv_empty_table(self, test_db):
        """Empty table yields only the CSV header row (no data rows)."""
        from aila.modules.vulnerability.reporting.export_service import stream_findings_csv

        chunks = []
        async for chunk in stream_findings_csv():
            chunks.append(chunk)

        raw = b"".join(chunks)
        text = raw.decode("utf-8")

        reader = csv.reader(io.StringIO(text))
        rows = list(reader)
        # Only the header row, no data rows
        assert len(rows) == 1, f"Expected only header row for empty table, got {len(rows)} rows"
        assert rows[0] == VulnerabilityReportBuilder.FIELDNAMES


# ---------------------------------------------------------------------------
# Task 2: HTTP-level tests
# ---------------------------------------------------------------------------


class TestExportJsonHttpEndpoint:
    """GET /vulnerability/reports/{run_id}?format=json returns 200 application/json."""

    @pytest.mark.asyncio
    async def test_http_export_json(self, async_client, admin_token, seeded_run, seeded_findings):
        """Returns 200 with Content-Type: application/json and a valid JSON array."""
        resp = await async_client.get(
            "/vulnerability/reports/run-test-001?format=json",
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert resp.status_code == 200, f"Expected 200, got {resp.status_code}: {resp.text}"
        assert "application/json" in resp.headers["content-type"]
        data = resp.json()
        assert isinstance(data, list)

    @pytest.mark.asyncio
    async def test_http_export_json_has_content_disposition(self, async_client, admin_token, seeded_run, seeded_findings):
        """Response includes Content-Disposition: attachment header."""
        resp = await async_client.get(
            "/vulnerability/reports/run-test-001?format=json",
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert resp.status_code == 200
        assert "attachment" in resp.headers.get("content-disposition", ""), (
            f"Missing Content-Disposition attachment header; got: {dict(resp.headers)}"
        )


class TestExportCsvHttpEndpoint:
    """GET /vulnerability/reports/{run_id}?format=csv returns 200 text/csv."""

    @pytest.mark.asyncio
    async def test_http_export_csv(self, async_client, admin_token, seeded_run, seeded_findings):
        """Returns 200 with Content-Type: text/csv and Content-Disposition: attachment."""
        resp = await async_client.get(
            "/vulnerability/reports/run-test-001?format=csv",
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert resp.status_code == 200, f"Expected 200, got {resp.status_code}: {resp.text}"
        assert "text/csv" in resp.headers["content-type"]
        assert "attachment" in resp.headers.get("content-disposition", ""), (
            f"Missing Content-Disposition attachment header; got: {dict(resp.headers)}"
        )

    @pytest.mark.asyncio
    async def test_http_export_csv_has_header_row(self, async_client, admin_token, seeded_run, seeded_findings):
        """Response body starts with the canonical FIELDNAMES header."""
        resp = await async_client.get(
            "/vulnerability/reports/run-test-001?format=csv",
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert resp.status_code == 200
        reader = csv.reader(io.StringIO(resp.text))
        header = next(reader)
        assert header == VulnerabilityReportBuilder.FIELDNAMES, (
            f"CSV header mismatch.\nExpected: {VulnerabilityReportBuilder.FIELDNAMES}\nGot: {header}"
        )


class TestExportBackwardsCompatibility:
    """GET /vulnerability/reports/{run_id} without format returns ReportSummaryResponse."""

    @pytest.mark.asyncio
    async def test_http_no_format_returns_summary(self, async_client, admin_token, seeded_run, seeded_findings):
        """No format param returns existing ReportSummaryResponse shape (backwards-compatible)."""
        resp = await async_client.get(
            "/vulnerability/reports/run-test-001",
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert resp.status_code == 200, f"Expected 200, got {resp.status_code}: {resp.text}"
        payload = resp.json()
        assert "data" in payload
        data = payload["data"]
        assert "run_id" in data
        assert "total_findings" in data
        assert "severity_breakdown" in data
        assert data["run_id"] == "run-test-001"


class TestExportErrorResponses:
    """Error conditions: unknown format -> 422, missing run_id -> 404."""

    @pytest.mark.asyncio
    async def test_export_unknown_format(self, async_client, admin_token, seeded_run):
        """Unknown format param (xml) returns HTTP 422."""
        resp = await async_client.get(
            "/vulnerability/reports/run-test-001?format=xml",
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert resp.status_code == 422, f"Expected 422 for unknown format, got {resp.status_code}"

    @pytest.mark.asyncio
    async def test_export_missing_run_id(self, async_client, admin_token, test_db):
        """Nonexistent run_id with format=json returns HTTP 404."""
        resp = await async_client.get(
            "/vulnerability/reports/nonexistent-run-xyz?format=json",
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert resp.status_code == 404, f"Expected 404 for missing run_id, got {resp.status_code}"
