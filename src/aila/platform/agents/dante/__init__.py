"""Platform-owned generic-operation console conversational agent."""
from __future__ import annotations

from aila.platform.agents.dante.agent import (
    DanteAgent,
    DanteReply,
)
from aila.platform.agents.dante.layout import LayoutAction, LayoutContext
from aila.platform.agents.dante.prompt import (
    DANTE_PROMPT_VERSION,
    DANTE_SYSTEM_PROMPT,
)

__all__ = [
    "DANTE_PROMPT_VERSION",
    "DANTE_SYSTEM_PROMPT",
    "DanteAgent",
    "DanteReply",
    "LayoutAction",
    "LayoutContext",
]
