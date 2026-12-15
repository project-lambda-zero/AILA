"""Versioned system prompt for the generic-operation console assistant.

The live turn resolves the database-backed production version on every call.
Startup seeding registers the generic native-tool baseline and promotes it over
the obsolete transcript-action contract on upgraded databases.
"""
from __future__ import annotations

from aila.platform.prompts import PromptRegistry
from aila.platform.prompts.seeds import DANTE_TEXT
from aila.platform.prompts.version_store import PromptVersionStore

__all__ = ["DANTE_PROMPT_VERSION", "DANTE_SYSTEM_PROMPT"]

# Version label stamped onto the correlation scope for every dante turn.
# Bump when the prompt body changes so the (cost, prompt) join can tell one
# prompt generation from the next.
DANTE_PROMPT_VERSION = "dante:v4"

_REGISTRY = PromptRegistry(
    module="platform",
    version_store=PromptVersionStore(),
)

# Static baseline used by startup seeding; live turns always use the version store.
DANTE_SYSTEM_PROMPT: str = DANTE_TEXT
