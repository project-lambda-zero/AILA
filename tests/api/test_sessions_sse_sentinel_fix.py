"""Regression guard against reintroducing request-owned token/done cleanup frames.

Assistant completion is a durable ``turn.completed`` transition emitted by the
worker. SSE replay/disconnect cleanup must never synthesize a legacy ``done``
event from a ``finally`` block.
"""
from __future__ import annotations

import ast
import pathlib


def test_legacy_done_sentinel_is_not_emitted_during_cleanup() -> None:
    sessions_path = pathlib.Path("src/aila/api/routers/sessions.py")
    tree = ast.parse(sessions_path.read_text(encoding="utf-8"))

    for node in ast.walk(tree):
        if isinstance(node, ast.Try) and node.finalbody:
            for finally_node in ast.walk(ast.Module(body=node.finalbody, type_ignores=[])):
                if isinstance(finally_node, ast.Yield):
                    assert "done" not in ast.dump(finally_node).lower()
