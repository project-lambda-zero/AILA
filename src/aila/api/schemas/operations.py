"""HTTP response schemas for the platform operation catalog.

The platform contracts are used directly so the API cannot drift into a second
serialized descriptor definition.
"""
from __future__ import annotations

from aila.platform.operations.models import OperationDescriptor, OperationSearchResult

__all__ = ["OperationDescriptor", "OperationSearchResult"]
