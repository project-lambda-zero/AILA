"""Deterministic lexical indexing and lazy caller-scoped semantic ranking.

Operation search deliberately defaults to local MiniLM rather than the
knowledge service's higher-quality BGE model: compact 4 KiB documents and
MiniLM batches keep interactive discovery responsive. This is an explicit
latency/quality tradeoff and does not change knowledge embedding configuration.
"""
from __future__ import annotations

import hashlib
import json
import math
import re
from collections import OrderedDict
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from functools import partial
from typing import Any, Protocol, runtime_checkable

from aila.platform.mcp.icuhub_safety import redact_icuhub_sensitive
from aila.platform.services.embedding import EmbeddingProvider, resolve_provider

from .models import OperationContext, OperationDescriptor

__all__ = [
    "LexicalMatch",
    "SemanticOperationSearch",
    "SemanticRanking",
    "SemanticUnavailableError",
    "lexical_match",
    "operation_document",
    "query_tokens",
]

_CAMEL_BOUNDARY = re.compile(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])")
_NON_TOKEN = re.compile(r"[^a-z0-9]+")
_STOPWORDS = frozenset({
    "a", "an", "and", "are", "can", "do", "for", "in", "is", "me",
    "my", "of", "on", "or", "show", "the", "to", "what", "with", "you",
})
_EMBEDDING_ERRORS = (
    AttributeError,
    ImportError,
    OSError,
    RuntimeError,
    TimeoutError,
    TypeError,
    ValueError,
)
_MAX_CACHE_ENTRIES = 2048
_EMBEDDING_BATCH_SIZE = 16
_SEMANTIC_DOCUMENT_CHARS = 4096


@runtime_checkable
class _BatchEmbeddingProvider(Protocol):
    async def encode_batch(self, texts: list[str]) -> list[list[float]]: ...


def query_tokens(value: str) -> tuple[str, ...]:
    """Tokenize whitespace, punctuation, camelCase, dots, and underscores."""

    tokens: list[str] = []
    for part in _CAMEL_BOUNDARY.sub(" ", value).casefold().split():
        for token in _NON_TOKEN.split(part):
            if len(token) >= 2 and token not in _STOPWORDS and token not in tokens:
                tokens.append(token)
    return tuple(tokens)


def _example_text(value: Any, *, depth: int = 0) -> Iterable[str]:
    if depth > 8:
        return
    if isinstance(value, Mapping):
        for key, item in list(value.items())[:64]:
            yield str(key)[:200]
            yield from _example_text(item, depth=depth + 1)
    elif isinstance(value, list):
        for item in value[:32]:
            yield from _example_text(item, depth=depth + 1)
    elif isinstance(value, (str, int, float, bool)):
        yield str(value)[:500]


def _schema_text(schema: Any) -> Iterable[str]:
    """Yield bounded schema metadata without traversing unbounded documents."""

    pending: list[tuple[Any, int]] = [(schema, 0)]
    visited = 0
    while pending and visited < 512:
        value, depth = pending.pop()
        visited += 1
        if depth > 12:
            continue
        if isinstance(value, Mapping):
            for key in ("title", "description", "format"):
                text = value.get(key)
                if isinstance(text, str) and text:
                    yield text[:500]
            for key in ("enum", "const", "examples"):
                examples = value.get(key)
                if isinstance(examples, list):
                    for example in examples[:16]:
                        yield from _example_text(example)
                elif isinstance(examples, (str, int, float, bool)):
                    yield str(examples)[:500]
            properties = value.get("properties")
            if isinstance(properties, Mapping):
                for name in list(properties)[:128]:
                    if isinstance(name, str):
                        yield name[:200]
            for child in value.values():
                if isinstance(child, (Mapping, list)):
                    pending.append((child, depth + 1))
        elif isinstance(value, list):
            for child in value[:64]:
                if isinstance(child, (Mapping, list)):
                    pending.append((child, depth + 1))


def _descriptor_text_parts(descriptor: OperationDescriptor) -> list[tuple[str, int]]:
    binding = descriptor.binding
    tool_name = getattr(binding, "tool_name", "")
    connection = descriptor.connection
    parts: list[tuple[str, int]] = [
        (descriptor.operation_id, 10),
        (tool_name, 10),
        (descriptor.summary, 7),
        (descriptor.description, 4),
        (descriptor.module_id or "", 3),
        (descriptor.server_id or "", 3),
        *[(example, 6) for example in descriptor.examples],
        *[(tag, 5) for tag in descriptor.capability_tags],
    ]
    if connection is not None:
        parts.extend([
            (connection.kind, 6),
            (connection.slug, 5),
            (connection.display_name, 6),
            (connection.manifest_version or "", 2),
            (connection.health_status or "", 2),
        ])
    keywords = descriptor.provider_state.get("search_keywords")
    if isinstance(keywords, list):
        parts.extend((item, 6) for item in keywords if isinstance(item, str))
    parts.extend((text, 2) for text in _schema_text(descriptor.input_schema))
    parts.extend((text, 1) for text in _schema_text(descriptor.output_schema))
    return [(text, weight) for text, weight in parts if text]


def operation_document(descriptor: OperationDescriptor) -> str:
    """Build a nonsecret semantic document from the public live descriptor."""

    document = "\n".join(text for text, _weight in _descriptor_text_parts(descriptor))
    return str(redact_icuhub_sensitive(document))[:_SEMANTIC_DOCUMENT_CHARS]


@dataclass(frozen=True, slots=True)
class LexicalMatch:
    matched: bool
    exact: bool
    coverage: float
    score: float
    reasons: tuple[str, ...]


def lexical_match(descriptor: OperationDescriptor, query: str) -> LexicalMatch:
    normalized = query.strip().casefold()
    binding = descriptor.binding
    tool_name = str(getattr(binding, "tool_name", ""))
    exact = normalized in {
        descriptor.operation_id.casefold(),
        tool_name.casefold(),
    } and bool(normalized)
    tokens = query_tokens(query)
    if not normalized:
        return LexicalMatch(True, False, 0.0, 0.0, ())
    if not tokens:
        return LexicalMatch(exact, exact, 1.0 if exact else 0.0, 1.0 if exact else 0.0, ("exact identifier",) if exact else ())

    matched_tokens: set[str] = set()
    weighted = 0.0
    exact_fields = 0
    prefix_fields = 0
    for text, weight in _descriptor_text_parts(descriptor):
        normalized_text = text.casefold()
        field_tokens = set(query_tokens(normalized_text))
        for token in tokens:
            if token in field_tokens:
                matched_tokens.add(token)
                weighted += weight
                if token == normalized_text:
                    exact_fields += 1
                elif any(field_token.startswith(token) for field_token in field_tokens):
                    prefix_fields += 1
            elif token in normalized_text:
                matched_tokens.add(token)
                weighted += max(1, weight // 2)
    if not exact and not matched_tokens:
        return LexicalMatch(False, False, 0.0, 0.0, ())
    coverage = len(matched_tokens) / len(tokens)
    weighted_score = min(1.0, weighted / (len(tokens) * 10))
    score = min(1.0, 0.6 * coverage + 0.3 * weighted_score + 0.05 * min(exact_fields, 1) + 0.05 * min(prefix_fields, 1))
    reasons: list[str] = []
    if exact:
        reasons.append("exact identifier")
    if matched_tokens:
        reasons.append("matched: " + ", ".join(token for token in tokens if token in matched_tokens))
    return LexicalMatch(True, exact, 1.0 if exact else coverage, 1.0 if exact else score, tuple(reasons))


class SemanticUnavailableError(RuntimeError):
    """No real embedding provider produced a valid ranking."""

    def __init__(self, message: str, *, disabled: bool = False) -> None:
        super().__init__(message)
        self.disabled = disabled


@dataclass(frozen=True, slots=True)
class SemanticRanking:
    scores: dict[str, float]
    model_name: str


class SemanticOperationSearch:
    """Lazy local embeddings with a bounded, principal-scoped memory cache."""

    def __init__(
        self,
        provider_factory: Callable[[], EmbeddingProvider | None] | None = None,
    ) -> None:
        # Interactive discovery deliberately trades BGE retrieval quality for
        # MiniLM latency; knowledge_embedding_model remains independent.
        self._provider_factory = provider_factory or partial(
            resolve_provider, "all-MiniLM-L6-v2"
        )
        self._provider: EmbeddingProvider | None = None
        self._provider_loaded = False
        self._cache: OrderedDict[tuple[str, str, str, str, str, str], tuple[float, ...]] = OrderedDict()

    def _get_provider(self) -> EmbeddingProvider:
        if not self._provider_loaded:
            self._provider = self._provider_factory()
            self._provider_loaded = True
        if self._provider is None:
            raise SemanticUnavailableError("Semantic operation search is disabled", disabled=True)
        return self._provider

    @staticmethod
    def _scope(context: OperationContext, descriptor: OperationDescriptor) -> str:
        binding = descriptor.provider_state.get("server_binding")
        material = json.dumps(
            {
                "principal": [
                    context.user_id,
                    context.team_id,
                    context.role,
                    context.auth_type,
                    context.icuhub_grant_id,
                ],
                "deployment": binding,
            },
            sort_keys=True,
            separators=(",", ":"),
            default=str,
        )
        return hashlib.sha256(material.encode("utf-8")).hexdigest()

    @staticmethod
    def _vector(raw: Any) -> tuple[float, ...]:
        if not isinstance(raw, (list, tuple)) or not raw or len(raw) > 8192:
            raise SemanticUnavailableError("Embedding provider returned an invalid vector")
        try:
            vector = tuple(float(item) for item in raw)
        except (TypeError, ValueError, OverflowError) as exc:
            raise SemanticUnavailableError("Embedding provider returned a nonnumeric vector") from exc
        if not all(math.isfinite(item) for item in vector) or not any(vector):
            raise SemanticUnavailableError("Embedding provider returned a non-finite or zero vector")
        return vector

    @staticmethod
    def _cosine(left: tuple[float, ...], right: tuple[float, ...]) -> float:
        if len(left) != len(right):
            raise SemanticUnavailableError("Embedding provider returned inconsistent vector dimensions")
        numerator = sum(a * b for a, b in zip(left, right, strict=True))
        left_norm = math.sqrt(sum(item * item for item in left))
        right_norm = math.sqrt(sum(item * item for item in right))
        return max(0.0, min(1.0, (numerator / (left_norm * right_norm) + 1.0) / 2.0))

    def _cached(self, cache_key: tuple[str, str, str, str, str, str]) -> tuple[float, ...] | None:
        vector = self._cache.get(cache_key)
        if vector is not None:
            self._cache.move_to_end(cache_key)
        return vector

    def _store(
        self,
        cache_key: tuple[str, str, str, str, str, str],
        vector: tuple[float, ...],
    ) -> None:
        self._cache[cache_key] = vector
        self._cache.move_to_end(cache_key)
        while len(self._cache) > _MAX_CACHE_ENTRIES:
            self._cache.popitem(last=False)

    async def _encode(
        self,
        provider: EmbeddingProvider,
        text: str,
        *,
        cache_key: tuple[str, str, str, str, str, str],
    ) -> tuple[float, ...]:
        cached = self._cached(cache_key)
        if cached is not None:
            return cached
        try:
            vector = self._vector(await provider.encode_async(text))
        except _EMBEDDING_ERRORS as exc:
            raise SemanticUnavailableError(
                f"Embedding provider failed ({type(exc).__name__})"
            ) from exc
        self._store(cache_key, vector)
        return vector

    async def _encode_pending(
        self,
        provider: EmbeddingProvider,
        pending: list[tuple[tuple[str, str, str, str, str, str], str]],
    ) -> dict[tuple[str, str, str, str, str, str], tuple[float, ...]]:
        if not pending:
            return {}
        if not isinstance(provider, _BatchEmbeddingProvider):
            # Custom providers retain the existing typed sequential contract.
            encoded: dict[tuple[str, str, str, str, str, str], tuple[float, ...]] = {}
            for key, document in pending:
                encoded[key] = await self._encode(provider, document, cache_key=key)
            return encoded

        encoded = {}
        for start in range(0, len(pending), _EMBEDDING_BATCH_SIZE):
            batch = pending[start : start + _EMBEDDING_BATCH_SIZE]
            try:
                raw_vectors = await provider.encode_batch([document for _key, document in batch])
            except _EMBEDDING_ERRORS as exc:
                raise SemanticUnavailableError(
                    f"Batch embedding provider failed ({type(exc).__name__})"
                ) from exc
            if not isinstance(raw_vectors, (list, tuple)) or len(raw_vectors) != len(batch):
                raise SemanticUnavailableError(
                    "Batch embedding provider returned an incorrect vector count"
                )
            # Validate the whole batch before making any of it cache-visible.
            vectors = [self._vector(raw) for raw in raw_vectors]
            for (key, _document), vector in zip(batch, vectors, strict=True):
                self._store(key, vector)
                encoded[key] = vector
        return encoded

    async def rank(
        self,
        query: str,
        descriptors: list[OperationDescriptor],
        *,
        context: OperationContext,
        module_id: str | None,
    ) -> SemanticRanking:
        try:
            provider = self._get_provider()
            model_name = str(provider.model_name)[:200]
        except SemanticUnavailableError:
            raise
        except _EMBEDDING_ERRORS as exc:
            raise SemanticUnavailableError(
                f"Embedding provider unavailable ({type(exc).__name__})"
            ) from exc
        contextual_query = query if module_id is None else f"{module_id}\n{query}"
        try:
            query_vector = self._vector(await provider.encode_async(contextual_query))
        except _EMBEDDING_ERRORS as exc:
            raise SemanticUnavailableError(
                f"Embedding provider failed ({type(exc).__name__})"
            ) from exc

        vectors: dict[tuple[str, str, str, str, str, str], tuple[float, ...]] = {}
        pending: list[tuple[tuple[str, str, str, str, str, str], str]] = []
        records: list[
            tuple[OperationDescriptor, tuple[str, str, str, str, str, str]]
        ] = []
        for descriptor in descriptors:
            document = operation_document(descriptor)
            document_hash = hashlib.sha256(document.encode("utf-8")).hexdigest()
            key = (
                self._scope(context, descriptor),
                model_name,
                descriptor.operation_id,
                descriptor.fingerprint,
                document_hash,
                module_id or "",
            )
            records.append((descriptor, key))
            cached = self._cached(key)
            if cached is None:
                pending.append((key, document))
            else:
                vectors[key] = cached
        vectors.update(await self._encode_pending(provider, pending))

        scores: dict[str, float] = {}
        for descriptor, key in records:
            score = self._cosine(query_vector, vectors[key])
            if module_id is not None and descriptor.module_id == module_id:
                score = min(1.0, score + 0.05)
            scores[descriptor.operation_id] = score
        return SemanticRanking(scores=scores, model_name=model_name)
