"""Investigation contract models for the forensics module."""
from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from aila.platform.contracts.reasoning import (
    ReasoningEvidenceGraph,
    ReasoningGraphDiff,
)

from .project import AnalyzerOS

__all__ = [
    "AgentStep",
    "ForensicsAnalysisPayload",
    "ForensicsIntegration",
    "ForensicsInvestigationPayload",
    "ForensicsOptions",
    "ForensicsPayload",
    "InvestigationRequest",
    "ReasoningGraphDiffResult",
    "ReasoningGraphSnapshot",
    "WriteUp",
]


class ForensicsIntegration(BaseModel):
    """Analyzer SSH connection using secret references, never inline secrets."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1)
    host: str = Field(min_length=1)
    username: str = Field(min_length=1)
    port: int = Field(default=22, ge=1, le=65535)
    private_key_path: str | None = None
    private_key_secret_id: str | None = None
    private_key_passphrase_secret_id: str | None = None
    password_secret_id: str | None = None
    known_hosts_path: str | None = None
    host_key_fingerprint: str | None = None


class ForensicsPayload(BaseModel):
    """Analyzer identity and connection shared by forensics runtime actions."""

    model_config = ConfigDict(extra="forbid")

    project_id: str = Field(min_length=1)
    analyzer_os: AnalyzerOS = AnalyzerOS.LINUX
    integration: ForensicsIntegration


class ForensicsAnalysisPayload(ForensicsPayload):
    """Input for full evidence analysis."""

    evidence_directory: str = Field(default="/evidence", min_length=1)


class ForensicsInvestigationPayload(ForensicsPayload):
    """Input for a bounded free-flow investigation."""

    investigation_id: str = Field(min_length=1, pattern=r"\S")
    question: str = Field(min_length=1, pattern=r"\S")


class ForensicsOptions(BaseModel):
    """Options for a bounded free-flow forensics investigation."""

    model_config = ConfigDict(extra="forbid")

    max_attempts: int = Field(default=10, ge=1, le=50)


class InvestigationRequest(BaseModel):
    """Request to start a free-flow or panel investigation."""

    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1)
    max_attempts: int = Field(default=10, ge=1, le=50)
    mode: Literal["freeflow", "panel"] = "freeflow"


class AgentStep(BaseModel):
    """A single step taken by the free-flow agent.

    The honest investigator persists its case-model snapshot inside the
    ``reasoning`` column as JSON. The API layer parses that blob and
    surfaces the structured fields below to the frontend so the UI can
    render contract/hypotheses/observables panels without re-parsing.
    """

    model_config = ConfigDict(extra="forbid")

    id: str
    step_number: int
    action: str
    script_content: str | None = None
    command: str | None = None
    stdout: str | None = None
    stderr: str | None = None
    exit_code: int | None = None
    reasoning: str
    created_at: datetime | None = None
    contract: dict | None = None
    hypotheses: list[dict] = Field(default_factory=list)
    rejected: list[dict] = Field(default_factory=list)
    observables: dict | None = None
    provenance: dict | None = None
    expected_observation: str | None = None
    submitted: bool = False


class ReasoningGraphSnapshot(BaseModel):
    """One durable reasoning graph snapshot for an investigation turn."""

    model_config = ConfigDict(extra="forbid")

    id: str
    run_id: str | None = None
    module_id: str
    subject_kind: str
    subject_id: str
    step_number: int
    strategy_family: str
    graph: ReasoningEvidenceGraph
    created_at: datetime | None = None
    updated_at: datetime | None = None


class ReasoningGraphDiffResult(BaseModel):
    """API-facing diff between two reasoning graph snapshots."""

    model_config = ConfigDict(extra="forbid")

    investigation_id: str
    diff: ReasoningGraphDiff


class WriteUp(BaseModel):
    """Professional forensic investigation write-up."""

    model_config = ConfigDict(extra="forbid")

    id: str
    project_id: str
    investigation_id: str | None = None
    title: str
    content_markdown: str
    methodology: str
    artifacts_referenced: list[str] = Field(default_factory=list)
    created_at: datetime | None = None
