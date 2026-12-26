"""Dissect runner arguments remain literal on both analyzer shell families (#534)."""
from __future__ import annotations

import base64
import re
import shlex
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from aila.modules.forensics.tools import _ssh_helper
from aila.modules.forensics.tools.dissect_runner import DissectRunnerTool

_MODULES = {
    "target_info": "dissect.target.tools.info",
    "target_query": "dissect.target.tools.query",
    "target_fs": "dissect.target.tools.fs",
}
_PATHS = [
    "/evidence/case image.raw",
    '/evidence/case"image.raw',
    "/evidence/case'image.raw",
    "/evidence/$(id);`id`&&id|id>out.raw",
    "/evidence/line\nbreak.raw",
]
_PS_LITERAL_RE = re.compile(r"'((?:[^']|'')*)'")


class _RecordingSsh:
    def __init__(self) -> None:
        self.calls: list[tuple[dict, str, float]] = []

    async def run_command(self, integration: dict, command: str, timeout_seconds: float) -> str:
        self.calls.append((integration, command, timeout_seconds))
        return "dissect output"


async def _run_command(
    monkeypatch: pytest.MonkeyPatch,
    action: str,
    evidence_path: str,
    analyzer_os: str,
    query_function: str | None = None,
) -> str:
    ssh = _RecordingSsh()
    get_ssh = AsyncMock(return_value=ssh)
    monkeypatch.setattr(_ssh_helper, "get_ssh_service", get_ssh)
    tool = DissectRunnerTool(MagicMock())
    integration = {"host": "analyzer.invalid"}

    result = await tool.forward(
        action=action,
        evidence_path=evidence_path,
        query_function=query_function,
        integration=integration,
        analyzer_os=analyzer_os,
    )

    assert result == "dissect output"
    get_ssh.assert_awaited_once_with(tool.settings)
    assert ssh.calls == [(integration, ssh.calls[0][1], 300.0)]
    return ssh.calls[0][1]


def _words(command: str) -> list[str]:
    lexer = shlex.shlex(command, posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    return list(lexer)


def _has_live_expansion(command: str) -> bool:
    quote: str | None = None
    escaped = False
    for char in command:
        if escaped:
            escaped = False
        elif quote == "'":
            quote = None if char == "'" else quote
        elif char == "\\":
            escaped = True
        elif quote == '"' and char == '"':
            quote = None
        elif quote is None and char in "'\"":
            quote = char
        elif char in "$`":
            return True
    return False


def _decode_windows_command(command: str) -> str:
    prefix = "powershell -NoProfile -EncodedCommand "
    assert command.startswith(prefix)
    payload = command.removeprefix(prefix)
    return base64.b64decode(payload, validate=True).decode("utf-16-le")


def _assert_windows_arguments(command: str, action: str, values: list[str]) -> None:
    script = _decode_windows_command(command)
    literals = [value.replace("''", "'") for value in _PS_LITERAL_RE.findall(script)]
    assert literals == values

    normalized = _PS_LITERAL_RE.sub("<ARG>", script)
    query_args = "-f <ARG> " if action == "target_query" else ""
    assert normalized == f"python -m {_MODULES[action]} {query_args}<ARG>"


@pytest.mark.parametrize("action", _MODULES)
@pytest.mark.parametrize("analyzer_os", ["linux", "windows"])
async def test_benign_commands_keep_their_invocation_shape(
    monkeypatch: pytest.MonkeyPatch, action: str, analyzer_os: str,
) -> None:
    evidence = "/evidence/disk.raw" if analyzer_os == "linux" else r"C:\evidence\disk.raw"

    command = await _run_command(monkeypatch, action, evidence, analyzer_os)

    if analyzer_os == "windows":
        values = ["hostname", evidence] if action == "target_query" else [evidence]
        _assert_windows_arguments(command, action, values)
        return

    query_args = ["-f", "hostname"] if action == "target_query" else []
    assert _words(command) == ["python3", "-m", _MODULES[action], *query_args, evidence]


@pytest.mark.parametrize("path", _PATHS)
async def test_posix_query_and_evidence_remain_single_literal_arguments(
    monkeypatch: pytest.MonkeyPatch, path: str,
) -> None:
    command = await _run_command(
        monkeypatch, "target_query", path, "linux", query_function="apps.installed",
    )

    assert _words(command) == [
        "python3", "-m", "dissect.target.tools.query", "-f", "apps.installed", path,
    ]
    assert not _has_live_expansion(command)


@pytest.mark.parametrize("path", _PATHS + [r"C:\evidence\%PATH%!PATH!^&(calc).raw"])
async def test_windows_query_and_evidence_remain_single_literal_arguments(
    monkeypatch: pytest.MonkeyPatch, path: str,
) -> None:
    command = await _run_command(
        monkeypatch, "target_query", path, "windows", query_function="apps.installed",
    )

    _assert_windows_arguments(command, "target_query", ["apps.installed", path])


@pytest.mark.parametrize(
    ("kwargs", "match"),
    [
        ({"action": "load"}, "Unknown dissect action"),
        ({"evidence_path": ""}, "evidence_path is required"),
        ({"evidence_path": None}, "evidence_path is required"),
        ({"query_function": ""}, "valid Dissect function identifier"),
        ({"query_function": "two words"}, "valid Dissect function identifier"),
        ({"query_function": "apps..installed"}, "valid Dissect function identifier"),
        ({"query_function": "hostname;id"}, "valid Dissect function identifier"),
        ({"query_function": "hostname$(id)"}, "valid Dissect function identifier"),
        ({"query_function": "hostname()"}, "valid Dissect function identifier"),
        ({"query_function": 7}, "valid Dissect function identifier"),
    ],
)
async def test_invalid_actions_and_arguments_never_reach_ssh(
    monkeypatch: pytest.MonkeyPatch, kwargs: dict[str, Any], match: str,
) -> None:
    get_ssh = AsyncMock()
    monkeypatch.setattr(_ssh_helper, "get_ssh_service", get_ssh)
    arguments: dict[str, Any] = {
        "action": "target_query",
        "evidence_path": "/evidence/disk.raw",
        "integration": {"host": "analyzer.invalid"},
    }
    arguments.update(kwargs)

    with pytest.raises(ValueError, match=match):
        await DissectRunnerTool(MagicMock()).forward(**arguments)

    get_ssh.assert_not_awaited()
