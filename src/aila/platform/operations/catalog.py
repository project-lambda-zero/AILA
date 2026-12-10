"""Generated operation catalog and auditable coverage diagnostics."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

from .errors import OperationCatalogError
from .models import OperationDescriptor, OperationOrigin

__all__ = [
    "OperationCatalog",
    "OperationCoverageReport",
    "OperationDuplicate",
    "OperationExclusion",
]


@dataclass(frozen=True, slots=True)
class OperationExclusion:
    source: str
    origin: OperationOrigin | Literal["route"]
    reason: str
    module_id: str | None = None


@dataclass(frozen=True, slots=True)
class OperationDuplicate:
    operation_id: str
    sources: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class OperationCoverageReport:
    discovered: int
    route_total: int
    module_action_total: int
    tool_total: int
    exclusions: tuple[OperationExclusion, ...]
    duplicates: tuple[OperationDuplicate, ...]
    unclassified: tuple[str, ...]

    @property
    def complete(self) -> bool:
        return not self.duplicates and not self.unclassified


@dataclass(slots=True)
class OperationCatalog:
    """First-wins storage that refuses to hide duplicate bindings."""

    _descriptors: dict[str, OperationDescriptor] = field(default_factory=dict)
    _sources: dict[str, list[str]] = field(default_factory=dict)
    exclusions: list[OperationExclusion] = field(default_factory=list)
    unclassified: list[str] = field(default_factory=list)
    route_total: int = 0
    module_action_total: int = 0
    tool_total: int = 0

    def add(self, descriptor: OperationDescriptor, source: str) -> None:
        self._sources.setdefault(descriptor.operation_id, []).append(source)
        self._descriptors.setdefault(descriptor.operation_id, descriptor)

    def exclude(
        self,
        source: str,
        origin: OperationOrigin | Literal["route"],
        reason: str,
        module_id: str | None = None,
    ) -> None:
        if not reason.strip():
            self.unclassified.append(source)
            return
        self.exclusions.append(
            OperationExclusion(
                source=source,
                origin=origin,
                reason=reason,
                module_id=module_id,
            )
        )

    @property
    def descriptors(self) -> list[OperationDescriptor]:
        return [self._descriptors[key] for key in sorted(self._descriptors)]

    @property
    def duplicates(self) -> list[OperationDuplicate]:
        return [
            OperationDuplicate(operation_id=key, sources=tuple(sources))
            for key, sources in sorted(self._sources.items())
            if len(sources) > 1
        ]

    def report(self) -> OperationCoverageReport:
        return OperationCoverageReport(
            discovered=len(self._descriptors),
            route_total=self.route_total,
            module_action_total=self.module_action_total,
            tool_total=self.tool_total,
            exclusions=tuple(self.exclusions),
            duplicates=tuple(self.duplicates),
            unclassified=tuple(self.unclassified),
        )

    def validate(self) -> None:
        report = self.report()
        if report.complete:
            return
        problems: list[str] = []
        if report.duplicates:
            problems.append(
                "duplicates: "
                + ", ".join(item.operation_id for item in report.duplicates[:20])
            )
        if report.unclassified:
            problems.append(
                "unclassified: " + ", ".join(report.unclassified[:20])
            )
        raise OperationCatalogError("; ".join(problems))
