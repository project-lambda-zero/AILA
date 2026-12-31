"""Operation-service exceptions with HTTP-independent semantics."""
from __future__ import annotations

from typing import Literal

import httpx
from sqlalchemy.exc import SQLAlchemyError

from aila.platform.exceptions import AILAError

__all__ = [
    "EXPECTED_INVOCATION_ERRORS",
    "ModuleActionExecutionError",
    "OperationAuthorizationError",
    "OperationCatalogDriftError",
    "OperationCatalogError",
    "OperationCatalogUnavailableError",
    "OperationNotFoundError",
    "OperationSemanticUnavailableError",
    "OperationValidationError",
]


EXPECTED_INVOCATION_ERRORS = (
    OSError,
    TimeoutError,
    RuntimeError,
    ValueError,
    TypeError,
    KeyError,
    SQLAlchemyError,
    httpx.HTTPError,
    AILAError,
)


class ModuleActionExecutionError(RuntimeError):
    """A module action failure with a reliable durable outcome."""

    def __init__(self, message: str, *, status: Literal["failed", "unknown"]):
        super().__init__(message)
        self.status = status


class OperationNotFoundError(LookupError):
    """The requested operation is absent, excluded, or no longer advertised."""


class OperationAuthorizationError(PermissionError):
    """The current principal does not satisfy the operation's access policy."""


class OperationValidationError(ValueError):
    """Arguments do not conform to the descriptor's JSON Schema."""

    def __init__(self, errors: list[str]):
        super().__init__("Operation arguments failed schema validation")
        self.errors = errors


class OperationSemanticUnavailableError(RuntimeError):
    """Pure semantic search cannot truthfully return a lexical-only ranking."""

    kind = "semantic_unavailable"


class OperationCatalogError(RuntimeError):
    """The generated catalog has duplicate or unclassified bindings."""


class OperationCatalogDriftError(RuntimeError):
    """A live operation schema or binding changed during strict discovery."""


class OperationCatalogUnavailableError(RuntimeError):
    """Strict discovery cannot reauthorize against its backing catalog."""

    def __init__(
        self,
        message: str = "Operation catalog is unavailable",
        *,
        retryable: bool = True,
    ) -> None:
        super().__init__(message)
        self.retryable = retryable
