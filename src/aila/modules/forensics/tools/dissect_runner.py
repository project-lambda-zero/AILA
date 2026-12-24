"""Dissect forensic framework runner -- executes dissect commands over SSH."""
from __future__ import annotations

import base64
import re
import shlex

from aila.config import Settings
from aila.platform.tools import Tool

TOOL_ALIAS = "dissect_runner"
CAPABILITY = "Run Dissect target-info, target-query, and target-fs commands on evidence via SSH."

__all__ = ["DissectRunnerTool"]

_QUERY_FUNCTION_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*\Z")


def _validate_evidence_path(evidence_path: object) -> str:
    """Validate the untrusted tool argument before command construction."""
    if not isinstance(evidence_path, str) or not evidence_path:
        raise ValueError("evidence_path is required.")
    return evidence_path


class DissectRunnerTool(Tool):
    """Execute Dissect framework commands on the analyzer machine."""

    name = "dissect_runner"
    description = CAPABILITY
    inputs = {
        "action": {"type": "string", "description": "One of: target_info, target_query, target_fs."},
        "evidence_path": {"type": "string", "description": "Path to disk image or target on analyzer."},
        "query_function": {"type": "string", "description": "Dissect query function name.", "nullable": True},
        "integration": {"type": "object", "description": "SSH integration fields."},
    }
    output_type = "string"

    def __init__(self, settings: Settings) -> None:
        self.settings = settings

    async def forward(
        self,
        action: str = "target_info",
        evidence_path: str = "",
        query_function: str | None = None,
        integration: dict | None = None,
        analyzer_os: str = "linux",
    ) -> str:
        """Execute a Dissect command on the analyzer machine via SSH.

        Args:
            action: Dissect subcommand to run.
            evidence_path: Path to the evidence file on the analyzer.
            query_function: For target_query, the Dissect function name.
            integration: SSH connection fields.
            analyzer_os: Target OS -- ``"linux"`` or ``"windows"``.

        Returns:
            Command stdout as a string.
        """
        evidence_path = _validate_evidence_path(evidence_path)
        if not integration:
            raise ValueError("integration (SSH fields) is required.")

        modules = {
            "target_info": "dissect.target.tools.info",
            "target_query": "dissect.target.tools.query",
            "target_fs": "dissect.target.tools.fs",
        }
        if action not in modules:
            raise ValueError(f"Unknown dissect action '{action}'. Supported: {', '.join(modules)}.")

        query = "hostname" if query_function is None else query_function
        if action == "target_query" and (
            not isinstance(query, str) or _QUERY_FUNCTION_RE.fullmatch(query) is None
        ):
            raise ValueError("query_function must be a valid Dissect function identifier.")

        from aila.modules.forensics.tools._ssh_helper import get_ssh_service, ps_literal, python_cmd

        py = python_cmd(analyzer_os)
        quote = ps_literal if analyzer_os == "windows" else shlex.quote
        evidence = quote(evidence_path)
        cmd_map = {
            "target_info": f"{py} -m {modules['target_info']} {evidence}",
            "target_query": f"{py} -m {modules['target_query']} -f {quote(query)} {evidence}",
            "target_fs": f"{py} -m {modules['target_fs']} {evidence}",
        }
        command = cmd_map[action]
        if analyzer_os == "windows":
            # Keep the PowerShell literals away from cmd.exe's own quote and
            # percent expansion rules. The payload is a fixed command with
            # ps_literal-quoted arguments, encoded only for safe transport.
            encoded = base64.b64encode(command.encode("utf-16-le")).decode("ascii")
            command = f"powershell -NoProfile -EncodedCommand {encoded}"

        ssh = await get_ssh_service(self.settings)
        return await ssh.run_command(integration, command, timeout_seconds=300.0)


def create_tool(settings: Settings) -> DissectRunnerTool:
    """Construct a DissectRunnerTool with the given settings."""
    return DissectRunnerTool(settings)
