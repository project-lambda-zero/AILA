"""Strict YAML content models for standalone security-review reports."""

from __future__ import annotations

from datetime import date
from pathlib import Path
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit

import yaml
from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

__all__ = ["SecurityReview", "load_report"]

NonEmptyStr = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


def _validate_iso_date(value: str) -> str:
    """Keep report dates stable and reject impossible calendar dates."""
    if len(value) != 10 or value[4] != "-" or value[7] != "-":
        raise ValueError("expected an ISO date in YYYY-MM-DD format")
    try:
        parsed = date.fromisoformat(value)
    except ValueError as exc:
        raise ValueError("expected a valid ISO calendar date") from exc
    if parsed.isoformat() != value:
        raise ValueError("expected an ISO date in YYYY-MM-DD format")
    return value


def _validate_http_url(value: str) -> str:
    """Accept only links a PDF viewer can open as web references."""
    try:
        parsed = urlsplit(value)
    except ValueError as exc:
        raise ValueError("expected a valid HTTP(S) URL") from exc
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("expected an absolute HTTP(S) URL")
    if any(character.isspace() for character in value):
        raise ValueError("URLs cannot contain whitespace")
    return value


IsoDate = Annotated[NonEmptyStr, AfterValidator(_validate_iso_date)]
WebUrl = Annotated[NonEmptyStr, AfterValidator(_validate_http_url)]


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Component(_StrictModel):
    name: NonEmptyStr
    description: NonEmptyStr


class Solution(_StrictModel):
    tagline: NonEmptyStr
    overview: NonEmptyStr
    users: NonEmptyStr | list[NonEmptyStr]
    components: list[Component] = Field(min_length=1)


class Assessment(_StrictModel):
    title: NonEmptyStr
    period: NonEmptyStr
    objective: NonEmptyStr
    conclusion: NonEmptyStr
    status: NonEmptyStr


class Scope(_StrictModel):
    included: list[NonEmptyStr]
    excluded: list[NonEmptyStr]
    methods: list[NonEmptyStr]
    limitations: list[NonEmptyStr]


class Finding(_StrictModel):
    id: NonEmptyStr
    title: NonEmptyStr
    category: NonEmptyStr
    status: NonEmptyStr
    discovered: NonEmptyStr | None
    fixed: IsoDate | None
    component: NonEmptyStr
    problem: NonEmptyStr
    resolution: NonEmptyStr
    verification: NonEmptyStr
    residual: NonEmptyStr
    references: list[WebUrl]


class Cadence(_StrictModel):
    current: NonEmptyStr
    next_review: NonEmptyStr
    recommendations: list[NonEmptyStr]


class Evidence(_StrictModel):
    label: NonEmptyStr
    date: IsoDate
    url: WebUrl


class GlossaryEntry(_StrictModel):
    term: NonEmptyStr
    definition: NonEmptyStr


class Reference(_StrictModel):
    label: NonEmptyStr
    url: WebUrl


class SecurityReview(_StrictModel):
    """Complete, renderer-independent content for one project report."""

    schema_version: Literal[1]
    project: NonEmptyStr
    document_id: NonEmptyStr
    report_version: NonEmptyStr
    review_date: IsoDate
    classification: NonEmptyStr
    solution: Solution
    assessment: Assessment
    scope: Scope
    findings: list[Finding]
    cadence: Cadence
    evidence: list[Evidence]
    glossary: list[GlossaryEntry]
    references: list[Reference]

    @model_validator(mode="after")
    def finding_ids_are_stable_and_unique(self) -> SecurityReview:
        identifiers = [finding.id for finding in self.findings]
        if len(identifiers) != len(set(identifiers)):
            raise ValueError("finding ids must be unique within a report")
        return self


class _ReportLoader(yaml.SafeLoader):
    """Safe YAML loader that leaves ISO dates as strings."""


_ReportLoader.yaml_implicit_resolvers = {
    key: [(tag, regexp) for tag, regexp in resolvers if tag != "tag:yaml.org,2002:timestamp"]
    for key, resolvers in yaml.SafeLoader.yaml_implicit_resolvers.items()
}


def load_report(path: str | Path) -> SecurityReview:
    """Load and strictly validate one UTF-8 YAML report definition."""
    source = Path(path)
    with source.open("r", encoding="utf-8") as handle:
        try:
            payload: Any = yaml.load(handle, Loader=_ReportLoader)
        except yaml.YAMLError as exc:
            raise ValueError(f"Invalid YAML in {source}: {exc}") from exc
    if not isinstance(payload, dict):
        raise ValueError(f"Report content in {source} must be a YAML mapping")
    return SecurityReview.model_validate(payload)
