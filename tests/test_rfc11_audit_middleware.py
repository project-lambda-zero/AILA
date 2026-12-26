"""RFC-11 Tier C -- AuditMcpMiddleware behaviour tests.

Every scenario runs against a FAKE transport monkeypatched onto
:class:`aila.platform.mcp.client.McpClient._http_post` -- no live
audit-mcp server, no live registry, no live catalog. Class-level
middleware caches (spec cache, alias map, index roots, tool
semaphores) are snapshotted per test so cross-test bleed cannot
mask a bug.

Coverage:

* ``read_lines`` reads a real temp file slice and writes one local recorder
  row with bounded argument/result telemetry but no HTTP status.
* ``read_function(name='toString')`` refuses BEFORE the HTTP hop
  with ``_bridge_policy: 'generic_name_blocked'``.
* An unknown kwarg on a known tool short-circuits with a
  :mod:`difflib` "did you mean" suggestion and never posts.
* ``read_function`` returning ``not indexed`` + ``file_path`` set
  falls back to the disk read and returns a ``_bridge_note`` while
  the single recorder row records the final ``ready`` status.
* A plain success round-trips: one HTTP post, one recorder row with
  final ``ready`` status, payload verbatim from the fake transport.
"""
from __future__ import annotations

import asyncio
import tempfile
import time
import weakref
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import pytest

from aila.platform.llm.correlation import correlation_scope
from aila.platform.mcp.client import McpClient
from aila.platform.mcp.middleware.audit import AuditMcpMiddleware
from aila.platform.mcp.server_specs import spec_for

__all__: list[str] = []


# ── fake transport + recorder ────────────────────────────────────────


class _FakeResponse:
    """Minimal ``httpx.Response`` stand-in for the middleware's parser."""

    def __init__(
        self,
        *,
        status_code: int = 200,
        json_body: Any = None,
        text_body: str = "",
    ) -> None:
        self.status_code = status_code
        self._json = json_body if json_body is not None else {"status": "ready"}
        self.text = text_body

    def json(self) -> Any:
        return self._json


class _FakeTransport:
    """Records every ``_http_post`` call; serves queued responses per action.

    ``client._http_post`` is the private hook the middleware reaches into
    for every server call (primary dispatch + prewarm + fallback). Each
    invocation records ``{url, payload, timeout}`` and returns the
    response registered for the tool name in ``responses``. Unknown
    tools default to an empty ``{"status": "ready"}`` body so tests
    only need to name the responses that actually matter for the
    scenario under test.
    """

    def __init__(self) -> None:
        self.posts: list[dict[str, Any]] = []
        self.responses: dict[str, Any] = {}

    def set_response(self, action: str, response: _FakeResponse) -> None:
        self.responses[action] = response

    def set_response_sequence(
        self, action: str, responses: list[_FakeResponse],
    ) -> None:
        self.responses[action] = list(responses)

    async def http_post(
        self, url: str, payload: dict[str, Any], timeout: float,
    ) -> _FakeResponse:
        self.posts.append(
            {"url": url, "payload": payload, "timeout": timeout},
        )
        action = url.rsplit("/tools/", 1)[-1]
        registered = self.responses.get(action)
        if isinstance(registered, list):
            resp = registered.pop(0) if len(registered) > 1 else registered[0]
        else:
            resp = registered
        if resp is None:
            return _FakeResponse(
                status_code=200, json_body={"status": "ready"},
            )
        return resp


class _RecordingRecorder:
    """Captures every ``recorder_context`` envelope + its final ctx dict.

    The outer middleware opens one task-local recorder envelope per logical
    call; the transport's nested recorded section reuses it. The factory
    receives ``server_id`` / ``base_url`` / ``action`` / ``instance_id``
    kwargs and yields a mutable dict annotated with final status, telemetry,
    and cache provenance.
    """

    def __init__(self) -> None:
        self.rows: list[dict[str, Any]] = []

    def __call__(self, **kwargs: Any) -> Any:
        return self._context(kwargs)

    @asynccontextmanager
    async def _context(self, kwargs: dict[str, Any]):
        row = dict(kwargs)
        self.rows.append(row)
        yield row


def _make_client_and_transport(
    recorder: _RecordingRecorder | None = None,
) -> tuple[McpClient, _FakeTransport]:
    """Build an ``McpClient`` pinned at a fake URL with the fake transport."""
    transport = _FakeTransport()
    client = McpClient(
        server_id="audit_mcp",
        base_url="http://fake-audit",
        timeout=30.0,
        recorder=recorder,
    )
    # Monkey-patch the private transport hook so no real httpx call
    # ever fires. Preserves the client's ctx-handling + status
    # normalisation on top.
    client._http_post = transport.http_post  # type: ignore[method-assign]
    return client, transport


# ── shared fixtures ──────────────────────────────────────────────────


@pytest.fixture(autouse=True)
def _reset_middleware_class_state():
    """Snapshot and restore every class-level cache the middleware owns.

    ``_SPEC_CACHE`` / ``_SPEC_CACHE_FETCHED_AT`` / ``_AUTO_ALIAS_MAP`` /
    ``_INDEX_ROOTS`` / ``_TOOL_SEMAPHORES`` / ``_INDEX_ROOTS_LOCKS`` are
    class attributes shared
    across every middleware instance in the process -- restoring them
    per test guarantees one test's cache mutation cannot mask the next
    test's assertion.
    """
    cls = AuditMcpMiddleware
    prev = {
        "_SPEC_CACHE": cls._SPEC_CACHE,
        "_SPEC_CACHE_FETCHED_AT": cls._SPEC_CACHE_FETCHED_AT,
        "_AUTO_ALIAS_MAP": cls._AUTO_ALIAS_MAP,
        "_KNOWN_PARAMS": cls._KNOWN_PARAMS,
        "_INDEX_ROOTS": cls._INDEX_ROOTS,
        "_TOOL_SEMAPHORES": cls._TOOL_SEMAPHORES,
        "_INDEX_ROOTS_LOCKS": cls._INDEX_ROOTS_LOCKS,
        "_RESPONSE_CACHE": cls._RESPONSE_CACHE,
        "_RESPONSE_CACHE_BYTES": cls._RESPONSE_CACHE_BYTES,
        "_NOT_FOUND_ATTEMPTS": cls._NOT_FOUND_ATTEMPTS,
        "_POLL_ERRORS": cls._POLL_ERRORS,
        "_TOOL_USAGE_CACHE": cls._TOOL_USAGE_CACHE,
        "_TOOL_USAGE_FETCHED_AT": cls._TOOL_USAGE_FETCHED_AT,
        "_PROMPT_TOOL_NAMES": cls._PROMPT_TOOL_NAMES,
    }
    cls._SPEC_CACHE = None
    cls._SPEC_CACHE_FETCHED_AT = None
    cls._AUTO_ALIAS_MAP = {}
    cls._KNOWN_PARAMS = {}
    cls._INDEX_ROOTS = {}
    cls._TOOL_SEMAPHORES = weakref.WeakKeyDictionary()
    cls._INDEX_ROOTS_LOCKS = weakref.WeakKeyDictionary()
    cls._RESPONSE_CACHE = type(cls._RESPONSE_CACHE)()
    cls._RESPONSE_CACHE_BYTES = 0
    cls._NOT_FOUND_ATTEMPTS = type(cls._NOT_FOUND_ATTEMPTS)()
    cls._POLL_ERRORS = type(cls._POLL_ERRORS)()
    cls._TOOL_USAGE_CACHE = None
    cls._TOOL_USAGE_FETCHED_AT = None
    cls._PROMPT_TOOL_NAMES = None
    yield
    cls._SPEC_CACHE = prev["_SPEC_CACHE"]
    cls._SPEC_CACHE_FETCHED_AT = prev["_SPEC_CACHE_FETCHED_AT"]
    cls._AUTO_ALIAS_MAP = prev["_AUTO_ALIAS_MAP"]
    cls._KNOWN_PARAMS = prev["_KNOWN_PARAMS"]
    cls._INDEX_ROOTS = prev["_INDEX_ROOTS"]
    cls._TOOL_SEMAPHORES = prev["_TOOL_SEMAPHORES"]
    cls._INDEX_ROOTS_LOCKS = prev["_INDEX_ROOTS_LOCKS"]
    cls._RESPONSE_CACHE = prev["_RESPONSE_CACHE"]
    cls._RESPONSE_CACHE_BYTES = prev["_RESPONSE_CACHE_BYTES"]
    cls._NOT_FOUND_ATTEMPTS = prev["_NOT_FOUND_ATTEMPTS"]
    cls._POLL_ERRORS = prev["_POLL_ERRORS"]
    cls._TOOL_USAGE_CACHE = prev["_TOOL_USAGE_CACHE"]
    cls._TOOL_USAGE_FETCHED_AT = prev["_TOOL_USAGE_FETCHED_AT"]
    cls._PROMPT_TOOL_NAMES = prev["_PROMPT_TOOL_NAMES"]


@pytest.fixture(autouse=True)
def _no_prewarm_workers(monkeypatch: pytest.MonkeyPatch) -> None:
    """Ensure ``AUDIT_MCP_WORKERS`` is unset so prewarm fan-out skips.

    With workers >= 2 the middleware fires 8+ parallel ``summary`` /
    ``semble_stats`` posts against ``client._http_post``, which would
    pollute the transport's ``posts`` list and break the strict
    "one HTTP post per success case" assertions below.
    """
    monkeypatch.delenv("AUDIT_MCP_WORKERS", raising=False)
    monkeypatch.delenv("AUDIT_MCP_SCHEMA_CACHE_TTL_S", raising=False)


def _seed_spec_cache(specs: list[dict[str, Any]]) -> None:
    """Prime the class-level spec cache so no ``GET /tools`` fetch fires."""
    AuditMcpMiddleware._SPEC_CACHE = specs
    AuditMcpMiddleware._SPEC_CACHE_FETCHED_AT = time.monotonic()


def _new_middleware() -> AuditMcpMiddleware:
    return AuditMcpMiddleware(spec=spec_for("audit_mcp"), module_id="test")


# ── (a) read_lines virtual tool ──────────────────────────────────────


async def test_read_lines_returns_slice_and_writes_recorder_row() -> None:
    """The virtual ``read_lines`` reads disk and records its local outcome."""
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        rel = Path("src") / "hello.py"
        target = root / rel
        target.parent.mkdir(parents=True)
        target.write_text(
            "line1\nline2\nline3\nline4\nline5\n", encoding="utf-8",
        )

        recorder = _RecordingRecorder()
        client, transport = _make_client_and_transport(recorder=recorder)
        # Pre-populate the class-level index-root cache so no
        # list_indexes HTTP hop is needed. The disk read stays local.
        AuditMcpMiddleware._INDEX_ROOTS = {"idx1": str(root)}

        mw = _new_middleware()
        result = await mw.forward(client, "read_lines", {
            "index_id": "idx1",
            "file_path": "src/hello.py",
            "start": 2,
            "end": 4,
        })

    assert result["status"] == "ready"
    assert result["file_path"] == "src/hello.py"
    assert result["start_line"] == 2
    assert result["end_line"] == 4
    assert result["total_lines_in_file"] == 5
    assert result["content"] == "line2\nline3\nline4\n"

    # Virtual calls still produce one local audit row, with no HTTP status.
    assert len(recorder.rows) == 1
    row = recorder.rows[0]
    assert row["action"] == "read_lines"
    assert row["status"] == "ready"
    assert row["http_status"] is None
    assert row["cached"] is False
    assert row["result_bytes"] > 0
    assert "src/hello.py" in row["args"]
    # Virtual tool: no HTTP post fired.
    assert transport.posts == []


# ── (b) generic-Java-name pre-refuse ──────────────────────────────────


async def test_generic_java_name_read_function_returns_policy_error() -> None:
    """``read_function(name='toString')`` is refused BEFORE any HTTP hop."""
    recorder = _RecordingRecorder()
    client, transport = _make_client_and_transport(recorder=recorder)
    # Seed the schema so _validate_kwargs passes (no unknown-kwarg refusal).
    _seed_spec_cache([{
        "name": "read_function",
        "description": "read a function body",
        "params": [
            {"name": "index_id", "type": "string", "required": True},
            {"name": "name", "type": "string", "required": True},
            {"name": "file_path", "type": "string", "required": False},
        ],
        "required": ["index_id", "name"],
    }])

    mw = _new_middleware()
    result = await mw.forward(client, "read_function", {
        "index_id": "idx1",
        "name": "toString",
    })

    assert result["status"] == "error"
    assert result["_bridge_policy"] == "generic_name_blocked"
    assert "toString" in result["error"]
    assert "generic method/constructor" in result["error"]
    # Refusal fires BEFORE the HTTP POST but remains operator-visible.
    assert len(recorder.rows) == 1
    assert recorder.rows[0]["status"] == "error"
    assert recorder.rows[0]["error_kind"] == "local_policy"
    assert "generic method" in recorder.rows[0]["error_excerpt"]
    assert transport.posts == []


# ── (c) unknown-kwarg validation with difflib suggestion ─────────────


async def test_unknown_kwarg_short_circuits_with_difflib_suggestion() -> None:
    """An LLM-hallucinated kwarg is blocked pre-HTTP with a "did you mean"."""
    recorder = _RecordingRecorder()
    client, transport = _make_client_and_transport(recorder=recorder)
    _seed_spec_cache([{
        "name": "fuzzing_targets",
        "description": "rank targets by fuzz priority",
        "params": [
            {"name": "index_id", "type": "string", "required": True},
            {"name": "top_k", "type": "integer", "required": False},
        ],
        "required": ["index_id"],
    }])

    mw = _new_middleware()
    result = await mw.forward(client, "fuzzing_targets", {
        "index_id": "idx1",
        "top_p": 5,  # LLM habit -- fuzzing_targets does not take this
    })

    assert result["status"] == "error"
    # Names the offending kwarg + the closest valid one via difflib.
    assert "unknown kwarg" in result["error"]
    assert "'top_p'" in result["error"]
    assert "did you mean 'top_k'" in result["error"]
    # Validation short-circuits before HTTP and records a local failure.
    assert len(recorder.rows) == 1
    assert recorder.rows[0]["status"] == "error"
    assert recorder.rows[0]["error_kind"] == "local_validation"
    assert "unknown kwarg" in recorder.rows[0]["error_excerpt"]
    assert recorder.rows[0]["http_status"] is None
    assert transport.posts == []


# ── (d) read_function NOT-INDEXED + file_hint -> file fallback ──────


async def test_read_function_not_indexed_falls_back_to_read_lines() -> None:
    """``not indexed`` + ``file_path`` chains to disk read + ``_bridge_note``."""
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        target = root / "src" / "app.java"
        target.parent.mkdir(parents=True)
        # 15 lines, well under the fallback's start=1 end=400 window.
        target.write_text(
            "\n".join(f"line{i}" for i in range(1, 16)) + "\n",
            encoding="utf-8",
        )

        recorder = _RecordingRecorder()
        client, transport = _make_client_and_transport(recorder=recorder)
        _seed_spec_cache([{
            "name": "read_function",
            "description": "read a function body",
            "params": [
                {"name": "index_id", "type": "string", "required": True},
                {"name": "name", "type": "string", "required": True},
                {"name": "file_path", "type": "string", "required": False},
            ],
            "required": ["index_id", "name"],
        }])
        AuditMcpMiddleware._INDEX_ROOTS = {"idx1": str(root)}

        # Primary read_function returns 200 with an in-body error the
        # middleware detects via the ``not indexed`` substring match.
        transport.set_response(
            "read_function",
            _FakeResponse(json_body={
                "status": "error",
                "error": "function 'someMethod' is not indexed",
            }),
        )

        mw = _new_middleware()
        result = await mw.forward(client, "read_function", {
            "index_id": "idx1",
            # Lowercase-first + no separators: class-rewrite skips,
            # bare-name retry skips, file fallback fires.
            "name": "someMethod",
            "file_path": "src/app.java",
        })

    assert result["status"] == "ready"
    assert result["file_path"] == "src/app.java"
    assert result["start_line"] == 1
    assert result["end_line"] == 15
    assert result["total_lines_in_file"] == 15
    assert result["content"].startswith("line1\n")
    assert "_bridge_note" in result
    assert "not in the function index" in result["_bridge_note"]

    # Exactly one HTTP post -- the primary read_function. The file
    # fallback is a local disk read.
    assert len(transport.posts) == 1
    assert transport.posts[0]["url"].endswith("/tools/read_function")

    # Exactly one recorder envelope; the fallback overwrites the
    # status so the recorded row shows the final resolution.
    assert len(recorder.rows) == 1
    row = recorder.rows[0]
    assert row["action"] == "read_function"
    assert row["status"] == "ready"


# ── (e) plain success round-trip ─────────────────────────────────────


async def test_plain_success_roundtrips_one_post_one_row() -> None:
    """Success path: one HTTP post, one recorder row, payload preserved."""
    recorder = _RecordingRecorder()
    client, transport = _make_client_and_transport(recorder=recorder)
    _seed_spec_cache([{
        "name": "search_functions",
        "description": "regex search of function names",
        "params": [
            {"name": "index_id", "type": "string", "required": True},
            {"name": "pattern", "type": "string", "required": True},
            {"name": "limit", "type": "integer", "required": False},
        ],
        "required": ["index_id", "pattern"],
    }])
    transport.set_response(
        "search_functions",
        _FakeResponse(json_body={
            "matches": [{"name": "fooBar"}, {"name": "fooBaz"}],
            "total": 2,
        }),
    )

    mw = _new_middleware()
    result = await mw.forward(client, "search_functions", {
        "index_id": "idx1",
        "pattern": "foo",
    })

    # Status was missing from the fake body; client.post injects
    # "ready" on HTTP 2xx and the middleware's status injection is
    # then a no-op.
    assert result["status"] == "ready"
    assert result["matches"] == [{"name": "fooBar"}, {"name": "fooBaz"}]
    assert result["total"] == 2

    assert len(transport.posts) == 1
    post = transport.posts[0]
    assert post["url"] == "http://fake-audit/tools/search_functions"
    assert post["payload"] == {"index_id": "idx1", "pattern": "foo"}

    assert len(recorder.rows) == 1
    row = recorder.rows[0]
    assert row["action"] == "search_functions"
    assert row["server_id"] == "audit_mcp"
    assert row["status"] == "ready"
    assert row["http_status"] == 200


# ── (f) issue #205 hardening ─────────────────────────────────────────


async def _contend_tool_semaphore(tool: str) -> asyncio.BoundedSemaphore:
    """Saturate ``tool``'s semaphore and force one waiter onto the loop.

    A contended ``acquire`` binds the semaphore to the running loop, so
    reusing the same object on a later loop is what used to raise
    ``RuntimeError: ... is bound to a different event loop``.
    """
    sem = AuditMcpMiddleware._tool_semaphore(tool)
    assert sem is not None
    assert AuditMcpMiddleware._tool_semaphore(tool) is sem
    cap = AuditMcpMiddleware._HEAVY_TOOL_CAPS[tool]
    for _ in range(cap):
        await sem.acquire()
    waiter = asyncio.create_task(sem.acquire())
    await asyncio.sleep(0)
    assert not waiter.done()  # cap is enforced within one loop
    sem.release()
    await asyncio.wait_for(waiter, timeout=1.0)
    for _ in range(cap):
        sem.release()
    return sem


def test_tool_semaphore_is_fresh_per_event_loop() -> None:
    """A recreated event loop gets its own heavy-tool semaphore."""
    loops = [asyncio.new_event_loop(), asyncio.new_event_loop()]
    try:
        sems = [
            loop.run_until_complete(_contend_tool_semaphore("fuzzing_targets"))
            for loop in loops
        ]
    finally:
        for loop in loops:
            loop.close()
    assert sems[0] is not sems[1]


async def test_read_lines_window_matches_readlines_slice(tmp_path: Path) -> None:
    """The streamed window equals the old ``readlines()[start-1:end]`` slice."""
    target = tmp_path / "multi.txt"
    target.write_bytes(
        "alpha\nbeta\r\ngamma \u00e9\n\ndelta\xff\nlast-no-newline".encode(
            "latin-1",
        ),
    )
    with target.open("r", encoding="utf-8", errors="replace") as f:
        reference = f.readlines()
    total = len(reference)

    AuditMcpMiddleware._INDEX_ROOTS = {"idx1": str(tmp_path)}
    client, transport = _make_client_and_transport()
    mw = _new_middleware()

    for start, end in [(1, 1), (2, 4), (1, total), (3, total + 50), (total, total)]:
        result = await mw._read_lines_local(client, {
            "index_id": "idx1",
            "file_path": "multi.txt",
            "start": start,
            "end": end,
        })
        assert result["status"] == "ready", result
        assert result["content"] == "".join(reference[start - 1:min(end, total)])
        assert result["start_line"] == start
        assert result["end_line"] == min(end, total)
        assert result["total_lines_in_file"] == total

    past_eof = await mw._read_lines_local(client, {
        "index_id": "idx1",
        "file_path": "multi.txt",
        "start": total + 1,
        "end": total + 5,
    })
    assert past_eof["status"] == "error"
    assert f"start={total + 1} exceeds file length {total}" in past_eof["error"]
    assert transport.posts == []


async def test_refresh_index_roots_serialises_concurrent_refreshes() -> None:
    """A slow, older list_indexes reply cannot overwrite a newer one."""

    class _OrderedListIndexes:
        def __init__(self) -> None:
            self.calls = 0

        async def post(
            self, action: str, payload: dict[str, Any], *, timeout: float,
        ) -> dict[str, Any]:
            assert action == "list_indexes"
            self.calls += 1
            if self.calls == 1:
                await asyncio.sleep(0.05)
                return {"indexes": [{"index_id": "old", "root_path": "/old"}]}
            return {"indexes": [
                {"index_id": "old", "root_path": "/old"},
                {"index_id": "new", "root_path": "/new"},
            ]}

    client = _OrderedListIndexes()
    mw = _new_middleware()
    first = asyncio.create_task(mw._refresh_index_roots(client))  # type: ignore[arg-type]
    await asyncio.sleep(0)
    await asyncio.gather(
        first, mw._refresh_index_roots(client),  # type: ignore[arg-type]
    )
    assert AuditMcpMiddleware._INDEX_ROOTS == {"old": "/old", "new": "/new"}


async def test_prewarm_fanout_is_capped(monkeypatch: pytest.MonkeyPatch) -> None:
    """Large worker counts stop at the fan-out ceiling; small ones keep 4x."""
    cap = AuditMcpMiddleware._PREWARM_FANOUT_MAX
    for workers, expected in [(2, 8), (100, cap)]:
        monkeypatch.setenv("AUDIT_MCP_WORKERS", str(workers))
        client, transport = _make_client_and_transport()
        mw = _new_middleware()
        await mw._ensure_prewarmed(client, "idx1")
        assert len(transport.posts) == expected


async def test_successful_response_replay_skips_upstream_and_records_provenance() -> None:
    recorder = _RecordingRecorder()
    client, transport = _make_client_and_transport(recorder)
    _seed_spec_cache([{
        "name": "callers_of",
        "params": [
            {"name": "index_id", "required": True},
            {"name": "name", "required": True},
            {"name": "include_virtual", "required": False},
        ],
        "required": ["index_id", "name"],
    }])
    transport.set_response("callers_of", _FakeResponse(json_body={
        "status": "ready", "callers": [{"name": "handle_request"}], "total": 1,
    }))
    mw = _new_middleware()
    args = {"name": "tokenize", "index_id": "idx1"}

    with correlation_scope(investigation_id="inv-cache", branch_id="br-a", turn_number=7):
        first = await mw.forward(client, "callers_of", args)
    with correlation_scope(investigation_id="inv-cache", branch_id="br-b", turn_number=8):
        replay = await mw.forward(client, "callers_of", args)

    assert "cached" not in first
    assert replay["cached"] is True
    assert replay["_cache_provenance"]["original_branch_id"] == "br-a"
    assert replay["_cache_provenance"]["original_turn_number"] == 7
    assert "already made at turn 7" in replay["_bridge_note"]
    assert len(transport.posts) == 1
    assert len(recorder.rows) == 2
    assert recorder.rows[0]["cached"] is False
    assert recorder.rows[1]["cached"] is True
    assert recorder.rows[1]["status"] == "ready"
    assert recorder.rows[1]["result_bytes"] > 0
    assert recorder.rows[1]["error_kind"] is None


async def test_cache_is_bounded_by_entries_and_bytes(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(AuditMcpMiddleware, "_RESPONSE_CACHE_MAX_ENTRIES", 2)
    monkeypatch.setattr(AuditMcpMiddleware, "_RESPONSE_CACHE_MAX_BYTES", 180)
    monkeypatch.setattr(AuditMcpMiddleware, "_RESPONSE_CACHE_MAX_ENTRY_BYTES", 100)
    mw = _new_middleware()
    for key, value in (("a", "x" * 20), ("b", "y" * 20), ("c", "z" * 20)):
        mw._cache_store("search_functions", key, {"status": "ready", "value": value})
    mw._cache_store("search_functions", "huge", {"status": "ready", "value": "q" * 500})

    assert 0 < len(AuditMcpMiddleware._RESPONSE_CACHE) <= 2
    assert 0 < AuditMcpMiddleware._RESPONSE_CACHE_BYTES <= 180
    assert "huge" not in AuditMcpMiddleware._RESPONSE_CACHE
    AuditMcpMiddleware.invalidate_response_cache()
    assert not AuditMcpMiddleware._RESPONSE_CACHE
    assert AuditMcpMiddleware._RESPONSE_CACHE_BYTES == 0


async def test_null_investigation_poll_error_loop_is_braked_and_logged() -> None:
    recorder = _RecordingRecorder()
    client, transport = _make_client_and_transport(recorder)
    _seed_spec_cache([{
        "name": "poll_index",
        "params": [{"name": "task_id", "required": True}],
        "required": ["task_id"],
    }])
    transport.set_response("poll_index", _FakeResponse(json_body={
        "status": "error", "error": {"message": "index task disappeared"},
    }))
    mw = _new_middleware()
    results = [
        await mw.forward(client, "poll_index", {"task_id": "task-null"})
        for _ in range(3)
    ]

    assert len(transport.posts) == 2
    assert len(recorder.rows) == 3
    assert results[2]["_bridge_policy"] == "poll_loop_blocked"
    assert "TERMINAL" in results[2]["error"]
    assert all(row["error_excerpt"] for row in recorder.rows)
    assert recorder.rows[0]["error_excerpt"] == "index task disappeared"
    assert recorder.rows[-1]["error_kind"] == "poll_loop_blocked"


async def test_read_lines_refreshes_stale_root_and_retries_once(tmp_path: Path) -> None:
    old_root = tmp_path / "old"
    new_root = tmp_path / "new"
    old_root.mkdir()
    source = new_root / "src" / "app.py"
    source.parent.mkdir(parents=True)
    source.write_text("one\ntwo\nthree\n", encoding="utf-8")
    AuditMcpMiddleware._INDEX_ROOTS = {"idx1": str(old_root)}
    recorder = _RecordingRecorder()
    client, transport = _make_client_and_transport(recorder)
    transport.set_response("list_indexes", _FakeResponse(json_body={
        "status": "ready",
        "indexes": [{"index_id": "idx1", "root_path": str(new_root)}],
    }))
    mw = _new_middleware()

    result = await mw.forward(client, "read_lines", {
        "index_id": "idx1", "file_path": "src/app.py", "start": 2, "end": 3,
    })

    assert result["status"] == "ready"
    assert result["content"] == "two\nthree\n"
    assert AuditMcpMiddleware._INDEX_ROOTS["idx1"] == str(new_root)
    assert [post["url"].rsplit("/", 1)[-1] for post in transport.posts] == ["list_indexes"]
    assert len(recorder.rows) == 1
    assert recorder.rows[0]["status"] == "ready"


async def test_read_lines_not_found_is_retry_once_then_terminal(tmp_path: Path) -> None:
    AuditMcpMiddleware._INDEX_ROOTS = {"idx1": str(tmp_path)}
    recorder = _RecordingRecorder()
    client, transport = _make_client_and_transport(recorder)
    transport.set_response("list_indexes", _FakeResponse(json_body={
        "status": "ready",
        "indexes": [{"index_id": "idx1", "root_path": str(tmp_path)}],
    }))
    mw = _new_middleware()
    args = {
        "index_id": "idx1", "file_path": "missing.py", "start": 1, "end": 5,
    }

    first = await mw.forward(client, "read_lines", args)
    second = await mw.forward(client, "read_lines", args)
    third = await mw.forward(client, "read_lines", args)

    assert first["_bridge_policy"] == "not_found_retry_available"
    assert second["_bridge_policy"] == "not_found_terminal"
    assert third["_terminal_replay"] is True
    assert "Do NOT issue it again" in third["error"]
    assert len(transport.posts) == 2
    assert len(recorder.rows) == 3
    assert all(row["error_kind"] == "not_found" for row in recorder.rows)


async def test_agent_heavy_tool_submits_then_polls_to_terminal_result() -> None:
    recorder = _RecordingRecorder()
    client, transport = _make_client_and_transport(recorder)
    _seed_spec_cache([{
        "name": "fuzzing_targets",
        "params": [
            {"name": "index_id", "required": True},
            {"name": "limit", "required": False},
        ],
        "required": ["index_id"],
    }])
    transport.set_response("fuzzing_targets", _FakeResponse(json_body={
        "status": "pending", "task_id": "fuzz-1",
    }))
    transport.set_response_sequence("poll_task", [
        _FakeResponse(json_body={"status": "running", "task_id": "fuzz-1"}),
        _FakeResponse(json_body={
            "status": "completed", "task_id": "fuzz-1",
            "targets": [{"function_name": "parse", "complexity": 9}],
            "total_candidates": 1,
        }),
    ])
    mw = _new_middleware()
    mw._heavy_poll_interval_s = 0.0

    with correlation_scope(investigation_id="inv-heavy", branch_id="br-heavy", turn_number=3):
        result = await mw.forward(client, "fuzzing_targets", {
            "index_id": "idx1", "limit": 5,
        })

    assert result["status"] == "completed"
    assert result["task_id"] == "fuzz-1"
    assert result["targets"][0]["function_name"] == "parse"
    assert "no duplicate submission" in result["_bridge_note"]
    assert [post["url"].rsplit("/tools/", 1)[-1] for post in transport.posts] == [
        "fuzzing_targets", "poll_task", "poll_task",
    ]
    assert len(recorder.rows) == 1
    assert recorder.rows[0]["action"] == "fuzzing_targets"
    assert recorder.rows[0]["status"] == "ready"
    assert recorder.rows[0]["result_bytes"] > 0

    # Outside an investigation the stage owner keeps its own deadline and poll
    # loop; middleware returns the submission instead of imposing a 300s cap.
    stage_result = await mw.forward(client, "fuzzing_targets", {
        "index_id": "idx1", "limit": 5,
    })
    assert stage_result["status"] == "pending"
    assert len(transport.posts) == 4
    assert transport.posts[-1]["url"].endswith("/tools/fuzzing_targets")
    assert recorder.rows[-1]["status"] == "pending"


async def test_usage_pruning_keeps_required_tools_and_full_validation_schema(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    specs = [
        {"name": "read_lines", "params": [], "required": []},
        {"name": "read_function", "params": [], "required": []},
        *[
            {"name": f"tool{pos:02d}", "params": [], "required": []}
            for pos in range(40)
        ],
    ]
    _seed_spec_cache(specs)
    monkeypatch.setattr(AuditMcpMiddleware, "_CATALOG_MAX_TOOLS", 3)
    AuditMcpMiddleware._TOOL_USAGE_CACHE = {"tool00": 9, "tool01": 2}
    AuditMcpMiddleware._TOOL_USAGE_FETCHED_AT = time.monotonic()
    client, _ = _make_client_and_transport()
    mw = _new_middleware()

    pruned = await mw.list_tool_specs(client)

    assert [spec["name"] for spec in pruned] == [
        "read_lines", "read_function", "tool00",
    ]
    AuditMcpMiddleware._TOOL_USAGE_CACHE = {"tool01": 100}
    assert [spec["name"] for spec in await mw.list_tool_specs(client)] == [
        "read_lines", "read_function", "tool00",
    ]
    # A pruned optional tool remains valid for direct dispatch and validation.
    assert await mw._validate_kwargs(client, "tool01", {}) is None


async def test_schema_ttl_zero_refetches_and_explicit_invalidation_clears_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class _SchemaClient:
        def __init__(self) -> None:
            self.fetches = 0
            self.invalidations = 0

        def invalidate_spec_cache(self) -> None:
            self.invalidations += 1

        async def list_tool_specs(self) -> list[dict[str, Any]]:
            self.fetches += 1
            return [{"name": "search_functions", "params": [], "required": []}]

    monkeypatch.setenv("AUDIT_MCP_SCHEMA_CACHE_TTL_S", "0")
    client = _SchemaClient()
    mw = _new_middleware()
    await mw._full_tool_specs(client)  # type: ignore[arg-type]
    await mw._full_tool_specs(client)  # type: ignore[arg-type]
    assert client.fetches == 2
    assert client.invalidations == 2

    mw.invalidate_caches(client)  # type: ignore[arg-type]
    assert client.invalidations == 3
    assert AuditMcpMiddleware._SPEC_CACHE is None
    assert AuditMcpMiddleware._SPEC_CACHE_FETCHED_AT is None
