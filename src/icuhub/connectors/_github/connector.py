"""Shared GitHub connector: declared streams, operations, governed actions, and webhook intake.

The github.com and GitHub Enterprise Server editions subclass ``GitHubConnectorBase`` and add
``kind``, ``display_name``, ``config_model``, and ``api_root``. Every stream, mapper, operation,
and action delegates to the shared dispatcher modules; kit dispatch binds by method name, so each
declaration below is a thin method named after the stream, mapper, operation, or action it serves.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any, ClassVar

from pydantic import BaseModel

from icuhub.connectors._github import actions, mappers, operations, streams
from icuhub.connectors._github.base import GITHUB_EVENT_HEADER, GitHubBase
from icuhub.connectors._github.models import (
    AlertInstancesRef,
    AlertRef,
    AnalysisRef,
    ArtifactRef,
    BranchRef,
    CheckRunArgs,
    CheckRunRef,
    CollaboratorRef,
    CommitRef,
    CreateCommitStatusArgs,
    CreatePrCommentArgs,
    CreatePullRequestArgs,
    CreateReviewArgs,
    EmptyArgs,
    EnterpriseRef,
    FileRef,
    MembershipRef,
    MergePullRequestArgs,
    OrgRef,
    PullRef,
    RepoRef,
    ReviewCommentRef,
    ReviewRef,
    RulesetRef,
    SarifStatusRef,
    TagRef,
    TeamRef,
    TreeRef,
    UpdateCodeScanningAlertArgs,
    UploadSarifArgs,
    UserRef,
    VendorResult,
    WebhookDeliveryRef,
    WebhookRef,
    WorkflowJobRef,
    WorkflowRef,
    WorkflowRunRef,
)
from icuhub.connectors._github.webhooks import GITHUB_WEBHOOK_EVENTS, hints_for_delivery
from icuhub.kit import AuthStrategy, BearerToken, CapabilityHealth, ConfigError, HealthReport
from icuhub.kit.connector import action, mapper, operation, stream, webhook
from icuhub.kit.cursors import SequenceCursor, SnapshotCursor, TimeIdCursor
from icuhub.kit.errors import AuthFailed, ConnectorError, PermissionDenied
from icuhub.kit.types import RawBatch, StreamRecord, Target, WebhookDelivery

__all__ = ["GitHubConnectorBase"]

_PROBE_ERRORS = (ConnectorError, OSError, TimeoutError, RuntimeError)


class GitHubConnectorBase(GitHubBase):
    """GitHub REST, governed actions, and HMAC webhook intake shared by both editions."""

    version: ClassVar[str] = "0.1.0"
    auth_modes: ClassVar[tuple[str, ...]] = ("BearerToken",)
    capabilities: ClassVar[tuple[str, ...]] = ("SourceControl", "CodeScanningSink", "FindingSource")

    # ------------------------------------------------------------ identity and auth

    def installation_id(self) -> str:
        return self.config.installation_id or self.ctx.connection_id

    async def build_auth(self) -> AuthStrategy:
        config = self.config
        if config.personal_access_token is None:
            raise ConfigError("GitHub App authentication is not implemented; configure personal_access_token")
        raw = await self.ctx.secrets.resolve(config.personal_access_token)
        try:
            value = raw.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise ConfigError("GitHub personal access token must be UTF-8") from exc
        if not value:
            raise ConfigError("GitHub personal access token must not be empty")
        return BearerToken(value)

    async def check(self) -> HealthReport:
        try:
            await self.request("GET", "/rate_limit")
        except AuthFailed as exc:
            failing = CapabilityHealth(status="failing", reason=type(exc).__name__)
            return HealthReport(
                status="failing", capabilities={name: failing for name in self.capabilities}, vendor_version=None
            )
        except _PROBE_ERRORS as exc:
            degraded = CapabilityHealth(status="degraded", reason=type(exc).__name__)
            return HealthReport(
                status="degraded", capabilities={name: degraded for name in self.capabilities}, vendor_version=None
            )
        alerts = await self._probe_alerts()
        capabilities = {
            "SourceControl": CapabilityHealth(status="healthy"),
            "CodeScanningSink": alerts,
            "FindingSource": alerts,
        }
        status = "degraded" if alerts.status == "degraded" else "healthy"
        return HealthReport(status=status, capabilities=capabilities, vendor_version=None)

    async def _probe_alerts(self) -> CapabilityHealth:
        repository = self.config.probe_repository
        if repository is None:
            return CapabilityHealth(status="not_evaluated", reason="probe_repository is not configured")
        owner, repo = repository.split("/", 1)
        try:
            await self.request("GET", f"/repos/{owner}/{repo}/code-scanning/alerts", params={"per_page": 1})
        except PermissionDenied as exc:
            return CapabilityHealth(status="not_evaluated", reason=type(exc).__name__)
        except _PROBE_ERRORS as exc:
            return CapabilityHealth(status="degraded", reason=type(exc).__name__)
        return CapabilityHealth(status="healthy")

    # ------------------------------------------------------------ webhooks

    @webhook(event_types=GITHUB_WEBHOOK_EVENTS, header_event=GITHUB_EVENT_HEADER)
    def receive_event(self, delivery: WebhookDelivery) -> list[StreamRecord]:
        return hints_for_delivery(delivery.headers.get(GITHUB_EVENT_HEADER, ""), delivery)

    # ------------------------------------------------------------ streams: findings

    @stream("code_scanning_alerts", cursor=TimeIdCursor, capability="FindingSource")
    async def code_scanning_alerts(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "code_scanning_alerts", target, checkpoint, mode):
            yield batch

    @stream("dependabot_alerts", cursor=TimeIdCursor, capability="FindingSource")
    async def dependabot_alerts(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "dependabot_alerts", target, checkpoint, mode):
            yield batch

    @stream("secret_scanning_alerts", cursor=TimeIdCursor, capability="FindingSource")
    async def secret_scanning_alerts(
        self, target: Target | None, checkpoint: Any, mode: str
    ) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "secret_scanning_alerts", target, checkpoint, mode):
            yield batch

    # ------------------------------------------------------------ streams: source control

    @stream("branch_protection", cursor=SnapshotCursor, capability="SourceControl")
    async def branch_protection(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "branch_protection", target, checkpoint, mode):
            yield batch

    @stream("pull_requests", cursor=TimeIdCursor, capability="SourceControl")
    async def pull_requests(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "pull_requests", target, checkpoint, mode):
            yield batch

    @stream("reviews", cursor=TimeIdCursor, capability="SourceControl")
    async def reviews(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "reviews", target, checkpoint, mode):
            yield batch

    @stream("review_comments", cursor=TimeIdCursor, capability="SourceControl")
    async def review_comments(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "review_comments", target, checkpoint, mode):
            yield batch

    @stream("repositories", cursor=SnapshotCursor, capability="SourceControl", requires_target=False)
    async def repositories(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "repositories", target, checkpoint, mode):
            yield batch

    @stream("branches", cursor=SnapshotCursor, capability="SourceControl")
    async def branches(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "branches", target, checkpoint, mode):
            yield batch

    @stream("tags", cursor=SnapshotCursor, capability="SourceControl")
    async def tags(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "tags", target, checkpoint, mode):
            yield batch

    @stream("commits", cursor=TimeIdCursor, capability="SourceControl")
    async def commits(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "commits", target, checkpoint, mode):
            yield batch

    @stream("repository_files", cursor=SnapshotCursor, capability="SourceControl")
    async def repository_files(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "repository_files", target, checkpoint, mode):
            yield batch

    @stream("commit_statuses", cursor=SnapshotCursor, capability="SourceControl")
    async def commit_statuses(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "commit_statuses", target, checkpoint, mode):
            yield batch

    @stream("check_runs", cursor=SnapshotCursor, capability="SourceControl")
    async def check_runs(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "check_runs", target, checkpoint, mode):
            yield batch

    # ------------------------------------------------------------ streams: workflows

    @stream("workflows", cursor=TimeIdCursor, capability="SourceControl")
    async def workflows(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "workflows", target, checkpoint, mode):
            yield batch

    @stream("workflow_runs", cursor=TimeIdCursor, capability="SourceControl")
    async def workflow_runs(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "workflow_runs", target, checkpoint, mode):
            yield batch

    @stream("workflow_jobs", cursor=TimeIdCursor, capability="SourceControl")
    async def workflow_jobs(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "workflow_jobs", target, checkpoint, mode):
            yield batch

    @stream("workflow_artifacts", cursor=SnapshotCursor, capability="SourceControl")
    async def workflow_artifacts(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "workflow_artifacts", target, checkpoint, mode):
            yield batch

    @stream("actions_caches", cursor=SnapshotCursor, capability="SourceControl")
    async def actions_caches(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "actions_caches", target, checkpoint, mode):
            yield batch

    @stream("actions_runners", cursor=SnapshotCursor, capability="SourceControl")
    async def actions_runners(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "actions_runners", target, checkpoint, mode):
            yield batch

    # ------------------------------------------------------------ streams: organization and audit

    @stream("audit_events", cursor=TimeIdCursor, capability="SourceControl", requires_target=False)
    async def audit_events(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "audit_events", target, checkpoint, mode):
            yield batch

    @stream("audit_stream_files", cursor=SequenceCursor, capability="SourceControl", requires_target=False)
    async def audit_stream_files(
        self, target: Target | None, checkpoint: Any, mode: str
    ) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "audit_stream_files", target, checkpoint, mode):
            yield batch

    @stream("organizations", cursor=SnapshotCursor, capability="SourceControl", requires_target=False)
    async def organizations(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "organizations", target, checkpoint, mode):
            yield batch

    @stream("users", cursor=SnapshotCursor, capability="SourceControl", requires_target=False)
    async def users(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "users", target, checkpoint, mode):
            yield batch

    @stream("teams", cursor=SnapshotCursor, capability="SourceControl", requires_target=False)
    async def teams(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "teams", target, checkpoint, mode):
            yield batch

    @stream("team_members", cursor=SnapshotCursor, capability="SourceControl")
    async def team_members(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "team_members", target, checkpoint, mode):
            yield batch

    @stream("team_repositories", cursor=SnapshotCursor, capability="SourceControl")
    async def team_repositories(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "team_repositories", target, checkpoint, mode):
            yield batch

    @stream("collaborators", cursor=SnapshotCursor, capability="SourceControl")
    async def collaborators(self, target: Target | None, checkpoint: Any, mode: str) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "collaborators", target, checkpoint, mode):
            yield batch

    @stream(
        "organization_external_identities",
        cursor=SnapshotCursor,
        capability="SourceControl",
        requires_target=False,
    )
    async def organization_external_identities(
        self, target: Target | None, checkpoint: Any, mode: str
    ) -> AsyncIterator[RawBatch]:
        async for batch in streams.run_stream(self, "organization_external_identities", target, checkpoint, mode):
            yield batch

    # ------------------------------------------------------------ mappers

    @mapper("code_scanning_alerts", version=1)
    def map_code_scanning_alerts(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "code_scanning_alerts", raw, context)

    @mapper("dependabot_alerts", version=1)
    def map_dependabot_alerts(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "dependabot_alerts", raw, context)

    @mapper("secret_scanning_alerts", version=1)
    def map_secret_scanning_alerts(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "secret_scanning_alerts", raw, context)

    @mapper("branch_protection", version=1)
    def map_branch_protection(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "branch_protection", raw, context)

    @mapper("pull_requests", version=1)
    def map_pull_requests(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "pull_requests", raw, context)

    @mapper("reviews", version=1)
    def map_reviews(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "reviews", raw, context)

    @mapper("review_comments", version=1)
    def map_review_comments(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "review_comments", raw, context)

    @mapper("repositories", version=1)
    def map_repositories(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "repositories", raw, context)

    @mapper("branches", version=1)
    def map_branches(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "branches", raw, context)

    @mapper("tags", version=1)
    def map_tags(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "tags", raw, context)

    @mapper("commits", version=1)
    def map_commits(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "commits", raw, context)

    @mapper("repository_files", version=1)
    def map_repository_files(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "repository_files", raw, context)

    @mapper("commit_statuses", version=1)
    def map_commit_statuses(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "commit_statuses", raw, context)

    @mapper("check_runs", version=1)
    def map_check_runs(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "check_runs", raw, context)

    @mapper("workflows", version=1)
    def map_workflows(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "workflows", raw, context)

    @mapper("workflow_runs", version=1)
    def map_workflow_runs(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "workflow_runs", raw, context)

    @mapper("workflow_jobs", version=1)
    def map_workflow_jobs(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "workflow_jobs", raw, context)

    @mapper("workflow_artifacts", version=1)
    def map_workflow_artifacts(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "workflow_artifacts", raw, context)

    @mapper("actions_caches", version=1)
    def map_actions_caches(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "actions_caches", raw, context)

    @mapper("actions_runners", version=1)
    def map_actions_runners(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "actions_runners", raw, context)

    @mapper("audit_events", version=1)
    def map_audit_events(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "audit_events", raw, context)

    @mapper("audit_stream_files", version=1)
    def map_audit_stream_files(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "audit_stream_files", raw, context)

    @mapper("organizations", version=1)
    def map_organizations(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "organizations", raw, context)

    @mapper("users", version=1)
    def map_users(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "users", raw, context)

    @mapper("teams", version=1)
    def map_teams(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "teams", raw, context)

    @mapper("team_members", version=1)
    def map_team_members(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "team_members", raw, context)

    @mapper("team_repositories", version=1)
    def map_team_repositories(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "team_repositories", raw, context)

    @mapper("collaborators", version=1)
    def map_collaborators(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "collaborators", raw, context)

    @mapper("organization_external_identities", version=1)
    def map_organization_external_identities(self, raw: dict[str, Any], context: Any) -> list[BaseModel]:
        return mappers.map_stream_record(self, "organization_external_identities", raw, context)

    # ------------------------------------------------------------ read operations

    @operation("get_rate_limit", input_model=EmptyArgs, output_model=VendorResult, capability="SourceControl")
    async def get_rate_limit(self, args: EmptyArgs) -> VendorResult:
        return await operations.execute_operation(self, "get_rate_limit", args)

    @operation(
        "list_installation_repositories", input_model=EmptyArgs, output_model=VendorResult, capability="SourceControl"
    )
    async def list_installation_repositories(self, args: EmptyArgs) -> VendorResult:
        return await operations.execute_operation(self, "list_installation_repositories", args)

    @operation("list_audit_events", input_model=EnterpriseRef, output_model=VendorResult, capability="SourceControl")
    async def list_audit_events(self, args: EnterpriseRef) -> VendorResult:
        return await operations.execute_operation(self, "list_audit_events", args)

    @operation("get_repository", input_model=RepoRef, output_model=VendorResult, capability="SourceControl")
    async def get_repository(self, args: RepoRef) -> VendorResult:
        return await operations.execute_operation(self, "get_repository", args)

    @operation("get_organization", input_model=OrgRef, output_model=VendorResult, capability="SourceControl")
    async def get_organization(self, args: OrgRef) -> VendorResult:
        return await operations.execute_operation(self, "get_organization", args)

    @operation("get_team", input_model=TeamRef, output_model=VendorResult, capability="SourceControl")
    async def get_team(self, args: TeamRef) -> VendorResult:
        return await operations.execute_operation(self, "get_team", args)

    @operation("get_membership", input_model=MembershipRef, output_model=VendorResult, capability="SourceControl")
    async def get_membership(self, args: MembershipRef) -> VendorResult:
        return await operations.execute_operation(self, "get_membership", args)

    @operation(
        "get_collaborator_permission",
        input_model=CollaboratorRef,
        output_model=VendorResult,
        capability="SourceControl",
    )
    async def get_collaborator_permission(self, args: CollaboratorRef) -> VendorResult:
        return await operations.execute_operation(self, "get_collaborator_permission", args)

    @operation("get_user", input_model=UserRef, output_model=VendorResult, capability="SourceControl")
    async def get_user(self, args: UserRef) -> VendorResult:
        return await operations.execute_operation(self, "get_user", args)

    @operation("list_branches", input_model=RepoRef, output_model=VendorResult, capability="SourceControl")
    async def list_branches(self, args: RepoRef) -> VendorResult:
        return await operations.execute_operation(self, "list_branches", args)

    @operation("get_branch_protection", input_model=BranchRef, output_model=VendorResult, capability="SourceControl")
    async def get_branch_protection(self, args: BranchRef) -> VendorResult:
        return await operations.execute_operation(self, "get_branch_protection", args)

    @operation("get_tag", input_model=TagRef, output_model=VendorResult, capability="SourceControl")
    async def get_tag(self, args: TagRef) -> VendorResult:
        return await operations.execute_operation(self, "get_tag", args)

    @operation("get_commit", input_model=CommitRef, output_model=VendorResult, capability="SourceControl")
    async def get_commit(self, args: CommitRef) -> VendorResult:
        return await operations.execute_operation(self, "get_commit", args)

    @operation("get_tree", input_model=TreeRef, output_model=VendorResult, capability="SourceControl")
    async def get_tree(self, args: TreeRef) -> VendorResult:
        return await operations.execute_operation(self, "get_tree", args)

    @operation("get_file", input_model=FileRef, output_model=VendorResult, capability="SourceControl")
    async def get_file(self, args: FileRef) -> VendorResult:
        return await operations.execute_operation(self, "get_file", args)

    @operation("get_ruleset", input_model=RulesetRef, output_model=VendorResult, capability="SourceControl")
    async def get_ruleset(self, args: RulesetRef) -> VendorResult:
        return await operations.execute_operation(self, "get_ruleset", args)

    @operation("get_workflow", input_model=WorkflowRef, output_model=VendorResult, capability="SourceControl")
    async def get_workflow(self, args: WorkflowRef) -> VendorResult:
        return await operations.execute_operation(self, "get_workflow", args)

    @operation("get_workflow_run", input_model=WorkflowRunRef, output_model=VendorResult, capability="SourceControl")
    async def get_workflow_run(self, args: WorkflowRunRef) -> VendorResult:
        return await operations.execute_operation(self, "get_workflow_run", args)

    @operation("get_workflow_job", input_model=WorkflowJobRef, output_model=VendorResult, capability="SourceControl")
    async def get_workflow_job(self, args: WorkflowJobRef) -> VendorResult:
        return await operations.execute_operation(self, "get_workflow_job", args)

    @operation("get_artifact", input_model=ArtifactRef, output_model=VendorResult, capability="SourceControl")
    async def get_artifact(self, args: ArtifactRef) -> VendorResult:
        return await operations.execute_operation(self, "get_artifact", args)

    @operation("list_webhooks", input_model=RepoRef, output_model=VendorResult, capability="SourceControl")
    async def list_webhooks(self, args: RepoRef) -> VendorResult:
        return await operations.execute_operation(self, "list_webhooks", args)

    @operation("get_webhook", input_model=WebhookRef, output_model=VendorResult, capability="SourceControl")
    async def get_webhook(self, args: WebhookRef) -> VendorResult:
        return await operations.execute_operation(self, "get_webhook", args)

    @operation(
        "get_webhook_delivery",
        input_model=WebhookDeliveryRef,
        output_model=VendorResult,
        capability="SourceControl",
    )
    async def get_webhook_delivery(self, args: WebhookDeliveryRef) -> VendorResult:
        return await operations.execute_operation(self, "get_webhook_delivery", args)

    @operation("get_check_run", input_model=CheckRunRef, output_model=VendorResult, capability="SourceControl")
    async def get_check_run(self, args: CheckRunRef) -> VendorResult:
        return await operations.execute_operation(self, "get_check_run", args)

    @operation("list_code_scanning_alerts", input_model=RepoRef, output_model=VendorResult, capability="FindingSource")
    async def list_code_scanning_alerts(self, args: RepoRef) -> VendorResult:
        return await operations.execute_operation(self, "list_code_scanning_alerts", args)

    @operation("get_code_scanning_alert", input_model=AlertRef, output_model=VendorResult, capability="FindingSource")
    async def get_code_scanning_alert(self, args: AlertRef) -> VendorResult:
        return await operations.execute_operation(self, "get_code_scanning_alert", args)

    @operation(
        "list_code_scanning_alert_instances",
        input_model=AlertInstancesRef,
        output_model=VendorResult,
        capability="FindingSource",
    )
    async def list_code_scanning_alert_instances(self, args: AlertInstancesRef) -> VendorResult:
        return await operations.execute_operation(self, "list_code_scanning_alert_instances", args)

    @operation(
        "get_code_scanning_analysis",
        input_model=AnalysisRef,
        output_model=VendorResult,
        capability="CodeScanningSink",
    )
    async def get_code_scanning_analysis(self, args: AnalysisRef) -> VendorResult:
        return await operations.execute_operation(self, "get_code_scanning_analysis", args)

    @operation("get_sarif_status", input_model=SarifStatusRef, output_model=VendorResult, capability="CodeScanningSink")
    async def get_sarif_status(self, args: SarifStatusRef) -> VendorResult:
        return await operations.execute_operation(self, "get_sarif_status", args)

    @operation("list_dependabot_alerts", input_model=RepoRef, output_model=VendorResult, capability="FindingSource")
    async def list_dependabot_alerts(self, args: RepoRef) -> VendorResult:
        return await operations.execute_operation(self, "list_dependabot_alerts", args)

    @operation("list_secret_scanning_alerts", input_model=RepoRef, output_model=VendorResult, capability="FindingSource")
    async def list_secret_scanning_alerts(self, args: RepoRef) -> VendorResult:
        return await operations.execute_operation(self, "list_secret_scanning_alerts", args)

    @operation("get_pull_request", input_model=PullRef, output_model=VendorResult, capability="SourceControl")
    async def get_pull_request(self, args: PullRef) -> VendorResult:
        return await operations.execute_operation(self, "get_pull_request", args)

    @operation("list_pull_request_reviews", input_model=PullRef, output_model=VendorResult, capability="SourceControl")
    async def list_pull_request_reviews(self, args: PullRef) -> VendorResult:
        return await operations.execute_operation(self, "list_pull_request_reviews", args)

    @operation("get_review", input_model=ReviewRef, output_model=VendorResult, capability="SourceControl")
    async def get_review(self, args: ReviewRef) -> VendorResult:
        return await operations.execute_operation(self, "get_review", args)

    @operation("list_review_comments", input_model=PullRef, output_model=VendorResult, capability="SourceControl")
    async def list_review_comments(self, args: PullRef) -> VendorResult:
        return await operations.execute_operation(self, "list_review_comments", args)

    @operation("get_review_comment", input_model=ReviewCommentRef, output_model=VendorResult, capability="SourceControl")
    async def get_review_comment(self, args: ReviewCommentRef) -> VendorResult:
        return await operations.execute_operation(self, "get_review_comment", args)

    # ------------------------------------------------------------ governed actions

    @action(
        "upload_code_scanning_sarif",
        classification="write",
        capability="CodeScanningSink",
        input_model=UploadSarifArgs,
        idempotency="key",
    )
    async def action_upload_code_scanning_sarif(self, args: UploadSarifArgs):
        return await actions.plan_upload_code_scanning_sarif(self, args)

    @action_upload_code_scanning_sarif.apply
    async def _apply_upload_code_scanning_sarif(self, plan):
        return await actions.apply_upload_code_scanning_sarif(self, plan)

    @action_upload_code_scanning_sarif.reconcile
    async def _reconcile_upload_code_scanning_sarif(self, plan, outcome):
        return await actions.reconcile_upload_code_scanning_sarif(self, plan, outcome)

    @action(
        "update_code_scanning_alert",
        classification="write",
        capability="FindingSource",
        input_model=UpdateCodeScanningAlertArgs,
        idempotency="key",
    )
    async def action_update_code_scanning_alert(self, args: UpdateCodeScanningAlertArgs):
        return await actions.plan_update_code_scanning_alert(self, args)

    @action_update_code_scanning_alert.apply
    async def _apply_update_code_scanning_alert(self, plan):
        return await actions.apply_update_code_scanning_alert(self, plan)

    @action_update_code_scanning_alert.reconcile
    async def _reconcile_update_code_scanning_alert(self, plan, outcome):
        return await actions.reconcile_update_code_scanning_alert(self, plan, outcome)

    @action(
        "create_pr_comment",
        classification="write",
        capability="SourceControl",
        input_model=CreatePrCommentArgs,
        idempotency="natural_key",
    )
    async def action_create_pr_comment(self, args: CreatePrCommentArgs):
        return await actions.plan_create_pr_comment(self, args)

    @action_create_pr_comment.apply
    async def _apply_create_pr_comment(self, plan):
        return await actions.apply_create_pr_comment(self, plan)

    @action_create_pr_comment.reconcile
    async def _reconcile_create_pr_comment(self, plan, outcome):
        return await actions.reconcile_create_pr_comment(self, plan, outcome)

    @action(
        "create_review",
        classification="write",
        capability="SourceControl",
        input_model=CreateReviewArgs,
        idempotency="natural_key",
    )
    async def action_create_review(self, args: CreateReviewArgs):
        return await actions.plan_create_review(self, args)

    @action_create_review.apply
    async def _apply_create_review(self, plan):
        return await actions.apply_create_review(self, plan)

    @action_create_review.reconcile
    async def _reconcile_create_review(self, plan, outcome):
        return await actions.reconcile_create_review(self, plan, outcome)

    @action(
        "create_pull_request",
        classification="write",
        capability="SourceControl",
        input_model=CreatePullRequestArgs,
        idempotency="natural_key",
    )
    async def action_create_pull_request(self, args: CreatePullRequestArgs):
        return await actions.plan_create_pull_request(self, args)

    @action_create_pull_request.apply
    async def _apply_create_pull_request(self, plan):
        return await actions.apply_create_pull_request(self, plan)

    @action_create_pull_request.reconcile
    async def _reconcile_create_pull_request(self, plan, outcome):
        return await actions.reconcile_create_pull_request(self, plan, outcome)

    @action(
        "create_commit_status",
        classification="write",
        capability="SourceControl",
        input_model=CreateCommitStatusArgs,
        idempotency="natural_key",
    )
    async def action_create_commit_status(self, args: CreateCommitStatusArgs):
        return await actions.plan_create_commit_status(self, args)

    @action_create_commit_status.apply
    async def _apply_create_commit_status(self, plan):
        return await actions.apply_create_commit_status(self, plan)

    @action_create_commit_status.reconcile
    async def _reconcile_create_commit_status(self, plan, outcome):
        return await actions.reconcile_create_commit_status(self, plan, outcome)

    @action(
        "create_or_update_check_run",
        classification="write",
        capability="SourceControl",
        input_model=CheckRunArgs,
        idempotency="key",
    )
    async def action_create_or_update_check_run(self, args: CheckRunArgs):
        return await actions.plan_create_or_update_check_run(self, args)

    @action_create_or_update_check_run.apply
    async def _apply_create_or_update_check_run(self, plan):
        return await actions.apply_create_or_update_check_run(self, plan)

    @action_create_or_update_check_run.reconcile
    async def _reconcile_create_or_update_check_run(self, plan, outcome):
        return await actions.reconcile_create_or_update_check_run(self, plan, outcome)

    @action(
        "merge_pull_request",
        classification="destructive",
        capability="SourceControl",
        input_model=MergePullRequestArgs,
        idempotency="key",
    )
    async def action_merge_pull_request(self, args: MergePullRequestArgs):
        return await actions.plan_merge_pull_request(self, args)

    @action_merge_pull_request.apply
    async def _apply_merge_pull_request(self, plan):
        return await actions.apply_merge_pull_request(self, plan)

    @action_merge_pull_request.reconcile
    async def _reconcile_merge_pull_request(self, plan, outcome):
        return await actions.reconcile_merge_pull_request(self, plan, outcome)
