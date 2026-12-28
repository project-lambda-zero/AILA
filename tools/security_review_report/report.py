"""Reusable dark A4 renderer for Lambda Zero security-review reports."""

from __future__ import annotations

import html
import io
import re
import unicodedata
from collections.abc import Iterable, Sequence
from pathlib import Path
from typing import Any

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import (
    BaseDocTemplate,
    Flowable,
    Frame,
    Image,
    NextPageTemplate,
    PageBreak,
    PageTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
)

from tools.security_review_report.model import SecurityReview

__all__ = ["build_pdf", "output_filename", "write_report"]

BACKGROUND = colors.HexColor("#131314")
SURFACE = colors.HexColor("#1B1B1E")
TEXT = colors.HexColor("#F4F3F6")
MUTED = colors.HexColor("#AAA9B2")
PURPLE = colors.HexColor("#9697F2")
ORANGE = colors.HexColor("#FFB85F")
RULE = colors.HexColor("#36363D")
DEFAULT_LOGO = Path(__file__).resolve().parent / "assets" / "lambda-zero.png"
_METHOD_NOTE = (
    "NIST SP 800-115 sections 8.1–8.3 and the OWASP WSTG Reporting Structure inform this report's "
    "organization of scope, findings, remediation, and follow-up. These sources inform structure only; "
    "neither organization assessed this project."
)
_METHOD_REFERENCES = (
    (
        "NIST SP 800-115, sections 8.1–8.3",
        "https://nvlpubs.nist.gov/nistpubs/Legacy/SP/nistspecialpublication800-115.pdf",
    ),
    ("OWASP WSTG Reporting Structure", "https://wstg.owasp.org/latest/18-Reporting/01-Reporting_Structure/"),
)

_PAGE_WIDTH, _PAGE_HEIGHT = A4
_LEFT = 19 * mm
_RIGHT = 19 * mm
_BODY_TOP = 22 * mm
_BODY_BOTTOM = 19 * mm
_CONTENT_WIDTH = _PAGE_WIDTH - _LEFT - _RIGHT


def _styles() -> dict[str, ParagraphStyle]:
    """Five text roles shared by every report and every page."""
    common = {
        "textColor": TEXT,
        "alignment": TA_LEFT,
        "splitLongWords": True,
        "allowWidows": 0,
        "allowOrphans": 0,
    }
    return {
        "cover": ParagraphStyle(
            "CoverTitle", **common, fontName="Helvetica-Bold", fontSize=30, leading=36, spaceAfter=8 * mm
        ),
        "section": ParagraphStyle(
            "SectionHeading",
            **common,
            fontName="Helvetica-Bold",
            fontSize=18,
            leading=23,
            spaceBefore=5 * mm,
            spaceAfter=3 * mm,
            keepWithNext=True,
        ),
        "subsection": ParagraphStyle(
            "SubsectionHeading",
            **common,
            fontName="Helvetica-Bold",
            fontSize=12.5,
            leading=17,
            spaceBefore=3 * mm,
            spaceAfter=2 * mm,
            keepWithNext=True,
        ),
        "body": ParagraphStyle("Body", **common, fontSize=9.5, leading=15, spaceAfter=2.5 * mm),
        "caption": ParagraphStyle(
            "Caption", **(common | {"textColor": MUTED}), fontSize=8, leading=11, spaceAfter=1.5 * mm
        ),
    }


class _BookmarkParagraph(Paragraph):
    """A visible heading with its PDF outline entry at the same location."""

    def __init__(self, text: str, style: ParagraphStyle, *, key: str, title: str, level: int) -> None:
        super().__init__(text, style)
        self._bookmark_key = key
        self._bookmark_title = title
        self._bookmark_level = level

    def draw(self) -> None:
        self.canv.bookmarkPage(self._bookmark_key)
        self.canv.addOutlineEntry(self._bookmark_title, self._bookmark_key, level=self._bookmark_level, closed=False)
        super().draw()


def _escape(value: str) -> str:
    """Treat all YAML values as text, never as ReportLab markup."""
    return html.escape(value, quote=True).replace("\n", "<br/>")


def _link(label: str, url: str) -> str:
    return f'<link href="{html.escape(url, quote=True)}" color="#9697F2">{_escape(label)}</link>'


def _para(value: str, style: ParagraphStyle) -> Paragraph:
    return Paragraph(_escape(value), style)


def _label(value: str, styles: dict[str, ParagraphStyle]) -> Paragraph:
    return Paragraph(f'<font color="#9697F2"><b>{_escape(value.upper())}</b></font>', styles["caption"])


def _section(
    story: list[Flowable],
    title: str,
    key: str,
    styles: dict[str, ParagraphStyle],
    *,
    level: int = 0,
    role: str = "section",
) -> None:
    story.append(_BookmarkParagraph(_escape(title), styles[role], key=key, title=title, level=level))


def _bullets(items: Iterable[str], styles: dict[str, ParagraphStyle]) -> list[Paragraph]:
    return [Paragraph(_escape(item), styles["body"], bulletText="•") for item in items]


def _table(
    headers: Sequence[str],
    rows: Sequence[Sequence[str]],
    widths: Sequence[float],
    styles: dict[str, ParagraphStyle],
    *,
    links: dict[tuple[int, int], str] | None = None,
    compact: bool = False,
) -> Table:
    """Wrapped table cells, repeated headings, and restrained rules."""
    link_map = links or {}
    cell_style = (
        ParagraphStyle("CompactTableCell", parent=styles["caption"], leading=10, spaceAfter=0)
        if compact
        else styles["body"]
    )
    vertical_padding = 0.65 * mm if compact else 2 * mm
    data: list[list[Paragraph]] = [[Paragraph(f"<b>{_escape(header)}</b>", styles["caption"]) for header in headers]]
    for row_index, row in enumerate(rows):
        rendered: list[Paragraph] = []
        for column_index, value in enumerate(row):
            url = link_map.get((row_index, column_index))
            if url is not None:
                markup = _link(value, url)
            else:
                markup = _escape(value)
                if compact:
                    markup = f'<font color="#F4F3F6">{markup}</font>'
            rendered.append(Paragraph(markup, cell_style))
        data.append(rendered)
    table = Table(data, colWidths=list(widths), repeatRows=1, hAlign="LEFT", splitByRow=True)
    table.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 3 * mm),
                ("TOPPADDING", (0, 0), (-1, -1), vertical_padding),
                ("BOTTOMPADDING", (0, 0), (-1, -1), vertical_padding),
                ("LINEBELOW", (0, 0), (-1, 0), 0.7, PURPLE),
                ("LINEBELOW", (0, 1), (-1, -1), 0.25, RULE),
            ]
        )
    )
    return table


def _draw_background(canvas: Any) -> None:
    canvas.saveState()
    canvas.setFillColor(BACKGROUND)
    canvas.rect(0, 0, _PAGE_WIDTH, _PAGE_HEIGHT, fill=1, stroke=0)
    canvas.restoreState()


def _cover_page(canvas: Any, _doc: _ReportDocument) -> None:
    _draw_background(canvas)


def _body_page(canvas: Any, doc: _ReportDocument) -> None:
    _draw_background(canvas)
    canvas.saveState()
    canvas.setStrokeColor(RULE)
    canvas.setLineWidth(0.35)
    canvas.line(_LEFT, _PAGE_HEIGHT - 15 * mm, _PAGE_WIDTH - _RIGHT, _PAGE_HEIGHT - 15 * mm)
    canvas.setFont("Helvetica", 8)
    canvas.setFillColor(MUTED)
    canvas.drawString(_LEFT, _PAGE_HEIGHT - 12 * mm, doc.project_name)
    canvas.drawRightString(_PAGE_WIDTH - _RIGHT, _PAGE_HEIGHT - 12 * mm, "SECURITY REVIEW")
    canvas.line(_LEFT, 13 * mm, _PAGE_WIDTH - _RIGHT, 13 * mm)
    canvas.drawString(_LEFT, 9 * mm, doc.document_id)
    canvas.drawRightString(_PAGE_WIDTH - _RIGHT, 9 * mm, str(canvas.getPageNumber()))
    canvas.restoreState()


class _ReportDocument(BaseDocTemplate):
    def __init__(self, buffer: io.BytesIO, report: SecurityReview) -> None:
        super().__init__(
            buffer,
            pagesize=A4,
            leftMargin=_LEFT,
            rightMargin=_RIGHT,
            topMargin=_BODY_TOP,
            bottomMargin=_BODY_BOTTOM,
            title=f"{report.project} — Security Review Report",
            author="Lambda Zero",
            subject=report.assessment.title,
            creator="Lambda Zero security-review report renderer",
            keywords=f"security review, {report.project}, {report.document_id}",
        )
        self.project_name = report.project
        self.document_id = report.document_id
        cover_frame = Frame(
            22 * mm,
            18 * mm,
            _PAGE_WIDTH - 44 * mm,
            _PAGE_HEIGHT - 36 * mm,
            id="cover-frame",
            leftPadding=0,
            rightPadding=0,
            topPadding=0,
            bottomPadding=0,
        )
        body_frame = Frame(
            _LEFT,
            _BODY_BOTTOM,
            _CONTENT_WIDTH,
            _PAGE_HEIGHT - _BODY_TOP - _BODY_BOTTOM,
            id="body-frame",
            leftPadding=0,
            rightPadding=0,
            topPadding=0,
            bottomPadding=0,
        )
        self.addPageTemplates(
            [
                PageTemplate(id="cover", frames=[cover_frame], onPage=_cover_page),
                PageTemplate(id="body", frames=[body_frame], onPage=_body_page),
            ]
        )


def _cover(report: SecurityReview, styles: dict[str, ParagraphStyle], logo_path: Path) -> list[Flowable]:
    logo = Image(str(logo_path))
    logo.drawWidth = 31 * mm
    logo.drawHeight = 31 * mm * logo.imageHeight / logo.imageWidth
    logo.hAlign = "LEFT"
    wordmark = Paragraph("LAMBDA ZERO", styles["subsection"])
    metadata = Table(
        [
            [_para("Assessment date", styles["caption"]), _para(report.review_date, styles["body"])],
            [_para("Document ID", styles["caption"]), _para(report.document_id, styles["body"])],
            [_para("Report version", styles["caption"]), _para(report.report_version, styles["body"])],
            [_para("Classification", styles["caption"]), _para(report.classification, styles["body"])],
        ],
        colWidths=[42 * mm, 105 * mm],
        hAlign="LEFT",
    )
    metadata.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 3 * mm),
                ("TOPPADDING", (0, 0), (-1, -1), 1.2 * mm),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 1.2 * mm),
            ]
        )
    )
    return [
        Spacer(1, 8 * mm),
        logo,
        Spacer(1, 2 * mm),
        wordmark,
        Spacer(1, 22 * mm),
        _BookmarkParagraph(
            _escape(report.project), styles["cover"], key="cover", title=f"{report.project} — Cover", level=0
        ),
        _para("Security Review Report", styles["section"]),
        Spacer(1, 2 * mm),
        _para(report.assessment.title, styles["subsection"]),
        Spacer(1, 8 * mm),
        metadata,
        NextPageTemplate("body"),
        PageBreak(),
    ]


def _story(report: SecurityReview, styles: dict[str, ParagraphStyle], logo_path: Path) -> list[Flowable]:
    story = _cover(report, styles, logo_path)

    _section(story, "Solution overview", "solution-overview", styles)
    story.append(_para(report.solution.tagline, styles["subsection"]))
    story.append(_para(report.solution.overview, styles["body"]))
    story.append(_label("Who it serves", styles))
    if isinstance(report.solution.users, list):
        story.extend(_bullets(report.solution.users, styles))
    else:
        story.append(_para(report.solution.users, styles["body"]))
    story.append(
        _table(
            ["Component", "Purpose"],
            [[component.name, component.description] for component in report.solution.components],
            [45 * mm, _CONTENT_WIDTH - 45 * mm],
            styles,
        )
    )

    _section(story, "Assessment", "assessment", styles)
    story.append(_para(report.assessment.title, styles["subsection"]))
    for label, value in [
        ("Review period", report.assessment.period),
        ("Objective", report.assessment.objective),
        ("Conclusion", report.assessment.conclusion),
        ("Status", report.assessment.status),
    ]:
        story.append(_label(label, styles))
        story.append(_para(value, styles["body"]))

    _section(story, "Scope, methods, and limitations", "scope", styles)
    for label, items in [
        ("Included", report.scope.included),
        ("Excluded", report.scope.excluded),
        ("Methods", report.scope.methods),
        ("Limitations", report.scope.limitations),
    ]:
        story.append(_para(label, styles["subsection"]))
        story.extend(_bullets(items, styles))
    story.append(_label("Reporting method", styles))
    story.append(_para(_METHOD_NOTE, styles["caption"]))

    reference_labels = {reference.url: reference.label for reference in report.references}
    source_labels: dict[str, str] = {}
    _section(story, "Findings", "findings", styles)
    if report.findings:
        story.append(
            _table(
                ["ID", "Finding", "Status", "Component"],
                [[finding.id, finding.title, finding.status, finding.component] for finding in report.findings],
                [27 * mm, 67 * mm, 30 * mm, _CONTENT_WIDTH - 124 * mm],
                styles,
            )
        )
        for index, finding in enumerate(report.findings, start=1):
            title = f"{finding.id} · {finding.title}"
            _section(story, title, f"finding-{index}", styles, level=1, role="subsection")
            details = Table(
                [
                    [
                        _para("Category", styles["caption"]),
                        _para(finding.category, styles["body"]),
                        _para("Status", styles["caption"]),
                        _para(finding.status, styles["body"]),
                    ],
                    [
                        _para("Discovered", styles["caption"]),
                        _para(finding.discovered or "—", styles["body"]),
                        _para("Fixed", styles["caption"]),
                        _para(finding.fixed or "—", styles["body"]),
                    ],
                    [_para("Component", styles["caption"]), _para(finding.component, styles["body"]), "", ""],
                ],
                colWidths=[25 * mm, 62 * mm, 22 * mm, _CONTENT_WIDTH - 109 * mm],
                hAlign="LEFT",
            )
            details.setStyle(
                TableStyle(
                    [
                        ("VALIGN", (0, 0), (-1, -1), "TOP"),
                        ("LEFTPADDING", (0, 0), (-1, -1), 0),
                        ("RIGHTPADDING", (0, 0), (-1, -1), 2 * mm),
                        ("TOPPADDING", (0, 0), (-1, -1), 1 * mm),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 1 * mm),
                        ("SPAN", (1, 2), (3, 2)),
                    ]
                )
            )
            story.append(details)
            for label, value in [
                ("Problem", finding.problem),
                ("Resolution", finding.resolution),
                ("Verification", finding.verification),
                ("Residual limitation", finding.residual),
            ]:
                story.append(_label(label, styles))
                story.append(_para(value, styles["body"]))
            if finding.references:
                story.append(_label("Finding references", styles))
                for url in finding.references:
                    label = reference_labels.get(url)
                    if label is None:
                        if url not in source_labels:
                            source_labels[url] = f"Source {len(source_labels) + 1}"
                        label = source_labels[url]
                    story.append(Paragraph(_link(label, url), styles["caption"]))
    else:
        story.append(_para("No findings were supplied for this review.", styles["body"]))

    _section(story, "Review cadence", "cadence", styles)
    story.append(_label("Current cadence", styles))
    story.append(_para(report.cadence.current, styles["body"]))
    story.append(_label("Next review", styles))
    story.append(_para(report.cadence.next_review, styles["body"]))
    if report.cadence.recommendations:
        story.append(_label("Recommendations", styles))
        story.extend(_bullets(report.cadence.recommendations, styles))

    if report.evidence:
        _section(story, "Evidence", "evidence", styles)
        rows = [[item.label, item.date, "Open evidence"] for item in report.evidence]
        links = {(index, 2): item.url for index, item in enumerate(report.evidence)}
        story.append(
            _table(
                ["Evidence", "Date", "Location"],
                rows,
                [57 * mm, 27 * mm, _CONTENT_WIDTH - 84 * mm],
                styles,
                links=links,
            )
        )

    _section(story, "References", "references", styles)
    references = [*_METHOD_REFERENCES, *((item.label, item.url) for item in report.references)]
    for label, url in references:
        story.append(Paragraph(_link(label, url), styles["body"]))

    _section(story, "Glossary", "glossary", styles)
    if report.glossary:
        story.append(
            _table(
                ["Term", "Definition"],
                [[entry.term, entry.definition] for entry in report.glossary],
                [36 * mm, _CONTENT_WIDTH - 36 * mm],
                styles,
                compact=True,
            )
        )
    else:
        story.append(_para("No glossary entries were supplied.", styles["body"]))
    return story


def build_pdf(report: SecurityReview, *, logo_path: str | Path = DEFAULT_LOGO) -> bytes:
    """Render one validated report to an A4 PDF in memory."""
    logo = Path(logo_path)
    if not logo.is_file():
        raise FileNotFoundError(f"Lambda Zero logo not found: {logo}")
    buffer = io.BytesIO()
    document = _ReportDocument(buffer, report)
    document.build(_story(report, _styles(), logo))
    return buffer.getvalue()


def output_filename(report: SecurityReview) -> str:
    """Return the stable, filesystem-safe name for a project's report."""
    normalized = unicodedata.normalize("NFKD", report.project).encode("ascii", "ignore").decode("ascii")
    slug = re.sub(r"[^a-z0-9]+", "-", normalized.lower()).strip("-")
    if not slug:
        raise ValueError("project must contain at least one ASCII letter or digit for output naming")
    return f"{slug}-security-review-{report.review_date}.pdf"


def write_report(
    report: SecurityReview,
    output_dir: str | Path,
    *,
    logo_path: str | Path = DEFAULT_LOGO,
) -> Path:
    """Build and write one project report without combining projects."""
    destination = Path(output_dir)
    destination.mkdir(parents=True, exist_ok=True)
    output_path = destination / output_filename(report)
    output_path.write_bytes(build_pdf(report, logo_path=logo_path))
    return output_path
