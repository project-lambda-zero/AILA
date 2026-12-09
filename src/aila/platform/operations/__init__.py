"""Universal, automatically discovered platform operations."""
from __future__ import annotations

from .errors import (
    OperationAuthorizationError,
    OperationCatalogDriftError,
    OperationCatalogError,
    OperationCatalogUnavailableError,
    OperationNotFoundError,
    OperationValidationError,
)
from .models import (
    HttpOperationBinding,
    McpOperationBinding,
    ModuleActionOperationBinding,
    OperationBinding,
    OperationContext,
    OperationDelivery,
    OperationDescriptor,
    OperationError,
    OperationOrigin,
    OperationProposal,
    OperationResult,
    OperationRisk,
    OperationSearchResult,
    OperationStatus,
    ToolOperationBinding,
    WizardOperationBinding,
)
from .service import OperationService, build_operation_service

__all__ = [
    "HttpOperationBinding",
    "McpOperationBinding",
    "ModuleActionOperationBinding",
    "OperationAuthorizationError",
    "OperationBinding",
    "OperationCatalogDriftError",
    "OperationCatalogError",
    "OperationCatalogUnavailableError",
    "OperationContext",
    "OperationDelivery",
    "OperationDescriptor",
    "OperationError",
    "OperationNotFoundError",
    "OperationOrigin",
    "OperationProposal",
    "OperationResult",
    "OperationRisk",
    "OperationSearchResult",
    "OperationService",
    "OperationStatus",
    "OperationValidationError",
    "ToolOperationBinding",
    "WizardOperationBinding",
    "build_operation_service",
]
