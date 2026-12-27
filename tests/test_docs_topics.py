"""Unit tests for the read-only docs router helpers (req 29).

Pure-function tests: no TestClient, no DB, no auth fixtures. Exercises the
allow-list lookup, path escape rejection, and body read.
"""
from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import HTTPException

from aila.api.routers.docs import (
    available_topics,
    read_docs_topic,
    read_topic_body,
    resolve_topic_path,
)

_REQUIRED_SLUGS: frozenset[str] = frozenset(
    {
        "quick-start",
        "architecture",
        "module-standard",
        "frontend-module-standard",
        "module-tutorial",
        "golden-rules",
        "workflow-guide",
        "security-model",
        "honesty-audit",
        "deployment",
        "sse-guide",
        "task-queue-ops",
        "chat-operations",
        "icuhub-onboarding",
        "env-vars",
        "api-errors",
        "changelog",
    }
)


def test_available_topics_includes_required_slugs() -> None:
    topics = available_topics()
    slugs = {t.slug for t in topics}
    missing = _REQUIRED_SLUGS - slugs
    assert not missing, f"missing required slugs: {sorted(missing)}"
    for topic in topics:
        assert topic.title, f"empty title for slug={topic.slug!r}"


def test_available_topics_all_resolve_to_files() -> None:
    for topic in available_topics():
        path = resolve_topic_path(topic.slug)
        assert path is not None, f"resolve_topic_path({topic.slug!r}) returned None"
        assert path.is_file(), f"resolved path is not a file: {path}"


def test_runtime_image_copies_docs_and_changelog() -> None:
    root = Path(__file__).resolve().parents[1]
    dockerfile = (root / "Dockerfile").read_text(encoding="utf-8")
    ignored = {line.strip() for line in (root / ".dockerignore").read_text(encoding="utf-8").splitlines()}

    assert "COPY docs/ ./docs/" in dockerfile
    copy_lines = [line.split() for line in dockerfile.splitlines() if line.startswith("COPY ")]
    required = {"pyproject.toml", "README.md", "CHANGELOG.md", "./"}
    assert any(required.issubset(parts) for parts in copy_lines)
    assert "docs/" not in ignored
    assert "pnpm-lock.yaml" not in ignored


def test_resolve_topic_path_rejects_unknown_and_escape_keys() -> None:
    hostile_keys = (
        "does-not-exist",
        "..",
        "../etc/passwd",
        "docs/MODULE_STANDARD.md",
        "%2e%2e%2fetc%2fpasswd",
        "../../pyproject.toml",
    )
    for key in hostile_keys:
        assert resolve_topic_path(key) is None, f"expected None for key={key!r}"


def test_read_topic_body_rejects_escape_key() -> None:
    assert read_topic_body("../etc/passwd") is None


@pytest.mark.asyncio
async def test_read_docs_topic_serves_repo_content_for_every_registered_slug() -> None:
    for topic in available_topics():
        path = resolve_topic_path(topic.slug)
        assert path is not None
        response = await read_docs_topic(topic.slug)
        assert response.data.slug == topic.slug
        assert response.data.title == topic.title
        assert response.data.body == path.read_text(encoding="utf-8")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "slug",
    (
        "does-not-exist",
        "..",
        "../etc/passwd",
        "docs/MODULE_STANDARD.md",
        "%2e%2e%2fetc%2fpasswd",
        "../../pyproject.toml",
    ),
)
async def test_read_docs_topic_returns_404_for_unknown_and_traversal_slugs(slug: str) -> None:
    with pytest.raises(HTTPException) as caught:
        await read_docs_topic(slug)
    assert caught.value.status_code == 404
