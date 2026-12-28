from __future__ import annotations

from typing import Any

import pytest


@pytest.fixture
def payload() -> dict[str, Any]:
    """Minimal valid content; tests extend it only to exercise their behavior."""
    return {
        "schema_version": 1,
        "project": "Example Project",
        "document_id": "LZ-EXAMPLE-2026-001",
        "report_version": "1.0",
        "review_date": "2026-12-27",
        "classification": "Confidential",
        "solution": {
            "tagline": "A concise description of the reviewed solution.",
            "overview": "The solution helps operators review structured security evidence.",
            "users": ["Security engineers", "Engineering managers"],
            "components": [
                {"name": "Console", "description": "Presents review status and supporting evidence."},
                {"name": "Evidence store", "description": "Retains scoped artifacts for later verification."},
            ],
        },
        "assessment": {
            "title": "Point-in-time security review",
            "period": "2026-12-20 to 2026-12-27",
            "objective": "Review the supplied scope and document evidence-supported remediation.",
            "conclusion": "The supplied evidence supports the findings and limitations in this report.",
            "status": "Complete for the stated scope",
        },
        "scope": {
            "included": ["Console and evidence-store source supplied for review."],
            "excluded": ["Production infrastructure and third-party hosting."],
            "methods": ["Source review and focused local verification."],
            "limitations": ["No production access or live exploitation was performed."],
        },
        "findings": [
            {
                "id": "EX-001",
                "title": "Example finding with a bounded resolution",
                "category": "Access control",
                "status": "Resolved",
                "discovered": "2026-12-21",
                "fixed": "2026-12-26",
                "component": "Console",
                "problem": "A scoped control did not enforce the intended boundary.",
                "resolution": "The enforcement point now applies the boundary before the operation.",
                "verification": "The original local reproduction and a regression check now reject the operation.",
                "residual": "Verification covers the supplied source and local test environment only.",
                "references": ["https://example.com/findings/EX-001?a=1&b=2"],
            }
        ],
        "cadence": {
            "current": "Point-in-time review; no recurring scanning is implied.",
            "next_review": "After material scope or remediation changes.",
            "recommendations": ["Retest resolved findings against their original reproduction paths."],
        },
        "evidence": [
            {"label": "Local verification record", "date": "2026-12-26", "url": "https://example.com/evidence/1"}
        ],
        "glossary": [
            {"term": "Residual limitation", "definition": "A boundary that remains after the recorded verification."}
        ],
        "references": [{"label": "Project review record", "url": "https://example.com/review"}],
    }
