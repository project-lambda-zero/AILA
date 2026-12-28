from __future__ import annotations

import copy
import io
from pathlib import Path
from typing import Any

import pytest
import yaml
from pydantic import ValidationError
from pypdf import PdfReader
from pypdf.generic import ContentStream

from tools.security_review_report.build import build_reports, main
from tools.security_review_report.model import SecurityReview, load_report
from tools.security_review_report.report import build_pdf, output_filename, write_report

_EXPECTED_BACKGROUND = (19 / 255, 19 / 255, 20 / 255)


def _reader(pdf: bytes) -> PdfReader:
    return PdfReader(io.BytesIO(pdf))


def _text(pdf: bytes) -> str:
    return "\n".join(page.extract_text() or "" for page in _reader(pdf).pages)


def _outline_titles(reader: PdfReader) -> list[str]:
    titles: list[str] = []

    def walk(items: list[object]) -> None:
        for item in items:
            if isinstance(item, list):
                walk(item)
            else:
                title = getattr(item, "title", None)
                if title is not None:
                    titles.append(str(title))

    walk(list(reader.outline))
    return titles


def _link_uris(reader: PdfReader) -> list[str]:
    uris: list[str] = []
    for page in reader.pages:
        for reference in page.get("/Annots", []):
            annotation = reference.get_object()
            action = annotation.get("/A")
            if action is not None:
                action = action.get_object()
                uri = action.get("/URI")
                if uri is not None:
                    uris.append(str(uri))
    return uris


def test_schema_rejects_unknown_missing_and_duplicate_fields(payload: dict[str, Any]) -> None:
    unknown = copy.deepcopy(payload)
    unknown["scope"]["scanner_dump"] = "not part of the contract"
    with pytest.raises(ValidationError, match="extra_forbidden"):
        SecurityReview.model_validate(unknown)

    missing = copy.deepcopy(payload)
    del missing["findings"][0]["verification"]
    with pytest.raises(ValidationError, match="verification"):
        SecurityReview.model_validate(missing)

    duplicate = copy.deepcopy(payload)
    duplicate["findings"].append(copy.deepcopy(duplicate["findings"][0]))
    with pytest.raises(ValidationError, match="finding ids must be unique"):
        SecurityReview.model_validate(duplicate)

    nullable = copy.deepcopy(payload)
    nullable["findings"][0].update({"discovered": None, "fixed": None, "references": []})
    parsed = SecurityReview.model_validate(nullable)
    assert parsed.findings[0].discovered is None
    assert parsed.findings[0].fixed is None
    assert parsed.findings[0].references == []


def test_yaml_dates_users_and_human_discovery_date_are_supported(payload: dict[str, Any], tmp_path: Path) -> None:
    payload["solution"]["users"] = "Security and engineering reviewers"
    payload["findings"][0]["discovered"] = "Not established"
    content = tmp_path / "review.yaml"
    serialized = yaml.safe_dump(payload, sort_keys=False)
    serialized = serialized.replace("review_date: '2026-12-27'", "review_date: 2026-12-27")
    content.write_text(serialized, encoding="utf-8")

    report = load_report(content)
    assert report.review_date == "2026-12-27"
    assert report.solution.users == "Security and engineering reviewers"
    assert report.findings[0].discovered == "Not established"
    assert "Not established" in _text(build_pdf(report))


def test_pdf_has_dark_pages_metadata_bookmarks_logo_and_methodology(payload: dict[str, Any]) -> None:
    payload["findings"][0]["problem"] = (
        "The scoped boundary was not applied consistently. "
        + "The reviewed path preserves this evidence-supported conclusion. " * 35
    )
    payload["glossary"].append(
        {"term": "Final rendered marker", "definition": "This last entry confirms that content reaches the final page."}
    )
    pdf = build_pdf(SecurityReview.model_validate(payload))
    reader = _reader(pdf)

    assert len(reader.pages) >= 3
    assert reader.metadata is not None
    assert reader.metadata.title == "Example Project — Security Review Report"
    assert reader.metadata.author == "Lambda Zero"
    assert reader.metadata.subject == "Point-in-time security review"

    for page in reader.pages:
        operations = ContentStream(page.get_contents(), reader).operations
        fills = [operands for operands, operator in operations if operator == b"rg"]
        assert any(
            len(fill) == 3
            and all(abs(float(value) - expected) < 0.0001 for value, expected in zip(fill, _EXPECTED_BACKGROUND))
            for fill in fills
        ), "every page must paint the #131314 background"
        assert round(float(page.mediabox.width), 1) == 595.3
        assert round(float(page.mediabox.height), 1) == 841.9

    resources: Any = reader.pages[0]["/Resources"].get_object()
    cover_images: Any = resources.get("/XObject", {})
    assert any(item.get_object().get("/Subtype") == "/Image" for item in cover_images.values())
    titles = _outline_titles(reader)
    for title in (
        "Example Project — Cover",
        "Solution overview",
        "Findings",
        "EX-001 · Example finding with a bounded resolution",
        "References",
        "Glossary",
    ):
        assert title in titles

    text = _text(pdf)
    assert "REPORTING METHOD" in text
    assert "These sources inform structure only" in text
    assert "neither organization assessed this project" in text
    assert "NIST SP 800-115" in text
    assert "OWASP WSTG Reporting Structure" in text
    assert "Final rendered marker" in text
    assert "This last entry confirms that content reaches the final page." in text


def test_escaping_long_wrapping_and_clickable_references(payload: dict[str, Any]) -> None:
    long_token = "Wrap" + "X" * 430 + "End"
    payload["findings"][0]["title"] = 'A <script>alert("x")</script> & B'
    payload["findings"][0]["resolution"] = long_token
    payload["glossary"][0]["definition"] = "Literal <b>markup</b> & text must remain readable."
    pdf = build_pdf(SecurityReview.model_validate(payload))
    text = _text(pdf)
    compact_text = "".join(text.split())

    assert 'A <script>alert("x")</script> & B' in " ".join(text.split())
    assert "Literal <b>markup</b> & text must remain readable." in " ".join(text.split())
    assert long_token in compact_text
    assert "Source 1" in text
    assert "Open evidence" in text
    assert "https://" not in text

    uris = _link_uris(_reader(pdf))
    assert "https://example.com/findings/EX-001?a=1&b=2" in uris
    assert "https://example.com/evidence/1" in uris
    assert "https://example.com/review" in uris
    assert "https://nvlpubs.nist.gov/nistpubs/Legacy/SP/nistspecialpublication800-115.pdf" in uris
    assert "https://wstg.owasp.org/latest/18-Reporting/01-Reporting_Structure/" in uris


def test_glossary_evidence_and_project_reference_rendering(payload: dict[str, Any]) -> None:
    payload["references"].append({"label": "Finding review source", "url": payload["findings"][0]["references"][0]})
    text = " ".join(_text(build_pdf(SecurityReview.model_validate(payload))).split())
    assert "Term Definition" in text
    assert "Residual limitation A boundary that remains after the recorded verification." in text
    assert "Local verification record 2026-12-26 Open evidence" in text
    assert "Project review record" in text
    assert "Finding review source" in text
    assert "https://" not in text


def test_glossary_table_repeats_its_header_across_pages(payload: dict[str, Any]) -> None:
    payload["glossary"] = [
        {
            "term": f"Term {index}",
            "definition": "A wrapped definition that provides enough context for a reader to understand the term. " * 2,
        }
        for index in range(80)
    ]
    reader = _reader(build_pdf(SecurityReview.model_validate(payload)))
    page_texts = [" ".join((page.extract_text() or "").split()) for page in reader.pages]
    assert sum("Term Definition" in text for text in page_texts) >= 2
    assert "Term 79" in page_texts[-1]


def test_cli_builds_separate_deterministically_named_project_pdfs(payload: dict[str, Any], tmp_path: Path) -> None:
    content = tmp_path / "input"
    content.mkdir()
    first = copy.deepcopy(payload)
    first["project"] = "AILA"
    second = copy.deepcopy(payload)
    second["project"] = "MCP / Audit"
    second["document_id"] = "LZ-MCP-2026-001"
    (content / "one.yaml").write_text(yaml.safe_dump(first), encoding="utf-8")
    (content / "two.yml").write_text(yaml.safe_dump(second), encoding="utf-8")
    output = tmp_path / "output"

    assert main([str(content), "--output-dir", str(output)]) == 0
    assert sorted(path.name for path in output.iterdir()) == [
        "aila-security-review-2026-12-27.pdf",
        "mcp-audit-security-review-2026-12-27.pdf",
    ]
    assert all(len(PdfReader(path).pages) >= 3 for path in output.iterdir())


def test_single_file_api_and_cli_output_naming(payload: dict[str, Any], tmp_path: Path) -> None:
    report = SecurityReview.model_validate(payload)
    assert output_filename(report) == "example-project-security-review-2026-12-27.pdf"
    direct = write_report(report, tmp_path / "direct")
    assert direct.name == output_filename(report)
    assert direct.read_bytes().startswith(b"%PDF-")

    content = tmp_path / "single.yaml"
    content.write_text(yaml.safe_dump(payload), encoding="utf-8")
    outputs = build_reports(content, tmp_path / "cli")
    assert [path.name for path in outputs] == [output_filename(report)]
