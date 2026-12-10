"""RFC-11 Tier C -- audit-mcp middleware plugin.

Verbatim port of :class:`aila.platform.mcp.bridges.audit_mcp.AuditMcpBridgeTool`
behind the :class:`McpMiddleware` protocol. The generic
:class:`aila.platform.mcp.bridge_tool.McpBridgeTool` owns the transport
via :class:`aila.platform.mcp.client.McpClient`; every server-specific
decision (kwarg alias map, prewarm fan-out, virtual ``read_lines`` tool,
heavy-tool semaphore, generic-Java-name refusal, read_function
NOT-INDEXED 4-step fallback chain, xref zero-result enrichment, status
injection) lives here so the transport can collapse.

Behaviour-preservation contract: the transport hop remains owned by
:class:`McpClient`. Server-specific request/response shaping stays here.
D299 adds bounded successful-response replay, local-call audit rows,
null-investigation poll brakes, stale-root recovery, heavy-tool polling,
usage-aware prompt pruning, and configurable schema invalidation. Every
logical call exposes its cache provenance and final outcome to the same
recorder envelope; helper/poll fan-out remains unrecorded.
"""
from __future__ import annotations

import asyncio
import copy
import difflib
import hashlib
import itertools
import logging
import os
import re
import time
import weakref
from collections import OrderedDict
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any

from sqlalchemy import func
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import select

from aila.platform.llm.correlation import current_join_keys
from aila.platform.mcp.call_log_record import McpCallLogRecord
from aila.platform.mcp.client import (
    _canonical_args_json,
    _classify_error_kind,
    _payload_bytes,
    _payload_error_excerpt,
)
from aila.platform.mcp.middleware._kwarg_alias import (
    build_alias_map,
    build_known_params,
    drop_unknown_pagination_kwargs,
    normalize_kwargs,
    wrap_list_aliases,
)
from aila.platform.uow import UnitOfWork

# Per-async-context binding of the resolved audit_mcp index_id for the
# in-flight tool dispatch. The VR ``ToolExecutor._maybe_correct_index_id``
# sets it inside the ``_pre_dispatch_correct_args`` seam so the middleware
# has a durable fallback if any transformation strips ``index_id`` from
# the kwargs dict OR if a bypass path (speculator prewarm, claim-verifier
# probe) reaches ``forward()`` without going through the executor
# preprocessor. asyncio ``create_task`` copies the current context, so a
# background task spawned during an executor turn inherits the same
# binding automatically. Default ``None`` means "no binding known";
# middleware ONLY consumes it as a last-resort inject when the schema
# actually requires ``index_id`` and the kwarg is missing.
_bound_index_id_ctx: ContextVar[str | None] = ContextVar(
    "audit_mcp_bound_index_id", default=None,
)


def _current_bound_index_id() -> str | None:
    """Read the async-context-local resolved index_id, or ``None``.

    Public helper so peer modules (VR tool executor, claim verifier,
    speculator wrappers) can bind the current investigation's index
    without importing the private ContextVar directly.
    """
    return _bound_index_id_ctx.get()


def bind_index_id(index_id: str | None) -> Any:
    """Bind ``index_id`` on the current async context.

    Returns the ContextVar Token so the caller can restore the prior
    binding via :func:`reset_index_id`. Passing ``None`` explicitly
    clears the binding for callers that want the middleware to fall
    back to the "missing required kwarg" error.
    """
    return _bound_index_id_ctx.set(index_id)


def reset_index_id(token: Any) -> None:
    """Restore the prior binding captured by :func:`bind_index_id`."""
    _bound_index_id_ctx.reset(token)


__all__ = [
    "AuditMcpMiddleware",
    "bind_index_id",
    "reset_index_id",
]

if TYPE_CHECKING:
    from aila.platform.mcp.client import McpClient
    from aila.platform.mcp.server_specs import ServerSpec


_log = logging.getLogger(__name__)


# ── Per-tool teaching hints for the missing-required error path ──────
#
# Keys are audit-mcp tool names; values are one-line remediation
# strings appended to the ``missing required kwarg`` error the
# middleware returns. Written for the LLM: name the correct kwarg,
# name the tool to use instead, or point at the discovery tool that
# supplies the missing value. The hint fires ONLY when the specific
# tool is missing kwargs; other tools fall back to the generic error.
_MISSING_KWARG_HINTS: dict[str, str] = {
    "semantic_search": (
        "semantic_search REQUIRES query=<natural-language sentence>. "
        "Scope with filter_paths=[<repo-relative path>, ...] (a list, "
        "not a bare string). Use search_functions(pattern=...) for "
        "regex-style lookups instead."
    ),
    "read_function": (
        "read_function REQUIRES name=<function name>. When you have a "
        "specific file, pass file_path=<repo-relative path>; leave it "
        "off to let audit-mcp resolve by name against the function "
        "index. Use search_functions(pattern=...) first if the exact "
        "name is unknown."
    ),
    "extract_class": (
        "extract_class REQUIRES name=<class name> and file_path=<repo-"
        "relative path>. Use search_functions(pattern='class_name') "
        "to discover locations first."
    ),
    "callers_of": (
        "callers_of REQUIRES name=<callee function>. It walks the "
        "call graph by NAME only -- do NOT pass file_path. Use "
        "search_functions(pattern=...) to resolve a name first."
    ),
    "callees_of": (
        "callees_of REQUIRES name=<caller function>. It walks the "
        "call graph by NAME only -- do NOT pass file_path."
    ),
    "taint_paths_to": (
        "taint_paths_to REQUIRES name=<sink function>. Do NOT pass "
        "'sink' -- audit-mcp expects the sink under 'name'."
    ),
    "search_functions": (
        "search_functions REQUIRES pattern=<regex>. Do NOT pass "
        "file_path; there is no per-file scoping for this tool. Use "
        "semantic_search(query=..., filter_paths=[...]) when you "
        "need to scope by path."
    ),
    "search_source": (
        "search_source REQUIRES pattern=<regex>. Do NOT pass 'files' "
        "or 'file_path' -- this tool does not accept per-path scoping."
    ),
    "search_constants": (
        "search_constants REQUIRES pattern=<regex>."
    ),
    "search_types": (
        "search_types REQUIRES pattern=<regex>."
    ),
    "search_bitfields": (
        "search_bitfields REQUIRES pattern=<regex>."
    ),
    "search_macros": (
        "search_macros REQUIRES pattern=<regex>."
    ),
    "search_assertions": (
        "search_assertions REQUIRES pattern=<regex>."
    ),
    "find_related": (
        "find_related REQUIRES file_path=<repo-relative path> and "
        "line=<1-indexed integer>. It scores nearby chunks around "
        "that location."
    ),
    "read_lines": (
        "read_lines REQUIRES index_id, file_path, start, end "
        "(1-indexed inclusive line numbers)."
    ),
}


def _missing_kwarg_hint(
    action: str,
    missing: list[str],
    index_roots: dict[str, str],
) -> str:
    """Compose the teach-through hint appended to a missing-required error.

    When ``index_id`` is one of the missing kwargs, always tail the
    known-index catalog so the agent can copy-paste the right hash. The
    per-tool hint (from ``_MISSING_KWARG_HINTS``) is appended verbatim
    when present; tools without a curated hint fall back to the generic
    catalog listing.
    """
    parts: list[str] = []
    tool_hint = _MISSING_KWARG_HINTS.get(action)
    if tool_hint:
        parts.append(tool_hint)
    if "index_id" in missing:
        if index_roots:
            catalog = sorted(index_roots)
            parts.append(
                f"Known indexes: {catalog}. "
                f"Pass index_id=<one of the ids above>."
            )
        else:
            parts.append(
                "No indexes are cached yet -- call audit_mcp.list_indexes "
                "first to enumerate available indexes."
            )
    return " ".join(parts)


# ── Module-level constants + helpers (verbatim from the bridge) ───────


# Tools that walk the call graph. Used by forward() to apply the
# zero-result auto-suggestion: if any of these returns 0 results, the
# middleware appends a `_bridge_note` field with diagnostic guidance
# and nearest-name suggestions so the agent doesn't walk away thinking
# "no edges = no bug here" when the real cause is an indexer miss.
_XREF_ACTIONS: frozenset[str] = frozenset({
    "callers_of", "callees_of", "ancestors_of", "reachable_from",
})

# xref tools whose audit-mcp signature accepts ``include_virtual``
# (direct callers/callees only; the transitive ancestors_of /
# reachable_from walk the resolved adjacency and do not take the flag).
# The middleware forces it on so a call-graph query surfaces callers
# that reach the target through an unresolved receiver expression
# (``this.field.method``) -- interface / DI dispatch that the parser
# could not bind to a concrete node.
_VIRTUAL_ACTIONS: frozenset[str] = frozenset({"callers_of", "callees_of"})


# JADX p-prefix rewriter -- see _resolve_jadx_prefixes docstring.
_JADX_PREFIX_RE = re.compile(r"^p[0-9A-F]+(.+)$")


def _resolve_jadx_prefixes(root: Path, file_path: str) -> Path | None:
    """Walk ``file_path`` through ``root`` adding JADX p-prefixes where
    needed. Returns the resolved absolute Path if every segment maps
    to a real on-disk entry, otherwise None.

    JADX rewrites package segments that collide with Java keywords,
    digits, or its own internal rules by prefixing them with
    ``p<smali_line_number_hex>``:

      ``ui`` -> ``p182ui`` (most common -- every Android app)
      ``do`` -> ``p23do`` (Java keyword)
      ``if`` -> ``p17if`` (Java keyword)
      ``2D`` -> ``p9C2D`` (leading digit)

    The renaming is per-class and the line-number portion is
    deterministic but un-derivable from outside JADX itself. So we
    walk the path: at each segment, if the literal name doesn't
    resolve, scan the parent's children for any directory matching
    ``p[0-9A-F]+<requested-name>``. If exactly one matches, use it
    and continue walking. If zero or multiple match, give up.
    """
    parts = [p for p in file_path.replace("\\", "/").split("/") if p]
    cursor = root
    for part in parts:
        candidate = cursor / part
        try:
            if candidate.exists():
                cursor = candidate
                continue
            if not cursor.is_dir():
                return None
            matches = [
                entry for entry in cursor.iterdir()
                if entry.name.endswith(part)
                and _JADX_PREFIX_RE.match(entry.name)
            ]
        except OSError as exc:
            _log.warning(
                "_resolve_jadx_prefixes: iterdir FAILED for %s: %s",
                cursor, exc,
            )
            return None
        if len(matches) != 1:
            return None
        cursor = matches[0]
    return cursor


# Bounded whole-tree basename fallback -- see _search_by_basename.
#
# Prunes trees that never carry indexed source: VCS metadata, package
# manager caches, Python bytecode caches, and JADX ``resources/``
# mirror (which is reached via the RESOURCES_FALLBACK path in
# _read_lines_local, not via the basename walker).
_WALK_SKIP_DIRS: frozenset[str] = frozenset({
    ".git", "node_modules", "__pycache__", ".svn", ".hg", "resources",
})


def _search_by_basename(
    root: Path, leaf: str, *, cap: int = 12, max_scan: int = 60000,
) -> list[str]:
    """Bounded ``os.walk`` under ``root`` collecting repo-relative POSIX
    paths whose basename equals ``leaf``.

    Exact basename matches always win. When the walk finds ZERO exact
    matches it falls back to a leading-underscore-insensitive compare
    (``name.lstrip("_") == leaf.lstrip("_")``) so a request for
    ``genshi.py`` still resolves the real ``_genshi.py`` -- a common
    transcription slip where the model drops the private-module
    underscore that ``read_function`` reported. Exact hits are never
    diluted by the fuzzy pass, and the caller only auto-resolves on a
    UNIQUE hit, so an ambiguous ``foo.py`` / ``_foo.py`` pair yields
    suggestions rather than a wrong file.

    Prunes :data:`_WALK_SKIP_DIRS` in place so heavy trees (npm
    dependencies, VCS metadata, JADX ``resources/`` mirror) don't
    balloon the scan. Stops at ``cap`` matches or after scanning
    ``max_scan`` files -- guaranteed bounded so a browser-sized index
    (~500k+ files) can never hang the fallback. Wraps the walk in
    ``except OSError`` and returns whatever was already collected on
    failure. Empty ``leaf`` short-circuits to ``[]``.
    """
    if not leaf:
        return []
    leaf_key = leaf.lstrip("_")
    root_str = str(root)
    exact: list[str] = []
    fuzzy: list[str] = []
    scanned = 0
    try:
        for dirpath, dirnames, filenames in os.walk(root_str):
            dirnames[:] = [d for d in dirnames if d not in _WALK_SKIP_DIRS]
            for name in filenames:
                scanned += 1
                is_exact = name == leaf
                is_near = not is_exact and name.lstrip("_") == leaf_key
                if is_exact or is_near:
                    rel = os.path.relpath(
                        os.path.join(dirpath, name), root_str,
                    ).replace("\\", "/")
                    if is_exact:
                        exact.append(rel)
                        if len(exact) >= cap:
                            return exact
                    elif len(fuzzy) < cap:
                        fuzzy.append(rel)
                if scanned >= max_scan:
                    return exact or fuzzy
    except OSError as exc:
        _log.warning(
            "_search_by_basename: walk aborted at %s (leaf=%r): %s",
            root, leaf, exc,
        )
    return exact or fuzzy


def _looks_like_jadx(root: Path) -> bool:
    """Return True iff ``root`` looks like a JADX / Android decompile.

    JADX writes decompiled Java/Kotlin under ``sources/`` and Android
    resources under ``resources/``; the operator may index either the
    workdir root (both dirs one level down) or ``sources/`` itself
    (p-prefixed package dirs as direct children). Any of those three
    signals -- ``resources/``, ``sources/``, or a child dir matching
    :data:`_JADX_PREFIX_RE` -- flips this to True at ``root`` or one
    level down. On ``OSError`` (unreadable root) return False rather
    than propagating; the JADX package-rename sentence is a hint, not
    a correctness gate.
    """

    def _child_signals_jadx(entry: Path) -> bool:
        name = entry.name
        if name in ("resources", "sources"):
            return True
        return bool(_JADX_PREFIX_RE.match(name))

    try:
        for entry in root.iterdir():
            if not entry.is_dir():
                continue
            if _child_signals_jadx(entry):
                return True
            # One level down.
            try:
                for sub in entry.iterdir():
                    if not sub.is_dir():
                        continue
                    if _child_signals_jadx(sub):
                        return True
            except OSError as exc:
                _log.debug(
                    "_looks_like_jadx: iterdir failed for %s: %s",
                    entry, exc,
                )
                continue
    except OSError as exc:
        _log.debug(
            "_looks_like_jadx: iterdir failed for %s: %s", root, exc,
        )
        return False
    return False


def _suggest_nearest_paths(
    root: Path, file_path: str, max_suggestions: int = 6,
) -> list[str]:
    """Build a 'did you mean' list by walking back to the deepest
    existing ancestor and returning its children whose name shares
    the leaf basename (with JADX p-prefix stripped for fuzzy match).
    """
    parts = [p for p in file_path.replace("\\", "/").split("/") if p]
    leaf = parts[-1] if parts else ""
    leaf_stem = leaf.rsplit(".", 1)[0]
    # Walk back until we find an existing ancestor.
    cursor = root
    consumed: list[str] = []
    for part in parts[:-1]:
        candidate = cursor / part
        try:
            if candidate.is_dir():
                cursor = candidate
                consumed.append(part)
                continue
            # Try p-prefix fuzzy.
            if cursor.is_dir():
                matches = [
                    e for e in cursor.iterdir()
                    if e.name.endswith(part)
                    and _JADX_PREFIX_RE.match(e.name)
                ]
                if len(matches) == 1:
                    cursor = matches[0]
                    consumed.append(matches[0].name)
                    continue
        except OSError as exc:
            _log.debug(
                "_suggest_nearest_paths: walk failed at %s: %s", cursor, exc,
            )
        break
    # Scan cursor's children for fuzzy-match on the leaf.
    suggestions: list[str] = []
    try:
        if cursor.is_dir():
            for entry in cursor.iterdir():
                name = entry.name
                stem = name.rsplit(".", 1)[0]
                # Direct match, prefix-stripped match, or substring.
                m = _JADX_PREFIX_RE.match(stem)
                stripped = m.group(1) if m else stem
                if (
                    name == leaf
                    or stem == leaf_stem
                    or stripped == leaf_stem
                    or leaf_stem.lower() in name.lower()
                ):
                    rel = "/".join([*consumed, name])
                    suggestions.append(rel)
                    if len(suggestions) >= max_suggestions:
                        break
    except OSError as exc:
        _log.debug(
            "_suggest_nearest_paths: iterdir failed for %s: %s", cursor, exc,
        )
    return suggestions


# Method names that exist on dozens-to-hundreds of classes in any
# typical Android / Java codebase. read_function with one of these as
# the bare name has no way to disambiguate against the function index.
# The middleware refuses the call BEFORE the HTTP roundtrip + tells
# the agent to use search_functions(pattern=...) or extract_class
# instead. Observed live on the SampleApp audit: 100% of recent
# read_function-not-indexed errors were name='init', 857 wasted
# attempts in 48h across 80 distinct branches.
_GENERIC_JAVA_NAMES: frozenset[str] = frozenset({
    # Constructors + lifecycle
    "init", "<init>", "<clinit>",
    "onCreate", "onStart", "onResume", "onPause", "onStop", "onDestroy",
    "onAttach", "onDetach", "onActivityCreated", "onActivityResult",
    "onConfigurationChanged", "onSaveInstanceState", "onRestoreInstanceState",
    "onNewIntent", "onBackPressed", "onCreateView", "onViewCreated",
    # Common entry points / overrides
    "main", "run", "start", "stop", "close", "dispose", "shutdown",
    "apply", "call", "execute", "perform", "invoke", "handle",
    # Object overrides
    "toString", "equals", "hashCode", "clone", "finalize",
    # Generic getters/setters
    "get", "set", "getValue", "setValue", "getId", "setId",
    # Coroutine / reactive
    "subscribe", "unsubscribe", "next", "onNext", "onComplete", "onError",
    "emit", "collect", "flow",
    # Common Android callback names
    "onClick", "onLongClick", "onCheckedChanged", "onItemClick",
    "onItemSelected", "onTextChanged", "afterTextChanged",
    "beforeTextChanged", "onFocusChange", "onTouch",
    # JSON / parcel / serialize
    "fromJson", "toJson", "readFromParcel", "writeToParcel",
    "describeContents", "serialize", "deserialize",
})


def _looks_like_class_basename(name: str, file_path: str) -> bool:
    """True iff ``name`` looks like the class declared in ``file_path``.

    Heuristic for the class-rewrite auto-fallback in read_function:
    Java + Kotlin convention is one top-level public class per file,
    named identically to the file basename. So when the agent asks
    for ``read_function(name="UcsLib", file_path=".../UcsLib.java")``,
    name == file basename without extension is a near-certain signal
    that the agent meant "give me the class" rather than "give me a
    method called UcsLib".

    Conservative: requires PascalCase first char so we don't rewrite
    legitimately-failed method lookups like
    ``read_function(name="checkNativeLibrary", file_path="...UcsLib.java")``
    where the method actually exists in the file but the indexer
    didn't catch it. False on lowercase names, names with parens,
    names with dots, names not matching the basename.
    """
    if not name or not file_path:
        return False
    if not name[0].isupper():
        return False
    if any(c in name for c in "().<> "):
        return False
    # Extract basename without extension. Handle both / and \.
    bare = file_path.replace("\\", "/").rsplit("/", 1)[-1]
    stem = bare.rsplit(".", 1)[0] if "." in bare else bare
    return name == stem


# ── Middleware plugin ────────────────────────────────────────────────

_READY_STATUSES = ("ready", "completed", "ok")
_PENDING_STATUSES = ("pending", "queued", "running")


@dataclass
class _ResponseCacheEntry:
    payload: dict[str, Any]
    stored_at: float
    size_bytes: int
    branch_id: str | None
    turn_number: int | None


@dataclass
class _NotFoundEntry:
    attempts: int
    error: str


@dataclass
class _PollErrorEntry:
    count: int
    updated_at: float
    excerpt: str


# These actions supply discovery, source reading, indexing, and asynchronous
# job control. They remain in every prompt regardless of usage; pruning may
# only remove optional tools absent from recent call telemetry.
_CATALOG_REQUIRED_TOOLS = frozenset({
    "index_codebase", "poll_index", "poll_task", "list_tasks", "list_indexes",
    "summary", "preanalysis", "semantic_search", "find_related",
    "search_functions", "read_function", "read_lines",
    "callers_of", "callees_of", "ancestors_of", "reachable_from",
    "paths_between", "taint_paths_to", "attack_surface",
    "complexity_hotspots", "fuzzing_targets",
})

# Lifecycle, mutation, and polling calls must always reach their server. Only
# read-only terminal results are eligible for successful-response replay.
_NON_CACHEABLE_ACTIONS = frozenset({
    "index_codebase", "clone_repo", "poll_index", "poll_task", "list_tasks",
    "list_indexes", "cache_stats", "memory_usage", "semble_stats",
    "browser_info", "list_scanners", "export_graph",
    "clear_cache", "clear_annotations", "annotate_function", "augment_sarif",
    "run_scanner", "scan_and_correlate", "test_in_browser", "delete_index",
    "remove_index", "cancel_task",
})


class AuditMcpMiddleware:
    """audit-mcp server behaviour layered over :class:`McpClient`.

    Implements :class:`aila.platform.mcp.middleware.McpMiddleware`. Every
    per-call decision -- kwarg normalisation, generic-name refusal,
    virtual ``read_lines`` dispatch, bounded response replay, prewarm
    fan-out, heavy-tool submit/poll, read_function fallback chain, xref
    zero-result enrichment, and status injection -- lives here. The outer
    :meth:`forward` opens one reentrant recorder envelope for local and
    upstream outcomes; helper calls use ``client.post(..., ctx=None)``.
    """

    # ── LLM kwarg synonym map ─────────────────────────────────────────
    #
    # See ``_kwarg_alias.py`` for the algorithm. Families are
    # intentionally tight: ``path`` and ``file_path`` are NOT the same
    # intent (repo root vs. one file), so they stay separate.
    # ``query`` (natural-language) and ``pattern`` (regex) are also
    # distinct. ``depth`` is kept separate from the how_many family
    # because tools like ``ancestors_of`` and ``paths_between`` take
    # BOTH at once.
    _KW_FAMILIES: dict[str, set[str]] = {
        "how_many": {
            "limit", "top_k", "top_n", "n", "count", "max_results",
            "k", "max_count", "num", "max_n", "max_items",
        },
        "depth": {
            "depth", "max_depth", "max_hops", "traversal_depth",
        },
        "threshold": {
            "threshold", "min_complexity", "cutoff", "min_cyc",
            "complexity_threshold", "min_score", "score_threshold",
            "min_value",
        },
        "name": {
            # Every "which symbol are you asking about" alias. audit-mcp
            # tools that take a symbol name (read_function, callers_of,
            # callees_of, taint_paths_to, extract_class) universally
            # declare ``name`` in schema, so the family algorithm folds
            # every alias below onto ``name``. Live agent evidence
            # showed ``sink`` (taint_paths_to), ``target`` (callers_of),
            # and ``func`` / ``method_name`` (read_function) as the
            # top hallucinated synonyms rejected by the pre-#252 map.
            "name", "function_name", "class_name", "sink_name",
            "symbol_name", "fn_name", "fn", "function", "symbol",
            "exception_name",
            "sink", "target", "target_name", "func", "method_name",
            "method", "subroutine", "identifier",
        },
        # audit-mcp uses ``index_id`` universally. Agents pull ``lens_id``
        # from unrelated MCP servers, ``codebase_id`` from prior AILA
        # revisions, or the bare ``index`` shorthand. Fold everything to
        # ``index_id`` -- schema only exposes that one member so the
        # family algorithm produces an unambiguous rename.
        "index": {
            "index_id", "lens_id", "codebase_id", "codebase",
            "repo_id", "repository_id", "corpus_id", "index",
            "index_name", "handle", "index_handle",
        },
        # grep-style tools declare ``pattern`` (regex); the agent
        # commonly attaches ``regex`` / ``grep`` / ``search_pattern``.
        # ``query`` stays OUT of this family: it belongs to
        # ``semantic_search`` (natural language) and rerouting a regex
        # search to a semantic tool is silently wrong.
        "pattern": {
            "pattern", "regex", "grep", "search_pattern", "re",
        },
    }

    # Manual overrides for renames the family algorithm cannot infer.
    # Keep small; prefer adding to ``_KW_FAMILIES``.
    #
    # ``semantic_search``: the agent scopes a semantic query by attaching
    # ``file_path`` / ``path`` / ``paths`` / ``files`` / ``scope``.
    # audit-mcp exposes exactly one scoping kwarg (``filter_paths``, a
    # list). We rename here; ``_LIST_WRAP_ALIASES`` (below) wraps the
    # scalar value in a list post-normalise so a bare string doesn't
    # trip the upstream ``must be array`` type error.
    _MANUAL_OVERRIDES: dict[str, dict[str, str]] = {
        "semantic_search": {
            "file_path": "filter_paths",
            "path": "filter_paths",
            "paths": "filter_paths",
            "files": "filter_paths",
            "scope": "filter_paths",
            "language": "filter_languages",
            "languages": "filter_languages",
        },
    }

    # (action, canonical_param) pairs whose value must be a list. When
    # ``_MANUAL_OVERRIDES`` renames a scalar-shaped alias onto one of
    # these, ``wrap_list_aliases`` wraps the value in ``[value]`` so
    # audit-mcp's per-tool schema doesn't reject with a type error.
    _LIST_WRAP_ALIASES: frozenset[tuple[str, str]] = frozenset({
        ("semantic_search", "filter_paths"),
        ("semantic_search", "filter_languages"),
    })

    # Auto-built ``{action: {alias: canonical}}`` populated by
    # ``list_tool_specs()`` after the first /tools fetch.
    _AUTO_ALIAS_MAP: dict[str, dict[str, str]] = {}

    # fix #195 -- canonical params per action, used by
    # ``drop_unknown_pagination_kwargs`` to strip pagination-style kwargs
    # (limit / offset / page / cursor / count) that an agent attaches
    # to audit-mcp tools that do not declare them (attack_surface,
    # complexity_hotspots, ...). Without this drop, the kwargs reach
    # validation and burn a full agent turn as ``unknown parameter``.
    # ``ida.py`` already applied this drop; ``audit.py`` was missing
    # it, so agents tuned to IDA's forgiving behaviour incurred an
    # extra error cycle on every audit-mcp call. Populated by
    # ``list_tool_specs()`` from the live catalog alongside
    # ``_AUTO_ALIAS_MAP``.
    _KNOWN_PARAMS: dict[str, frozenset[str]] = {}

    # ── Schema-driven tool catalog ────────────────────────────────────
    #
    # The MCP server exposes the full JSON Schema for every tool via
    # GET /tools. Fetch once per process, hand the parsed form to the
    # prompt builder. Cache TTL: audit-mcp restarts can ship new tools or
    # renamed kwargs. The default is 300s; AUDIT_MCP_SCHEMA_CACHE_TTL_S
    # overrides it per middleware instance, and explicit invalidation bypasses
    # the window.
    _SPEC_CACHE: list[dict[str, Any]] | None = None
    _SPEC_CACHE_TTL_S: float = 300.0
    _SPEC_CACHE_FETCHED_AT: float | None = None

    # Successful terminal responses are shared only inside one investigation,
    # across its sibling branches. Both entry count and aggregate payload bytes
    # are bounded; oversized responses bypass the cache rather than evicting
    # every useful small reading. Negative retries and null-investigation poll
    # failures have separate, small bounded ledgers.
    _RESPONSE_CACHE: OrderedDict[str, _ResponseCacheEntry] = OrderedDict()
    _RESPONSE_CACHE_BYTES: int = 0
    _RESPONSE_CACHE_MAX_ENTRIES: int = 128
    _RESPONSE_CACHE_MAX_BYTES: int = 8 * 1024 * 1024
    _RESPONSE_CACHE_MAX_ENTRY_BYTES: int = 512 * 1024
    _RESPONSE_CACHE_TTL_S: float = 300.0
    _NOT_FOUND_ATTEMPTS: OrderedDict[str, _NotFoundEntry] = OrderedDict()
    _NOT_FOUND_MAX_ENTRIES: int = 256
    _POLL_ERRORS: OrderedDict[str, _PollErrorEntry] = OrderedDict()
    _POLL_ERROR_MAX_ENTRIES: int = 128
    _POLL_ERROR_TTL_S: float = 600.0
    _POLL_ERROR_BRAKE_AFTER: int = 2

    # Usage snapshots drive optional-catalog pruning. ``None`` means telemetry
    # was unavailable and fails open to the full catalog; an empty mapping is a
    # successful query proving no recent usage and prunes to required tools.
    _TOOL_USAGE_CACHE: dict[str, int] | None = None
    _TOOL_USAGE_FETCHED_AT: float | None = None
    _TOOL_USAGE_TTL_S: float = 60.0
    _TOOL_USAGE_WINDOW_DAYS: int = 28
    _CATALOG_MAX_TOOLS: int = 32
    # Usage selects optional names once; later count changes do not churn the
    # tool-description hash. Full schema refreshes update the selected specs,
    # and explicit invalidation recomputes membership from fresh usage.
    _PROMPT_TOOL_NAMES: tuple[str, ...] | None = None

    # Index root cache. Maps index_id -> absolute root_path on disk.
    # Populated lazily from list_indexes; refreshed on a miss.
    _INDEX_ROOTS: dict[str, str] = {}

    # Per-tool concurrency caps. The `fuzzing_targets` /
    # `complexity_hotspots` / `attack_surface` / `preanalysis` /
    # `dead_code` calls walk the entire index call-graph and allocate
    # ~67 MiB float32 slabs per batch. Concurrent fan-out piles slabs
    # onto a fragmented Python heap and audit-mcp OOMs. A bounded
    # semaphore per heavy tool caps in-flight so peak resident memory
    # stays at cap * slab_size instead of N * slab_size.
    #
    # ``semantic_search`` joins the heavy list because semble's dense
    # backend materialises a (embedding_dim x N_chunks) float64
    # similarity matrix per query. Cheap tools (read_function,
    # read_lines, search_functions, callers_of) stay unbounded.
    _HEAVY_TOOL_CAPS: dict[str, int] = {
        "fuzzing_targets":     2,
        "clone_repo":          1,
        "index_codebase":      1,
        "complexity_hotspots": 2,
        "attack_surface":      3,
        "preanalysis":         3,
        "dead_code":           2,
        "scan_and_correlate":  2,
        "blast_radius_batch":  2,
        "semantic_search":     3,
    }
    # Keyed by the running event loop: asyncio primitives bind to the
    # loop that first waits on them, so a semaphore created under one
    # loop raises "attached to a different loop" when reused after the
    # loop is recreated. Weak keys drop a closed loop's semaphores.
    _TOOL_SEMAPHORES: weakref.WeakKeyDictionary[
        asyncio.AbstractEventLoop, dict[str, asyncio.BoundedSemaphore]
    ] = weakref.WeakKeyDictionary()

    # Serialises ``_refresh_index_roots`` so a slower, older
    # ``list_indexes`` response cannot overwrite a newer one. One lock
    # per running loop for the same reason as ``_TOOL_SEMAPHORES``.
    _INDEX_ROOTS_LOCKS: weakref.WeakKeyDictionary[
        asyncio.AbstractEventLoop, asyncio.Lock
    ] = weakref.WeakKeyDictionary()

    # Per-index pre-warm fan-out ceiling (used by ``_ensure_prewarmed``).
    _PREWARM_FANOUT_MAX: int = 64
    _PREWARM_TIMEOUT_S: float = 90.0

    def __init__(self, *, spec: ServerSpec, module_id: str) -> None:
        self.server_id = spec.server_id
        self.tool_name = spec.tool_name
        self.env_var = spec.env_var
        self.config_key = spec.config_key
        self.default_url = spec.default_url
        self.persistent_pool = spec.persistent_pool
        self.default_timeout = float(
            os.environ.get("AUDIT_MCP_TIMEOUT", spec.default_timeout),
        )
        try:
            self._spec_cache_ttl_s = max(0.0, float(os.environ.get(
                "AUDIT_MCP_SCHEMA_CACHE_TTL_S",
                self.__class__._SPEC_CACHE_TTL_S,
            )))
        except (TypeError, ValueError):
            _log.warning(
                "audit_mcp_bridge: invalid AUDIT_MCP_SCHEMA_CACHE_TTL_S; "
                "using %.0fs", self.__class__._SPEC_CACHE_TTL_S,
            )
            self._spec_cache_ttl_s = self.__class__._SPEC_CACHE_TTL_S
        self._heavy_poll_interval_s = 1.0
        self._heavy_poll_timeout_s = self.default_timeout
        self.module_id = module_id
        # Per-instance prewarm registry -- class-level storage leaked
        # across instances (tests saw stale state) and grew monotonically
        # in long-running workers (one entry per index_id, never
        # reclaimed).
        self._warmed_indexes: set[str] = set()
        self._warm_locks: dict[str, asyncio.Lock] = {}

    # ── Kwarg normalisation ───────────────────────────────────────────

    @classmethod
    def _normalize_kwargs(
        cls, action: str, kwargs: dict[str, Any],
    ) -> tuple[dict[str, Any], list[str]]:
        """Alias-resolve, then strip pagination kwargs the tool doesn't declare.

        fix #195 -- mirrors ``ida.py``: alias renaming ->
        :func:`drop_unknown_pagination_kwargs`. When ``_KNOWN_PARAMS``
        is still empty (first call before ``list_tool_specs`` populated
        it), the drop step is a no-op and the caller sees only the
        alias-resolver output, preserving prior behaviour on cold
        start.
        """
        renamed, alias_notes = normalize_kwargs(
            action, kwargs, cls._AUTO_ALIAS_MAP,
        )
        # List-wrap step for aliases that rename a scalar onto a
        # list-typed canonical (see ``_LIST_WRAP_ALIASES``). Runs
        # unconditionally -- the wrap set is small and each entry is
        # keyed by (action, canonical) so unrelated tools pay nothing.
        renamed, wrap_notes = wrap_list_aliases(
            action, renamed, cls._LIST_WRAP_ALIASES,
        )
        alias_notes.extend(wrap_notes)
        if not cls._KNOWN_PARAMS:
            return renamed, alias_notes
        filtered, drop_notes = drop_unknown_pagination_kwargs(
            action, renamed, cls._KNOWN_PARAMS,
        )
        return filtered, alias_notes + drop_notes

    # ── Heavy-tool semaphore ──────────────────────────────────────────

    @classmethod
    def _tool_semaphore(cls, tool: str) -> asyncio.BoundedSemaphore | None:
        """Return the bounded semaphore for ``tool`` if it's heavy.

        Lazy-instantiated per tool name. Returns None for tools that
        aren't in the heavy list so the caller can skip the
        ``async with`` cleanly. Class-level so every middleware
        instance in the worker process shares the cap (one
        investigation can't bypass by constructing a fresh middleware).
        Scoped to the running event loop so a recreated loop gets
        fresh semaphores instead of ones bound to a dead loop.
        """
        cap = cls._HEAVY_TOOL_CAPS.get(tool)
        if cap is None:
            return None
        loop = asyncio.get_running_loop()
        per_loop = cls._TOOL_SEMAPHORES.get(loop)
        if per_loop is None:
            per_loop = {}
            cls._TOOL_SEMAPHORES[loop] = per_loop
        sem = per_loop.get(tool)
        if sem is None:
            sem = asyncio.BoundedSemaphore(cap)
            per_loop[tool] = sem
        return sem

    @classmethod
    def _index_roots_lock(cls) -> asyncio.Lock:
        """Return the ``_INDEX_ROOTS`` refresh lock for the running loop."""
        loop = asyncio.get_running_loop()
        lock = cls._INDEX_ROOTS_LOCKS.get(loop)
        if lock is None:
            lock = asyncio.Lock()
            cls._INDEX_ROOTS_LOCKS[loop] = lock
        return lock

    # ── Public middleware surface ─────────────────────────────────────

    async def forward(
        self,
        client: McpClient,
        action: str | None,
        kwargs: dict[str, Any],
    ) -> dict[str, Any]:
        """Record every logical call and replay only terminal read results."""
        if not action:
            return await self._list_tools(client)

        normalized_kwargs, kw_notes = self._normalize_kwargs(action, kwargs)
        if action in _VIRTUAL_ACTIONS:
            normalized_kwargs.setdefault("include_virtual", True)
        for note in kw_notes:
            _log.info("audit_mcp_bridge %s", note)
        cache_key = self._cache_key(action, normalized_kwargs)

        async with client.recorder_context(action, reentrant=True) as ctx:
            ctx["args"] = _canonical_args_json(normalized_kwargs)
            ctx["cached"] = False

            terminal_miss = self._terminal_not_found(action, cache_key)
            if terminal_miss is not None:
                self._finalize_call_context(ctx, normalized_kwargs, terminal_miss)
                return terminal_miss

            poll_block = self._poll_loop_block(action, cache_key)
            if poll_block is not None:
                self._finalize_call_context(ctx, normalized_kwargs, poll_block)
                return poll_block

            cached = self._cache_get(action, cache_key)
            if cached is not None:
                replay = self._cached_payload(cache_key, cached)
                self._finalize_call_context(
                    ctx, normalized_kwargs, replay, cached=True,
                )
                return replay

            payload = await self._forward_impl(
                client, action, normalized_kwargs, normalized=True,
            )
            # Validation may populate the alias map or inject fallback values.
            # Re-normalize the original arguments after that first schema load,
            # but do not include validator mutations in the durable cache key.
            outcome_kwargs, _ = self._normalize_kwargs(action, kwargs)
            if action in _VIRTUAL_ACTIONS:
                outcome_kwargs.setdefault("include_virtual", True)
            outcome_key = self._cache_key(action, outcome_kwargs)
            self._record_poll_outcome(action, outcome_key, payload)
            payload = self._record_not_found_outcome(action, outcome_key, payload)
            if (
                isinstance(payload, dict)
                and payload.get("status") in _READY_STATUSES
            ):
                self.__class__._NOT_FOUND_ATTEMPTS.pop(outcome_key, None)
                self._cache_store(action, outcome_key, payload)
            self._finalize_call_context(ctx, normalized_kwargs, payload)
            return payload

    def _cache_key(self, action: str, kwargs: dict[str, Any]) -> str:
        investigation_id, _, _ = current_join_keys()
        canonical = _canonical_args_json({
            "server": self.server_id,
            "tool": action,
            "module": self.module_id,
            "investigation_id": investigation_id,
            "args": kwargs,
        }, max_chars=None, redact=False)
        return hashlib.sha256(canonical.encode("utf-8")).hexdigest()

    def _cache_get(
        self, action: str, key: str,
    ) -> _ResponseCacheEntry | None:
        if action in _NON_CACHEABLE_ACTIONS:
            return None
        cls = self.__class__
        entry = cls._RESPONSE_CACHE.get(key)
        if entry is None:
            return None
        if time.monotonic() - entry.stored_at >= cls._RESPONSE_CACHE_TTL_S:
            cls._RESPONSE_CACHE.pop(key, None)
            cls._RESPONSE_CACHE_BYTES = max(
                0, cls._RESPONSE_CACHE_BYTES - entry.size_bytes,
            )
            return None
        cls._RESPONSE_CACHE.move_to_end(key)
        return entry

    def _cache_store(
        self, action: str, key: str, payload: dict[str, Any],
    ) -> None:
        if action in _NON_CACHEABLE_ACTIONS:
            return
        size = _payload_bytes(payload)
        cls = self.__class__
        if size > cls._RESPONSE_CACHE_MAX_ENTRY_BYTES:
            return
        previous = cls._RESPONSE_CACHE.pop(key, None)
        if previous is not None:
            cls._RESPONSE_CACHE_BYTES = max(
                0, cls._RESPONSE_CACHE_BYTES - previous.size_bytes,
            )
        while cls._RESPONSE_CACHE and (
            len(cls._RESPONSE_CACHE) >= cls._RESPONSE_CACHE_MAX_ENTRIES
            or cls._RESPONSE_CACHE_BYTES + size > cls._RESPONSE_CACHE_MAX_BYTES
        ):
            _, evicted = cls._RESPONSE_CACHE.popitem(last=False)
            cls._RESPONSE_CACHE_BYTES = max(
                0, cls._RESPONSE_CACHE_BYTES - evicted.size_bytes,
            )
        _, branch_id, turn_number = current_join_keys()
        cls._RESPONSE_CACHE[key] = _ResponseCacheEntry(
            payload=copy.deepcopy(payload),
            stored_at=time.monotonic(),
            size_bytes=size,
            branch_id=branch_id,
            turn_number=turn_number,
        )
        cls._RESPONSE_CACHE_BYTES += size

    @staticmethod
    def _cached_payload(
        key: str, entry: _ResponseCacheEntry,
    ) -> dict[str, Any]:
        payload = copy.deepcopy(entry.payload)
        turn = entry.turn_number
        steering = (
            f"CACHE HIT: this exact server/tool/argument call was already "
            f"made at turn {turn}; reuse this result and do not issue the "
            "same call again."
            if turn is not None else
            "CACHE HIT: this exact server/tool/argument call already ran; "
            "reuse this result and do not issue the same call again."
        )
        existing_note = payload.get("_bridge_note")
        payload["_bridge_note"] = (
            f"{existing_note}\n\n{steering}" if isinstance(existing_note, str)
            and existing_note else steering
        )
        payload["cached"] = True
        payload["_cache_provenance"] = {
            "key_sha256": key,
            "original_branch_id": entry.branch_id,
            "original_turn_number": turn,
            "age_s": max(0.0, time.monotonic() - entry.stored_at),
        }
        return payload

    @staticmethod
    def _finalize_call_context(
        ctx: dict[str, Any], kwargs: dict[str, Any], payload: dict[str, Any],
        *, cached: bool = False,
    ) -> None:
        ctx["args"] = _canonical_args_json(kwargs)
        ctx["result_bytes"] = _payload_bytes(payload)
        ctx["cached"] = cached
        status = payload.get("status")
        if status in _READY_STATUSES:
            ctx["status"] = "ready"
            ctx["error_excerpt"] = None
            ctx["error_kind"] = None
            return
        if status in _PENDING_STATUSES:
            ctx["status"] = "pending"
            ctx["error_kind"] = None
            return
        ctx["status"] = "error"
        excerpt = _payload_error_excerpt(payload) or "MCP call failed"
        ctx["error_excerpt"] = excerpt
        supplied_kind = payload.get("error_kind")
        if isinstance(supplied_kind, str) and supplied_kind:
            ctx["error_kind"] = supplied_kind
        elif payload.get("_bridge_policy") == "generic_name_blocked":
            ctx["error_kind"] = "local_policy"
        elif payload.get("_bridge_policy") == "poll_loop_blocked":
            ctx["error_kind"] = "poll_loop_blocked"
        else:
            kind = _classify_error_kind(excerpt)
            existing_kind = ctx.get("error_kind")
            if existing_kind:
                ctx["error_kind"] = existing_kind
            elif kind == "validation_error" and ctx.get("http_status") is None:
                ctx["error_kind"] = "local_validation"
            elif kind == "upstream_error" and ctx.get("http_status") is None:
                ctx["error_kind"] = "local_error"
            else:
                ctx["error_kind"] = kind

    def _terminal_not_found(
        self, action: str, key: str,
    ) -> dict[str, Any] | None:
        if action != "read_lines":
            return None
        entry = self.__class__._NOT_FOUND_ATTEMPTS.get(key)
        if entry is None or entry.attempts < 2:
            return None
        self.__class__._NOT_FOUND_ATTEMPTS.move_to_end(key)
        return {
            "status": "error",
            "error": entry.error,
            "error_kind": "not_found",
            "_bridge_policy": "not_found_terminal",
            "_terminal_replay": True,
        }

    def _record_not_found_outcome(
        self, action: str, key: str, payload: dict[str, Any],
    ) -> dict[str, Any]:
        if (
            action != "read_lines"
            or payload.get("status") == "ready"
            or "file not found" not in str(payload.get("error") or "").lower()
        ):
            return payload
        cls = self.__class__
        previous = cls._NOT_FOUND_ATTEMPTS.pop(key, None)
        attempts = 1 if previous is None else previous.attempts + 1
        base_error = str(payload.get("error") or "read_lines: file not found")
        if attempts == 1:
            guidance = (
                " RETRY ONCE ONLY after confirming the current index root "
                "and verbatim on-disk path; a repeated miss becomes terminal."
            )
            policy = "not_found_retry_available"
        else:
            guidance = (
                " TERMINAL: this exact read_lines was already retried once "
                "after file-not-found. Do NOT issue it again; pivot to "
                "list_indexes, semantic_search, or read_function."
            )
            policy = "not_found_terminal"
        error = f"{base_error}{guidance}"
        stored_error = f"{base_error[:2000]}{guidance}"
        cls._NOT_FOUND_ATTEMPTS[key] = _NotFoundEntry(attempts, stored_error)
        cls._NOT_FOUND_ATTEMPTS.move_to_end(key)
        while len(cls._NOT_FOUND_ATTEMPTS) > cls._NOT_FOUND_MAX_ENTRIES:
            cls._NOT_FOUND_ATTEMPTS.popitem(last=False)
        return {
            **payload, "error": error, "error_kind": "not_found",
            "_bridge_policy": policy,
        }

    def _poll_loop_block(
        self, action: str, key: str,
    ) -> dict[str, Any] | None:
        investigation_id, _, _ = current_join_keys()
        if action != "poll_index" or investigation_id is not None:
            return None
        cls = self.__class__
        entry = cls._POLL_ERRORS.get(key)
        now = time.monotonic()
        if entry is None or now - entry.updated_at > cls._POLL_ERROR_TTL_S:
            cls._POLL_ERRORS.pop(key, None)
            return None
        if entry.count < cls._POLL_ERROR_BRAKE_AFTER:
            return None
        return {
            "status": "error",
            "error": (
                f"audit_mcp.poll_index poll loop blocked outside an "
                f"investigation after {entry.count} identical errors. Last "
                f"error: {entry.excerpt}. TERMINAL: do not retry this task; "
                "reconcile the index through list_indexes or re-ingestion."
            ),
            "error_kind": "poll_loop_blocked",
            "_bridge_policy": "poll_loop_blocked",
        }

    def _record_poll_outcome(
        self, action: str, key: str, payload: dict[str, Any],
    ) -> None:
        investigation_id, _, _ = current_join_keys()
        if action != "poll_index" or investigation_id is not None:
            return
        cls = self.__class__
        if payload.get("status") in _READY_STATUSES:
            cls._POLL_ERRORS.pop(key, None)
            return
        if payload.get("status") in _PENDING_STATUSES:
            return
        now = time.monotonic()
        previous = cls._POLL_ERRORS.pop(key, None)
        if previous is not None and now - previous.updated_at > cls._POLL_ERROR_TTL_S:
            previous = None
        entry = _PollErrorEntry(
            count=1 if previous is None else previous.count + 1,
            updated_at=now,
            excerpt=_payload_error_excerpt(payload) or "unknown poll_index error",
        )
        cls._POLL_ERRORS[key] = entry
        cls._POLL_ERRORS.move_to_end(key)
        while len(cls._POLL_ERRORS) > cls._POLL_ERROR_MAX_ENTRIES:
            cls._POLL_ERRORS.popitem(last=False)

    @classmethod
    def invalidate_response_cache(cls) -> None:
        cls._RESPONSE_CACHE.clear()
        cls._RESPONSE_CACHE_BYTES = 0
        cls._NOT_FOUND_ATTEMPTS.clear()

    def invalidate_spec_cache(self, client: McpClient | None = None) -> None:
        """Invalidate full and prompt-facing schemas immediately."""
        cls = self.__class__
        cls._SPEC_CACHE = None
        cls._SPEC_CACHE_FETCHED_AT = None
        cls._AUTO_ALIAS_MAP = {}
        cls._KNOWN_PARAMS = {}
        cls._TOOL_USAGE_CACHE = None
        cls._TOOL_USAGE_FETCHED_AT = None
        cls._PROMPT_TOOL_NAMES = None
        if client is not None:
            client.invalidate_spec_cache()

    def invalidate_caches(self, client: McpClient | None = None) -> None:
        self.invalidate_spec_cache(client)
        self.__class__.invalidate_response_cache()
        self.__class__._POLL_ERRORS.clear()

    async def _forward_impl(
        self,
        client: McpClient,
        action: str | None,
        normalized_kwargs: dict[str, Any],
        *,
        normalized: bool = False,
    ) -> dict[str, Any]:
        """Dispatch one cache-miss through the original audit middleware."""
        if not action:
            return await self._list_tools(client)
        if not normalized:
            normalized_kwargs, kw_notes = self._normalize_kwargs(
                action, normalized_kwargs,
            )
            for note in kw_notes:
                _log.info("audit_mcp_bridge %s", note)

        # Bridge-side virtual tool. The outer forward owns its recorder row.
        if action == "read_lines":
            return await self._read_lines_local(client, normalized_kwargs)

        # Local kwarg validation against the live JSON Schema. Catches
        # LLM-hallucinated args and returns a structured "did you mean"
        # error before the HTTP round-trip. Skipped for poll_task /
        # unknown actions where the cache is empty or the action isn't
        # in the schema catalog.
        validation_error = await self._validate_kwargs(
            client, action, normalized_kwargs,
        )
        if validation_error is not None:
            return validation_error

        # Generic-name pre-refuse for read_function. Turns a retryable
        # error into a "use a different tool" terminal response so the
        # agent doesn't loop 800+ times on the BARE ``name='init'`` case.
        #
        # ONLY refuse when the name is generic AND no ``file_path`` was
        # supplied. A file_path fully disambiguates the method: there is
        # normally one ``run`` in GetPropertyValue.java, so
        # read_function(name='run', file_path='.../GetPropertyValue.java')
        # is a precise, answerable lookup and must go through. The bare
        # ``read_function(name='run')`` with no file is what has no way to
        # disambiguate; that stays refused. Refusing the file-scoped form
        # blocked the agent from reading exact methods it had already
        # located (e.g. the CVE-2024-36401 GetPropertyValue.run sink).
        if action == "read_function":
            requested_name = normalized_kwargs.get("name") or ""
            scoping_path = normalized_kwargs.get("file_path") or ""
            has_scope = isinstance(scoping_path, str) and bool(
                scoping_path.strip(),
            )
            if (
                isinstance(requested_name, str)
                and requested_name.strip() in _GENERIC_JAVA_NAMES
                and not has_scope
            ):
                clean = requested_name.strip()
                return {
                    "status": "error",
                    "error": (
                        f"audit_mcp.read_function rejected: {clean!r} is a "
                        f"generic method/constructor name that exists on "
                        f"many classes -- with no file_path the function "
                        f"index can't disambiguate. Possible next moves:\n"
                        f"  (1) audit_mcp.read_function(name={clean!r}, "
                        f"file_path=...) once you know which file's "
                        f"{clean} you want;\n"
                        f"  (2) audit_mcp.search_functions(pattern='\\\\b{clean}\\\\b') "
                        f"to enumerate every class that defines {clean};\n"
                        f"  (3) audit_mcp.read_lines(file_path=..., start=, end=) "
                        f"to read the body directly.\n"
                        f"Do NOT retry read_function with the bare name "
                        f"{clean!r} and no file_path -- the result will be "
                        f"identical."
                    ),
                    "_bridge_policy": "generic_name_blocked",
                }

        # Force interface/DI-dispatch resolution on for direct call-graph
        # queries. audit-mcp defaults include_virtual=True server-side;
        # set it explicitly so behaviour is pinned regardless of server
        # default drift. The agent can still pass include_virtual=False
        # for strictly statically-resolved edges.
        if (
            action in _VIRTUAL_ACTIONS
            and "include_virtual" not in normalized_kwargs
        ):
            normalized_kwargs["include_virtual"] = True

        # Prewarm fan-out: first call per index_id per instance fires
        # cheap parallel requests so every audit_mcp worker pre-loads
        # the engine + semble caches. Subsequent calls are no-ops.
        index_id = normalized_kwargs.get("index_id")
        if isinstance(index_id, str) and index_id:
            await self._ensure_prewarmed(client, index_id)

        # One recorded call per forward. Heavy-tool semaphore held
        # across the POST + JSON parse -- released before the response
        # processing below runs unbounded.
        async with client.recorder_context(action, reentrant=True) as ctx:
            sem = self.__class__._tool_semaphore(action)
            if sem is not None:
                await sem.acquire()
            try:
                payload = await client.post(
                    action, normalized_kwargs, ctx=ctx,
                )
                if (
                    action in self.__class__._HEAVY_TOOL_CAPS
                    and current_join_keys()[0] is not None
                    and isinstance(payload, dict)
                    and payload.get("status") in _PENDING_STATUSES
                ):
                    payload = await self._await_heavy_result(
                        client, action, payload,
                    )
            finally:
                if sem is not None:
                    sem.release()

            if ctx.get("status") == "error" and isinstance(payload, dict):
                err = payload.get("error")
                if isinstance(err, str):
                    if any(marker in err.lower() for marker in (
                        "unknown parameter", "unexpected keyword",
                        "missing required parameter", "unknown kwarg",
                    )):
                        self.invalidate_spec_cache(client)
                        payload.setdefault("_bridge_note", (
                            "The server rejected a schema-shaped argument. "
                            "The local schema cache was invalidated; retry "
                            "once with the refreshed catalog, then change "
                            "the call instead of repeating it."
                        ))
                    # Auto-fallback: when read_function reports
                    # "not indexed", chain: (1) class-rewrite via
                    # _read_lines_local; (2) bare-name retry via
                    # client.post no-ctx; (3) file fallback via
                    # _read_lines_local; (4) semantic_search fallback
                    # via client.post no-ctx; (5) nearest-name
                    # suggestions appended to the error string.
                    if (
                        action == "read_function"
                        and "not indexed" in err.lower()
                        and isinstance(normalized_kwargs.get("name"), str)
                    ):
                        name = str(normalized_kwargs["name"])
                        file_hint = str(
                            normalized_kwargs.get("file_path") or "",
                        )
                        # (1) Class-rewrite. Java + Kotlin convention:
                        # one top-level public class per file, named
                        # like the basename. Agent asks for
                        # read_function(name="<Class>") -- rewrite to
                        # read_lines(file, 1, 300) and return the
                        # class source as if it were a function body.
                        if (
                            file_hint
                            and _looks_like_class_basename(name, file_hint)
                        ):
                            rewrite_kwargs = {
                                "index_id": (
                                    normalized_kwargs.get("index_id") or ""
                                ),
                                "file_path": file_hint,
                                "start": 1,
                                "end": 300,
                            }
                            rewrite_result = await self._read_lines_local(
                                client, rewrite_kwargs,
                            )
                            if rewrite_result.get("status") == "ready":
                                _log.info(
                                    "read_function CLASS_REWRITE %r -> "
                                    "read_lines(%s, 1-300)",
                                    name, file_hint,
                                )
                                total_lines = rewrite_result.get(
                                    "total_lines_in_file", 0,
                                )
                                ctx["status"] = "ready"
                                return {
                                    "status": "ready",
                                    "name": name,
                                    "file_path": file_hint,
                                    "start_line": 1,
                                    "end_line": rewrite_result.get(
                                        "end_line", 0,
                                    ),
                                    "total_lines_in_file": total_lines,
                                    "content": rewrite_result.get(
                                        "content", "",
                                    ),
                                    "_bridge_note": (
                                        f"{name!r} is a CLASS, not a "
                                        f"function -- audit-mcp's function "
                                        f"index does not track class "
                                        f"containers. Auto-rewrote to "
                                        f"read_lines(file_path={file_hint!r}, "
                                        f"start=1, end=300) and returned the "
                                        f"class source below. To inspect a "
                                        f"specific method INSIDE this class, "
                                        f"call read_function with the method "
                                        f"name (e.g. checkNativeLibrary, "
                                        f"decryptKek) OR read_lines with a "
                                        f"specific line range. If the file is "
                                        f"larger than 300 lines, call "
                                        f"read_lines again with start=301."
                                    ),
                                }
                        # (2) Bare-name auto-retry. Agents routinely
                        # over-qualify names as ``Class.method`` /
                        # ``Class::method`` / ``Class#method``.
                        # trailmark keys on the BARE method name;
                        # retry once with the tail after the last
                        # separator and return the body if it resolves.
                        bare = name
                        for _sep in (".", "::", "#"):
                            if _sep in bare:
                                bare = bare.split(_sep)[-1]
                        bare = bare.strip()
                        if (
                            bare
                            and bare != name
                            and bare not in _GENERIC_JAVA_NAMES
                        ):
                            retry_kwargs = dict(normalized_kwargs)
                            retry_kwargs["name"] = bare
                            _rpayload = await client.post(
                                action, retry_kwargs,
                            )
                            if (
                                isinstance(_rpayload, dict)
                                and _rpayload.get("status") == "ready"
                            ):
                                _log.info(
                                    "read_function BARE_RETRY %r -> %r "
                                    "resolved", name, bare,
                                )
                                _rpayload["_bridge_note"] = (
                                    f"{name!r} was not indexed; "
                                    f"auto-resolved to the bare method "
                                    f"name {bare!r}. Use {bare!r} (no "
                                    f"class prefix) with read_function "
                                    f"-- the function index keys on "
                                    f"bare names."
                                )
                                ctx["status"] = "ready"
                                return _rpayload
                        # (3) File fallback. With a file_path, read
                        # the region from disk (bypasses the indexer).
                        if file_hint:
                            fb = await self._read_lines_local(client, {
                                "index_id": (
                                    normalized_kwargs.get("index_id") or ""
                                ),
                                "file_path": file_hint,
                                "start": 1,
                                "end": 400,
                            })
                            if fb.get("status") == "ready":
                                _log.info(
                                    "read_function NOT_INDEXED_FALLBACK "
                                    "%r -> read_lines(%s, 1-400)",
                                    name, file_hint,
                                )
                                ctx["status"] = "ready"
                                return {
                                    "status": "ready",
                                    "name": name,
                                    "file_path": file_hint,
                                    "start_line": 1,
                                    "end_line": fb.get("end_line", 0),
                                    "total_lines_in_file": fb.get(
                                        "total_lines_in_file", 0,
                                    ),
                                    "content": fb.get("content", ""),
                                    "_bridge_note": (
                                        f"{name!r} is not in the function "
                                        f"index. Auto-read {file_hint!r} "
                                        f"lines 1-400 from disk. Search "
                                        f"this content for the body; call "
                                        f"read_lines for a wider window "
                                        f"if it runs past line 400."
                                    ),
                                }
                        # (4) Semantic-search fallback. Without a
                        # file_hint but with an index_id, ask
                        # semantic_search for the top match by name.
                        elif normalized_kwargs.get("index_id"):
                            ss_kwargs = {
                                "index_id": normalized_kwargs["index_id"],
                                "query": name,
                                "top_k": 3,
                            }
                            _spayload = await client.post(
                                "semantic_search", ss_kwargs,
                            )
                            _results = (
                                _spayload.get("results")
                                if isinstance(_spayload, dict) else None
                            )
                            if isinstance(_results, list) and _results:
                                _top = _results[0]
                                _log.info(
                                    "read_function NOT_INDEXED_FALLBACK "
                                    "%r -> semantic_search top result",
                                    name,
                                )
                                ctx["status"] = "ready"
                                return {
                                    "status": "ready",
                                    "name": name,
                                    "file_path": _top.get("file_path") or "?",
                                    "start_line": (
                                        _top.get("start_line") or 0
                                    ),
                                    "end_line": _top.get("end_line") or 0,
                                    "content": (
                                        _top.get("content")
                                        or _top.get("body")
                                        or ""
                                    ),
                                    "_bridge_note": (
                                        f"{name!r} is not in the function "
                                        f"index. Auto-fell back to "
                                        f"semantic_search; showing the top "
                                        f"match. Use read_lines for a wider "
                                        f"window."
                                    ),
                                }
                        # (5) Nearest-name suggestions.
                        suggestions = await self._suggest_function_names(
                            client,
                            index_id=(
                                normalized_kwargs.get("index_id") or ""
                            ),
                            name=name,
                        )
                        if suggestions:
                            payload["error"] = (
                                f"{err}\n\nNEAREST INDEXED FUNCTION NAMES "
                                f"(use one of these with read_function, OR "
                                f"if none matches, the symbol genuinely "
                                f"does NOT exist in this codebase -- STOP "
                                f"trying this name and pivot to "
                                f"semantic_search):\n"
                                + "\n".join(f"  - {s}" for s in suggestions)
                            )

            # Zero-result enrichment for xref tools. Without a hint the
            # agent treats "no callers" as "no bug here"; append both
            # possibilities (hallucinated name vs indexer miss) + the
            # nearest-name suggestions so the next turn knows whether
            # to fix the name or fall back to read_function.
            if (
                ctx.get("status") == "ready"
                and isinstance(payload, dict)
                and action in _XREF_ACTIONS
                and isinstance(normalized_kwargs.get("name"), str)
            ):
                result_keys = ("callers", "callees", "results", "nodes")
                result_list: list[Any] = []
                for k in result_keys:
                    v = payload.get(k)
                    if isinstance(v, list):
                        result_list = v
                        break
                if len(result_list) == 0:
                    suggestions = await self._suggest_function_names(
                        client,
                        index_id=(
                            normalized_kwargs.get("index_id") or ""
                        ),
                        name=str(normalized_kwargs["name"]),
                    )
                    virt = action in _VIRTUAL_ACTIONS
                    note_lines = [
                        f"audit_mcp.{action}"
                        f"({normalized_kwargs['name']!r}) "
                        f"returned 0 results"
                        + (
                            " (interface / DI-dispatch name-matching was "
                            "already applied)" if virt else ""
                        )
                        + ". Likely causes:",
                        "  (a) the symbol does not exist in this index "
                        "(hallucinated name, or in a sibling repo not "
                        "indexed alongside the primary target);",
                        "  (b) the call site exists in source but the "
                        "parser dropped the edge entirely -- e.g. a call "
                        "through a qualified-this receiver in a nested / "
                        "anonymous class or a coroutine state machine, "
                        "which no call-graph query can surface. Confirm "
                        "textually with search_source(pattern=r'\\."
                        + str(normalized_kwargs['name'])
                        + r"\s*\(') or read the suspected caller with "
                        "read_lines(). Do NOT treat 0 callers as proof "
                        "of dead code on an Android / Kotlin target.",
                    ]
                    if suggestions:
                        note_lines.append(
                            "NEAREST INDEXED FUNCTION NAMES:",
                        )
                        note_lines.extend(f"  - {s}" for s in suggestions)
                    payload["_bridge_note"] = "\n".join(note_lines)

            # audit-mcp tools return clean payloads WITHOUT a top-level
            # ``status`` field (e.g. search_functions returns
            # ``{"matches": [...], "total": N}``). The consumer keys
            # success off ``raw.get("status")`` in _SUCCESS_STATUSES
            # and treats missing status as error. Inject the
            # normalised status so the consumer sees the right shape
            # regardless of which audit-mcp tool produced the payload.
            if isinstance(payload, dict) and "status" not in payload:
                payload["status"] = ctx.get("status") or "ready"
            return payload

    async def _await_heavy_result(
        self,
        client: McpClient,
        action: str,
        submitted: dict[str, Any],
    ) -> dict[str, Any]:
        """Turn a heavy submit/pending response into one terminal result."""
        task_id = submitted.get("task_id") or submitted.get("id")
        if not task_id:
            return {
                "status": "error",
                "error": (
                    f"audit_mcp.{action} returned {submitted.get('status')} "
                    "without task_id; do not resubmit identical work"
                ),
                "error_kind": "protocol_error",
            }
        loop = asyncio.get_running_loop()
        deadline = loop.time() + self._heavy_poll_timeout_s
        attempts = 0
        current = submitted
        while current.get("status") in _PENDING_STATUSES:
            remaining = deadline - loop.time()
            if remaining <= 0:
                return {
                    "status": "error",
                    "error": (
                        f"audit_mcp.{action} task {task_id} remained pending "
                        f"after {self._heavy_poll_timeout_s:.0f}s and "
                        f"{attempts} polls. Do not resubmit; inspect the "
                        "existing task with poll_task/list_tasks."
                    ),
                    "error_kind": "timeout",
                    "task_id": task_id,
                }
            attempts += 1
            await asyncio.sleep(min(self._heavy_poll_interval_s, remaining))
            current = await client.post(
                "poll_task", {"task_id": task_id},
                timeout=max(0.001, min(self.default_timeout, remaining)),
            )
            if not isinstance(current, dict):
                return {
                    "status": "error",
                    "error": (
                        f"audit_mcp.poll_task returned a non-object for "
                        f"task {task_id}; do not resubmit {action}"
                    ),
                    "error_kind": "protocol_error",
                    "task_id": task_id,
                }
        current.setdefault("task_id", task_id)
        poll_note = (
            f"Heavy {action} submission reached {current.get('status')} "
            f"after {attempts} poll_task call(s); no duplicate submission "
            "was made."
        )
        existing_note = current.get("_bridge_note")
        current["_bridge_note"] = (
            f"{existing_note}\n\n{poll_note}"
            if isinstance(existing_note, str) and existing_note else poll_note
        )
        return current

    async def list_tool_specs(
        self, client: McpClient,
    ) -> list[dict[str, Any]]:
        """Return the usage-pruned prompt catalog, never the validator schema."""
        full = await self._full_tool_specs(client)
        if len(full) <= self.__class__._CATALOG_MAX_TOOLS:
            return full
        selected_names = self.__class__._PROMPT_TOOL_NAMES
        if selected_names is not None:
            allowed = {*selected_names, *_CATALOG_REQUIRED_TOOLS}
            return [spec for spec in full if spec.get("name") in allowed]
        usage = await self._recent_tool_usage()
        if usage is None:
            return full
        required = [
            spec for spec in full
            if spec.get("name") in _CATALOG_REQUIRED_TOOLS
        ]
        required_names = {
            spec.get("name") for spec in required
        }
        optional = [
            spec for spec in full
            if spec.get("name") not in required_names
            and usage.get(str(spec.get("name") or ""), 0) > 0
        ]
        optional.sort(
            key=lambda spec: (
                -usage.get(str(spec.get("name") or ""), 0),
                str(spec.get("name") or ""),
            ),
        )
        slots = max(0, self.__class__._CATALOG_MAX_TOOLS - len(required))
        pruned = [*required, *optional[:slots]]
        # Stable source order makes prompt hashes independent of usage counts.
        order = {id(spec): pos for pos, spec in enumerate(full)}
        pruned.sort(key=lambda spec: order[id(spec)])
        self.__class__._PROMPT_TOOL_NAMES = tuple(
            str(spec.get("name") or "") for spec in pruned
        )
        _log.info(
            "audit_mcp_bridge: usage-pruned catalog %d -> %d tools "
            "(%d required, %d recently used optional)",
            len(full), len(pruned), len(required), len(pruned) - len(required),
        )
        return pruned

    async def _recent_tool_usage(self) -> dict[str, int] | None:
        cls = self.__class__
        now = time.monotonic()
        if (
            cls._TOOL_USAGE_FETCHED_AT is not None
            and now - cls._TOOL_USAGE_FETCHED_AT < cls._TOOL_USAGE_TTL_S
        ):
            return cls._TOOL_USAGE_CACHE
        try:
            since = datetime.now(UTC) - timedelta(
                days=cls._TOOL_USAGE_WINDOW_DAYS,
            )
            async with UnitOfWork() as uow:
                rows = (await uow.session.exec(
                    select(McpCallLogRecord.action, func.count())
                    .where(McpCallLogRecord.server_id == self.server_id)
                    .where(McpCallLogRecord.called_at >= since)
                    .group_by(McpCallLogRecord.action)
                )).all()
            usage = {str(action): int(count) for action, count in rows if action}
        except (SQLAlchemyError, OSError, RuntimeError, ValueError, TypeError) as exc:
            _log.info(
                "audit_mcp_bridge: usage telemetry unavailable (%s); "
                "serving full catalog", exc,
            )
            usage = None
        cls._TOOL_USAGE_CACHE = usage
        cls._TOOL_USAGE_FETCHED_AT = now
        return usage

    async def _full_tool_specs(
        self, client: McpClient,
    ) -> list[dict[str, Any]]:
        """Fetch + project + augment the audit-mcp tool catalogue.

        Class-level TTL cache (300s by default, environment-configurable).
        On fetch failure with a prior cache, back off retry by at most 30s
        (better stale than empty); flatten to ``[]`` only when no prior cache
        existed. Injects the bridge-side virtual ``read_lines`` spec and
        derives alias/parameter maps from the full, unpruned catalog.
        """
        cls = self.__class__
        now = time.monotonic()
        cached_at = cls._SPEC_CACHE_FETCHED_AT
        ttl_s = self._spec_cache_ttl_s
        if (
            cls._SPEC_CACHE is not None
            and cached_at is not None
            and (now - cached_at) < ttl_s
        ):
            return cls._SPEC_CACHE
        if cls._SPEC_CACHE is not None and cached_at is not None:
            _log.info(
                "audit_mcp_bridge: schema cache stale (%.0fs old, TTL "
                "%.0fs) -- refetching",
                now - cached_at, ttl_s,
            )
        # Force the transport client to refetch: middleware owns the
        # TTL policy, but the transport keeps a per-instance one-shot
        # cache. Without dropping it here, a stale [] on the client
        # (fetch failed once) would be re-served for the client's
        # lifetime and the middleware's TTL retry would never see
        # fresh data.
        client.invalidate_spec_cache()
        fetched = await client.list_tool_specs()
        if not fetched:
            # Transport failure OR truly empty catalog. Keep any prior
            # cache (better stale than empty) and back off TTL so we
            # retry sooner. Only flatten to [] when we never had a
            # cache to begin with.
            if cls._SPEC_CACHE is None:
                cls._SPEC_CACHE = []
                cls._SPEC_CACHE_FETCHED_AT = now
            else:
                retry_delay = min(30.0, max(1.0, ttl_s * 0.1))
                cls._SPEC_CACHE_FETCHED_AT = (
                    now if ttl_s <= 0 else now - ttl_s + retry_delay
                )
            return cls._SPEC_CACHE
        # Fresh fetch OK. Copy so we don't mutate the transport's
        # cache with our virtual-tool injection.
        augmented = list(fetched)
        # Inject the middleware-side virtual ``read_lines`` tool.
        # audit_mcp doesn't ship this; we resolve index_id ->
        # root_path locally and read the file slice from disk. The
        # agent sees it in the tool catalog and calls it like any
        # other audit_mcp tool.
        augmented.append({
            "name": "read_lines",
            "description": (
                "Read a verbatim slice of source from a file in the "
                "indexed repo. Bypasses every audit_mcp indexer -- "
                "gives you EXACTLY the lines you ask for. Use this "
                "when you know the file path and the line range you "
                "need to verify (e.g. after a semantic_search hit "
                "gave you the neighborhood). Lines are 1-indexed "
                "inclusive. Hard ceiling 1500 lines per call; "
                "default max 500."
            ),
            "params": [
                {
                    "name": "index_id", "type": "string",
                    "required": True,
                },
                {
                    "name": "file_path", "type": "string",
                    "required": True,
                    "description": (
                        "path relative to repo root (e.g. "
                        "src/http/v3/ngx_http_v3_filter_module.c)"
                    ),
                },
                {
                    "name": "start", "type": "integer", "required": True,
                    "description": "1-indexed start line (inclusive)",
                },
                {
                    "name": "end", "type": "integer", "required": True,
                    "description": "1-indexed end line (inclusive)",
                },
                {
                    "name": "max_lines", "type": "integer",
                    "required": False,
                    "description": (
                        "cap on returned lines (default 500, max 1500)"
                    ),
                },
            ],
            "required": ["index_id", "file_path", "start", "end"],
        })
        cls._SPEC_CACHE = augmented
        cls._SPEC_CACHE_FETCHED_AT = now
        cls._AUTO_ALIAS_MAP = build_alias_map(
            cls._SPEC_CACHE, cls._KW_FAMILIES, cls._MANUAL_OVERRIDES,
        )
        # fix #195 -- known-params index feeds
        # ``drop_unknown_pagination_kwargs`` in ``_normalize_kwargs``.
        cls._KNOWN_PARAMS = build_known_params(cls._SPEC_CACHE)
        _log.info(
            "audit_mcp_bridge: catalog loaded -- %d tools, %d with "
            "alias maps",
            len(cls._SPEC_CACHE), len(cls._AUTO_ALIAS_MAP),
        )
        return cls._SPEC_CACHE

    # ── Internal helpers ──────────────────────────────────────────────

    async def _list_tools(self, client: McpClient) -> dict[str, Any]:
        """Return available audit-mcp tool names + schemas."""
        specs = await self.list_tool_specs(client)
        return {
            "status": "ready",
            "tools": [s["name"] for s in specs],
            "count": len(specs),
            "specs": specs,
        }

    async def _suggest_function_names(
        self, client: McpClient, *, index_id: str, name: str,
    ) -> list[str]:
        """Return up to 5 indexed function names nearest to ``name``.

        Fires search_functions with a permissive prefix pattern (just
        the first 4-6 chars of the queried name) so the agent sees
        candidates even when its hallucinated name shares only a stem
        with anything real. Best-effort: empty list on any error.
        """
        if not index_id or not name:
            return []
        # Take the longest unambiguous prefix -- drop trailing
        # CamelCase tail. ``ensureStrBuf`` becomes ``ensureStrB`` then
        # ``ensureS`` and finally ``ensure`` so search_functions finds
        # appendStrBuf, emitStrBuf, etc. via the StrBuf stem.
        candidates: list[str] = []
        seen: set[str] = set()
        probes = [name, name[:6], name[:4]]
        # Add CamelCase-stem variants: 'ensureStrBuf' -> 'StrBuf'
        camel_parts = re.findall(r"[A-Z][a-z]+", name)
        probes.extend(camel_parts[-2:])
        for pattern in probes:
            if not pattern or len(pattern) < 3:
                continue
            body = await client.post(
                "search_functions",
                {"index_id": index_id, "pattern": pattern, "limit": 8},
                timeout=15.0,
            )
            if not isinstance(body, dict):
                continue
            matches = body.get("matches") or body.get("results") or []
            for m in matches:
                if not isinstance(m, dict):
                    continue
                n = m.get("name") or m.get("qualified_name")
                if not n or n in seen:
                    continue
                seen.add(n)
                candidates.append(n)
                if len(candidates) >= 5:
                    return candidates
            if len(candidates) >= 5:
                return candidates
        return candidates

    async def _ensure_prewarmed(
        self, client: McpClient, index_id: str,
    ) -> None:
        """Fan out lightweight calls so every audit_mcp worker
        pre-loads the engine + semble caches for ``index_id``, exactly
        once per process per index. Subsequent calls are no-ops.

        Skipped entirely when ``AUDIT_MCP_WORKERS<=1`` -- 16 parallel
        calls onto a single GIL-bound worker just multiply the
        workload without warming anything else.

        Errors are swallowed by design: warming is best-effort. If
        audit-mcp is down or the index is broken, the real call that
        follows will surface the proper error.
        """
        if index_id in self._warmed_indexes:
            return
        workers = int(os.environ.get("AUDIT_MCP_WORKERS", "1") or "1")
        if workers <= 1:
            self._warmed_indexes.add(index_id)
            _log.info(
                "audit_mcp_bridge: pre-warm skipped for %s "
                "(AUDIT_MCP_WORKERS=%d, no fan-out needed)",
                index_id, workers,
            )
            return

        lock = self._warm_locks.get(index_id)
        if lock is None:
            lock = asyncio.Lock()
            self._warm_locks[index_id] = lock

        async with lock:
            if index_id in self._warmed_indexes:
                return  # another caller raced through while we waited

            # Fan-out sized to 4x worker count so round-robin
            # distribution statistically hits every worker at least
            # once (not a fixed 16), capped so a large worker count
            # cannot launch an unbounded burst of concurrent posts.
            fanout = min(
                max(workers * 4, 4), self.__class__._PREWARM_FANOUT_MAX,
            )
            _log.info(
                "audit_mcp_bridge: pre-warming index %s across %d "
                "workers (fan-out=%d, timeout=%.0fs)",
                index_id, workers, fanout,
                self.__class__._PREWARM_TIMEOUT_S,
            )

            async def _one(tool: str) -> None:
                # Best-effort: client.post already normalises transport
                # errors into ``{"status": "error", ...}`` and never
                # raises for connect/timeout/JSON. The return value is
                # intentionally discarded.
                await client.post(
                    tool,
                    {"index_id": index_id},
                    timeout=self.__class__._PREWARM_TIMEOUT_S,
                )

            t0 = asyncio.get_event_loop().time()
            tasks = []
            for i in range(fanout):
                tool = "summary" if i < fanout // 2 else "semble_stats"
                tasks.append(_one(tool))
            await asyncio.gather(*tasks, return_exceptions=True)
            elapsed = asyncio.get_event_loop().time() - t0
            _log.info(
                "audit_mcp_bridge: pre-warm of %s complete in %.1fs",
                index_id, elapsed,
            )
            self._warmed_indexes.add(index_id)

    async def _validate_kwargs(
        self,
        client: McpClient,
        action: str,
        kwargs: dict[str, Any],
    ) -> dict[str, Any] | None:
        """Validate ``kwargs`` against the live JSON Schema for ``action``.

        Returns None when the call is valid (or when validation must
        be skipped -- empty catalog, unknown action). Returns a
        structured error dict suitable for direct return from
        ``forward()`` when the call would fail at audit-mcp anyway.
        The error message names the offending kwarg + the closest
        valid kwarg name via :func:`difflib.get_close_matches` so the
        agent's next turn can self-correct without burning a retry.
        """
        specs = await self._full_tool_specs(client)
        if not specs:
            return None
        match = next((s for s in specs if s.get("name") == action), None)
        if match is None:
            _log.info(
                "audit_mcp_bridge: action %r not in /tools catalog "
                "(%d known) -- forwarding anyway",
                action, len(specs),
            )
            return None

        known_param_names = {p["name"] for p in (match.get("params") or [])}
        required = set(match.get("required") or [])

        # Central ``index_id`` fallback. Fires when the tool's schema
        # requires ``index_id`` and the kwargs dict does not carry one
        # yet. Two sources are consulted in order:
        #   (1) the async-context binding set by the module executor's
        #       ``_pre_dispatch_correct_args`` seam (VR
        #       ``ToolExecutor._maybe_correct_index_id`` writes it every
        #       turn). Covers bypass paths (speculator prewarm,
        #       claim-verifier probe) that inherit the executor's
        #       context via ``asyncio.create_task``.
        #   (2) the cached ``_INDEX_ROOTS`` map, but ONLY when exactly
        #       one root is known. Multi-index deployments (this repo
        #       ships 10+ typical) can't guess which index the caller
        #       means; missing is left to fail loudly below with the
        #       list of choices.
        # Without this fallback, every code path that skipped
        # ``_pre_dispatch_correct_args`` would burn a turn on
        # ``missing required ['index_id']`` even though the middleware
        # already knows the answer.
        if (
            "index_id" in required
            and "index_id" in known_param_names
            and not kwargs.get("index_id")
        ):
            bound = _bound_index_id_ctx.get()
            cls = self.__class__
            if not bound and not cls._INDEX_ROOTS:
                await self._refresh_index_roots(client)
            picked: str | None = None
            if isinstance(bound, str) and bound:
                picked = bound
                _log.info(
                    "audit_mcp_bridge: injected index_id=%r for %s "
                    "from async-context binding "
                    "(caller omitted the kwarg)",
                    picked, action,
                )
            elif len(cls._INDEX_ROOTS) == 1:
                picked = next(iter(cls._INDEX_ROOTS))
                _log.info(
                    "audit_mcp_bridge: injected index_id=%r for %s "
                    "from single-entry cache (no context binding)",
                    picked, action,
                )
            if picked:
                kwargs["index_id"] = picked

        # read_function resolves by NAME alone when file_path is passed as
        # an explicit null -- audit-mcp backfills the real path. Its Python
        # signature makes file_path a required positional, so an OMITTED
        # key both makes audit-mcp raise TypeError AND makes this validator
        # block the call pre-dispatch as "missing required ['file_path']".
        # A name-only lookup is exactly what the agent needs when
        # search_functions returns no location (it never carries one) and
        # the semantic index is not yet warm. Inject the explicit null so
        # the call forwards and the NOT-INDEXED fallback chain in forward()
        # can engage on a miss. A read_function with no name at all is left
        # to fail as genuinely malformed.
        if (
            action == "read_function"
            and kwargs.get("name")
            and not kwargs.get("file_path")
        ):
            kwargs["file_path"] = None

        # Auto-translate index_id -> path for tools that take a path
        # on disk (audit-mcp's ``detect_languages``, ``classify_strings``,
        # etc.). Callers pass index_id uniformly; rewriting them all
        # to look up the root_path themselves would touch every site,
        # so the middleware does it transparently here.
        if (
            "path" in known_param_names
            and "index_id" not in known_param_names
            and "path" not in kwargs
            and isinstance(kwargs.get("index_id"), str)
            and kwargs["index_id"]
        ):
            iid = kwargs["index_id"]
            cls = self.__class__
            if iid not in cls._INDEX_ROOTS:
                await self._refresh_index_roots(client)
            root = cls._INDEX_ROOTS.get(iid)
            if root:
                # Mutate the caller's dict in place so forward()'s POST
                # uses the translated kwargs. Rebinding (kwargs = ...)
                # only swapped the local name and left the upstream
                # normalized_kwargs reference unchanged.
                del kwargs["index_id"]
                kwargs["path"] = root
            else:
                return {
                    "status": "error",
                    "error": (
                        f"audit_mcp.{action} needs a `path` argument; the "
                        f"caller passed index_id={iid!r} but no root_path "
                        f"is cached for it. Known indexes: "
                        f"{sorted(cls._INDEX_ROOTS)}."
                    ),
                }

        # Unknown kwargs first -- they're the loud LLM-hallucination case.
        unknown = [k for k in kwargs if k not in known_param_names]
        if unknown:
            suggestions: dict[str, str] = {}
            for bad in unknown:
                close = difflib.get_close_matches(
                    bad, sorted(known_param_names), n=1, cutoff=0.5,
                )
                if close:
                    suggestions[bad] = close[0]
            valid_list = sorted(known_param_names)
            hint_parts = [
                f"'{bad}' (did you mean '{suggestions[bad]}'?)"
                if bad in suggestions else f"'{bad}'"
                for bad in unknown
            ]
            error_msg = (
                f"audit_mcp.{action} rejected: unknown kwarg(s) "
                f"{', '.join(hint_parts)}. "
                f"Valid params: {valid_list}. "
                f"Required: {sorted(required)}."
            )
            tool_hint = _MISSING_KWARG_HINTS.get(action)
            if tool_hint:
                error_msg = f"{error_msg} {tool_hint}"
            _log.warning(
                "audit_mcp_bridge: blocked %s call with unknown kwargs %s "
                "(suggestions: %s)", action, unknown, suggestions,
            )
            return {"status": "error", "error": error_msg}

        # Missing required kwargs -- fail loud rather than letting
        # audit-mcp return a less actionable error.
        missing = sorted(required - set(kwargs))
        if missing:
            valid_list = sorted(known_param_names)
            hint = _missing_kwarg_hint(action, missing, self.__class__._INDEX_ROOTS)
            error_msg = (
                f"audit_mcp.{action} rejected: missing required kwarg(s) "
                f"{missing}. Valid params: {valid_list}."
            )
            if hint:
                error_msg = f"{error_msg} {hint}"
            _log.warning(
                "audit_mcp_bridge: blocked %s call missing required %s",
                action, missing,
            )
            return {"status": "error", "error": error_msg}

        return None

    async def _refresh_index_roots(self, client: McpClient) -> None:
        """Fetch list_indexes and cache index_id -> root_path mapping.

        The fetch and the cache swap run under one lock so concurrent
        refreshes complete in order: an older response that returns
        late cannot replace a newer one and drop an index that just
        appeared.
        """
        cls = self.__class__
        async with cls._index_roots_lock():
            data = await client.post("list_indexes", {}, timeout=15.0)
            if not isinstance(data, dict):
                _log.warning(
                    "audit_mcp_bridge: list_indexes returned non-dict "
                    "payload (type=%s) -- keeping stale index roots",
                    type(data).__name__,
                )
                return
            if data.get("status") == "error":
                _log.warning(
                    "audit_mcp_bridge: list_indexes refresh failed: %s",
                    data.get("error"),
                )
                return
            roots: dict[str, str] = {}
            for idx in (data.get("indexes") or []):
                if not isinstance(idx, dict):
                    continue
                iid = idx.get("index_id")
                rp = idx.get("root_path")
                if isinstance(iid, str) and isinstance(rp, str) and iid and rp:
                    roots[iid] = rp
            if roots != cls._INDEX_ROOTS:
                cls._INDEX_ROOTS = roots
                cls.invalidate_response_cache()
                cls._POLL_ERRORS.clear()

    async def _read_lines_local(
        self, client: McpClient, kwargs: dict[str, Any],
        *, _root_refreshed: bool = False,
    ) -> dict[str, Any]:
        """Read lines [start, end] (1-indexed, inclusive) from a file
        in the indexed repo. Resolves index_id via list_indexes and
        reads the file directly from disk. Bypasses every audit_mcp
        indexer. The public forward path records the local call.

        A missing file triggers one list_indexes root refresh. When the root
        changed, resolution retries once against the new root; repeated
        identical misses are made terminal by the outer economy guard.

        Required kwargs: index_id, file_path, start, end.
        Optional: max_lines (cap, default 500, hard ceiling 1500).
        """
        # Signature-error suffix. Mirrors the ``_validate_kwargs``
        # "Valid params: [...]. Required: [...]." shape so the
        # tool_execution classifier can recognise the shared
        # ``missing required kwarg`` / ``must be integers`` /
        # ``invalid range`` / ``must be 1-indexed`` /
        # ``exceeds file length`` substrings and let the repeat-
        # failure circuit breaker fire on identical malformed calls.
        _valid_params = "['end', 'file_path', 'index_id', 'max_lines', 'start']"
        _required_params = "['file_path', 'index_id']"

        def _sig_error(msg: str, *, with_required: bool = True) -> dict[str, Any]:
            parts = [
                f"audit_mcp.read_lines rejected: {msg}.",
                f"Valid params: {_valid_params}.",
            ]
            if with_required:
                parts.append(f"Required: {_required_params}.")
            return {"status": "error", "error": " ".join(parts)}

        index_id = str(kwargs.get("index_id") or "").strip()
        file_path = str(kwargs.get("file_path") or "").strip()
        try:
            start = int(kwargs.get("start") or 0)
            end = int(kwargs.get("end") or 0)
        except (TypeError, ValueError):
            return _sig_error("start and end must be integers")
        try:
            max_lines = int(kwargs.get("max_lines") or 500)
        except (TypeError, ValueError):
            max_lines = 500
        max_lines = min(max(1, max_lines), 1500)

        if not index_id or not file_path:
            missing = [
                name
                for name, value in (
                    ("index_id", index_id),
                    ("file_path", file_path),
                )
                if not value
            ]
            return _sig_error(
                f"missing required kwarg(s) {sorted(missing)}",
                with_required=False,
            )
        if start < 1 or end < start:
            return _sig_error(
                f"invalid range start={start} end={end} "
                "(must be 1-indexed, end >= start)",
            )
        requested = end - start + 1
        if requested > max_lines:
            end = start + max_lines - 1

        cls = self.__class__
        if index_id not in cls._INDEX_ROOTS:
            await self._refresh_index_roots(client)
        root = cls._INDEX_ROOTS.get(index_id)
        if not root:
            return {
                "status": "error",
                "error": (
                    f"read_lines: unknown index_id={index_id!r}. "
                    f"Known indexes: {sorted(cls._INDEX_ROOTS)}"
                ),
            }

        # Normalize file_path and ensure the resolved path stays under
        # the index root.
        rel = file_path.lstrip("/\\").replace("\\", "/")
        abs_path = (Path(root) / rel).resolve()
        root_resolved = Path(root).resolve()
        try:
            abs_path.relative_to(root_resolved)
            in_scope = True
        except ValueError:
            in_scope = False

        # Second chance for APK targets: the index root often points
        # at one slice of the operator's android workdir
        # (jadx/<sha>/ or apk-unified-<sha>/), but MSTG-ARCH /
        # MSTG-PLATFORM audits need to read AndroidManifest.xml +
        # res/ + smali from the SIBLING apktool/<sha>/ dir. All four
        # trees are operator-owned under ``~/.android-mcp/work/``, so
        # when the index ALREADY lives there it's safe to extend the
        # allow-list to any path under the same workspace parent.
        if not in_scope:
            workdir = Path(os.environ.get(
                "ANDROID_MCP_WORKDIR", "~/.android-mcp/work",
            )).expanduser().resolve()
            try:
                root_resolved.relative_to(workdir)
                abs_path.relative_to(workdir)
                in_scope = True
            except ValueError:
                pass

        if not in_scope:
            return {
                "status": "error",
                "error": (
                    f"read_lines: file_path escapes index root: {file_path}"
                ),
            }

        # is_file() and the actual file read both touch the disk. Run
        # them in a worker thread so the asyncio event loop doesn't
        # block on multi-MB jadx-decompiled Java files.
        if not await asyncio.to_thread(abs_path.is_file):
            if not _root_refreshed:
                previous_root = root
                await self._refresh_index_roots(client)
                refreshed_root = cls._INDEX_ROOTS.get(index_id)
                if refreshed_root and refreshed_root != previous_root:
                    _log.info(
                        "read_lines STALE_ROOT_RETRY index=%s %s -> %s",
                        index_id, previous_root, refreshed_root,
                    )
                    return await self._read_lines_local(
                        client, kwargs, _root_refreshed=True,
                    )
            swap_path: Path | None = None
            if abs_path.suffix == ".kt":
                swap_path = abs_path.with_suffix(".java")
            elif abs_path.suffix == ".java":
                swap_path = abs_path.with_suffix(".kt")
            swap_exists = bool(
                swap_path is not None
                and await asyncio.to_thread(swap_path.is_file),
            )
            if swap_path is not None and swap_exists:
                _log.info(
                    "read_lines EXT_FALLBACK %s -> %s",
                    abs_path.name, swap_path.name,
                )
                abs_path = swap_path
                file_path = file_path.rsplit(".", 1)[0] + abs_path.suffix
            else:
                # JADX sibling resources fallback: APK investigations
                # want XML layouts, AndroidManifest, strings.xml. JADX
                # (with -r) emits these under a sibling ``resources/``
                # directory next to ``sources/``. audit_mcp typically
                # indexes ``sources/`` only, so a request for
                # ``res/layout/foo.xml`` misses. Walk up to the parent
                # and try ``resources/<path>`` before declaring the
                # file missing.
                resources_root = Path(root).parent / "resources"
                if rel.startswith(("res/", "assets/", "AndroidManifest.xml")):
                    alt_path = (resources_root / rel).resolve()
                    try:
                        alt_resolved_ok = (
                            alt_path.relative_to(resources_root.resolve())
                            and await asyncio.to_thread(alt_path.is_file)
                        )
                    except ValueError:
                        alt_resolved_ok = False
                    if alt_resolved_ok:
                        _log.info(
                            "read_lines RESOURCES_FALLBACK %s -> %s",
                            file_path, alt_path,
                        )
                        abs_path = alt_path
            # If we still haven't resolved abs_path to a real file,
            # the JADX-prefix walker + "did you mean" block runs
            # next. Check is_file once more so the walker only fires
            # if resources fallback ALSO missed.
            if not await asyncio.to_thread(abs_path.is_file):
                # JADX rename fuzzy match (p182ui pattern). Walk the
                # path: for every missing segment, scan the parent's
                # children for a ``p\d+<seg>`` match and rewrite the
                # path in place. If the rewrite succeeds and the
                # resulting file exists, use it.
                rewritten = await asyncio.to_thread(
                    _resolve_jadx_prefixes, Path(root), file_path,
                )
                if rewritten is not None and await asyncio.to_thread(
                    rewritten.is_file,
                ):
                    new_rel = str(
                        rewritten.relative_to(Path(root)),
                    ).replace("\\", "/")
                    _log.info(
                        "read_lines JADX_REWRITE %s -> %s",
                        file_path, new_rel,
                    )
                    abs_path = rewritten
                    file_path = new_rel
                else:
                    # Whole-tree basename fallback. If the leaf
                    # uniquely identifies ONE file under the index
                    # root, transparently resolve to it. Multiple or
                    # zero matches keep the error.
                    leaf = file_path.replace(
                        "\\", "/",
                    ).rsplit("/", 1)[-1]
                    hits = await asyncio.to_thread(
                        _search_by_basename, Path(root), leaf,
                    )
                    auto_resolved = False
                    if len(hits) == 1:
                        cand = Path(root) / hits[0]
                        if await asyncio.to_thread(cand.is_file):
                            _log.info(
                                "read_lines BASENAME_REWRITE %s -> %s",
                                file_path, hits[0],
                            )
                            abs_path = cand
                            file_path = hits[0]
                            auto_resolved = True
                    if not auto_resolved:
                        # Build a "did you mean" list by merging
                        # whole-tree basename hits with the
                        # deepest-existing-ancestor fuzzy scan. Dedupe
                        # while preserving order.
                        suggestions = await asyncio.to_thread(
                            _suggest_nearest_paths, Path(root), file_path,
                        )
                        merged: list[str] = []
                        seen: set[str] = set()
                        for item in [*hits, *suggestions]:
                            if item and item not in seen:
                                merged.append(item)
                                seen.add(item)
                        hint = (
                            f" NEAREST INDEXED PATHS: {', '.join(merged)}"
                            if merged
                            else (
                                " No similar path exists in the index. "
                                "Use semantic_search to find the "
                                "correct file."
                            )
                        )
                        is_jadx = await asyncio.to_thread(
                            _looks_like_jadx, Path(root),
                        )
                        if is_jadx:
                            guidance = (
                                "JADX renames colliding package names "
                                "(e.g. ``ui`` \u2192 ``p182ui``, "
                                "``do`` \u2192 ``p23do``); the path "
                                "in semantic_search output is the "
                                "on-disk path, USE IT VERBATIM."
                            )
                        else:
                            guidance = (
                                "The path in semantic_search output "
                                "is the on-disk path, USE IT VERBATIM."
                            )
                        return {
                            "status": "error",
                            "error": (
                                f"read_lines: file not found: "
                                f"{file_path} (resolved to {abs_path}). "
                                f"{guidance}{hint}"
                            ),
                        }

        def _read_line_window(
            path: Path, first: int, last: int,
        ) -> tuple[list[str], int]:
            # Streams the file: only lines [first, last] (1-indexed,
            # inclusive) are kept; the rest are counted, not stored,
            # so ``total_lines_in_file`` stays exact without loading
            # the whole file.
            with path.open("r", encoding="utf-8", errors="replace") as f:
                skipped = sum(1 for _ in itertools.islice(f, first - 1))
                window = list(itertools.islice(f, last - first + 1))
                trailing = sum(1 for _ in f)
            return window, skipped + len(window) + trailing

        try:
            slice_lines, total = await asyncio.to_thread(
                _read_line_window, abs_path, start, end,
            )
        except OSError as exc:
            return {
                "status": "error",
                "error": f"read_lines: read failed: {exc}",
            }

        if start > total:
            return _sig_error(
                f"start={start} exceeds file length {total}",
            )
        actual_end = min(end, total)
        content = "".join(slice_lines)
        return {
            "status": "ready",
            "file_path": file_path,
            "start_line": start,
            "end_line": actual_end,
            "total_lines_in_file": total,
            "content": content,
        }
