/**
 * Admin console hooks for the god-tier operator surfaces (#212): ML-Ops
 * lifecycle, eval benchmarks and runs, prompt aliases, state reconciliation,
 * audit seals, workflow transition drill-down, global search, and the
 * cross-team stats. Every shape mirrors the backend response model named in
 * its doc comment.
 */
import { useEffect, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient, UseMutationResult, UseQueryResult } from "@tanstack/react-query";

import { useAuth } from "./auth";
import {
  apiFetch,
  apiFetchEnvelope,
  getTeamScopeSnapshot,
  setTeamScope,
  subscribeTeamScope,
  syncTeamScopeIdentity,
} from "./client";
import {
  expectFiniteNumber,
  expectNonNegativeInteger,
  expectRecord,
  expectRecordArray,
  expectStringArray,
} from "./parse";

export interface TeamScopeOption {
  id: string;
  name: string;
}

/** Canonical team choices derived from the current database user, not JWT scope. */
export interface TeamScopesResponse {
  home_team_id: string | null;
  is_platform_admin: boolean;
  teams: TeamScopeOption[];
  can_switch_team: boolean;
}

/** Resolve and validate the single global execution scope used by every page. */
export function useTeamScope() {
  const user = useAuth((state) => state.user);
  const userId = user?.id;
  const role = user?.role;
  const homeTeamId = user?.team_id ?? null;
  const selection = useSyncExternalStore(subscribeTeamScope, getTeamScopeSnapshot);
  useEffect(() => {
    syncTeamScopeIdentity(userId ? { id: userId, role, team_id: homeTeamId } : null);
  }, [userId, role, homeTeamId]);

  const query = useQuery({
    queryKey: ["me", "team-scopes", userId, role, homeTeamId],
    queryFn: () => apiFetch<TeamScopesResponse>("/me/team-scopes"),
    enabled: Boolean(userId),
  });

  const data = query.data;
  const defaultTeamId = (() => {
    if (!data) return null;
    if (data.home_team_id && data.teams.some((team) => team.id === data.home_team_id)) {
      return data.home_team_id;
    }
    if (!data.is_platform_admin && data.teams.length === 1) return data.teams[0].id;
    return null;
  })();
  const selectionIsValid = Boolean(
    data && userId && selection.userId === userId && selection.hasSelection
    && (selection.teamId === null || data.teams.some((team) => team.id === selection.teamId))
    && (
      selection.teamId === null || data.is_platform_admin || data.can_switch_team
      || selection.teamId === defaultTeamId
    ),
  );

  useEffect(() => {
    if (!data || !userId || selection.userId !== userId || selectionIsValid) return;
    setTeamScope(defaultTeamId);
  }, [data, userId, selection, selectionIsValid, defaultTeamId]);

  const ready = Boolean(data && selectionIsValid);
  const teamId = ready ? selection.teamId : null;
  const isPlatformAdmin = data?.is_platform_admin ?? false;

  return {
    query,
    data,
    teams: data?.teams ?? [],
    homeTeamId: data?.home_team_id ?? null,
    isPlatformAdmin,
    canSwitchTeam: data?.can_switch_team ?? false,
    teamId,
    ready,
    hasUsableScope: ready && (isPlatformAdmin || teamId !== null),
    generation: selection.generation,
    selectTeamScope: (nextTeamId: string | null): void => {
      if (!data || !ready) return;
      if (nextTeamId === null) {
        if (data.is_platform_admin) setTeamScope(null);
        return;
      }
      if (!data.teams.some((team) => team.id === nextTeamId)) return;
      if (!data.is_platform_admin && !data.can_switch_team && nextTeamId !== defaultTeamId) return;
      setTeamScope(nextTeamId);
    },
  };
}

/** God-tier admin: role admin with no team binding (TEAM-06). The lifecycle,
 * eval, prompt, reconcile, workflow and teams routers refuse anyone else. */
export function useIsGodTierAdmin(): boolean {
  const user = useAuth((s) => s.user);
  return user?.role === "admin" && !user.team_id;
}

export function useIsAdmin(): boolean {
  return useAuth((s) => s.user?.role === "admin");
}

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

/* ------------------------------ lifecycle ------------------------------- */

/** admin_lifecycle.py TransitionInfo. */
export interface LifecycleTransition {
  id: string;
  key: string;
  version: string;
  from_stage: string;
  to_stage: string;
  actor: string;
  reason: string;
  metrics_snapshot: Record<string, unknown> | null;
  created_at: string;
}

/** admin_lifecycle.py ShadowReportInfo. */
export interface ShadowReport {
  id: string;
  key: string;
  version: string;
  assignment_id: string | null;
  sample_attempted: number;
  sample_succeeded: number;
  mean_faithfulness: number;
  mean_determinism: number;
  regressions: number;
  diff_summary: Record<string, unknown>;
  actor: string;
  created_at: string;
}

/** admin_lifecycle.py CanarySignalResponse. */
export interface CanarySignalResult {
  fired: boolean;
  reason: string;
  signal: Record<string, unknown> | null;
  transition: LifecycleTransition | null;
}

/** admin_lifecycle.py CohortRouteResponse. */
export interface CohortRoute {
  key: string;
  version: string | null;
  bucket: number;
  on_canary: boolean;
  canary_version: string | null;
  production_version: string | null;
  cohort_percent: number | null;
}

/** admin_lifecycle.py VersionMetricsRow. */
export interface VersionMetricsRow {
  key: string;
  version: string;
  latest_stage: string | null;
  eval_verdict: string | null;
  eval_run_id: string | null;
  eval_created_at: string | null;
  approver_count: number;
  evaluated_count: number;
  quorum_accept_rate: number;
  cost_usd_total: number;
  cost_call_count: number;
  drift_status: string | null;
  drift_last_recorded: string | null;
}

/** POST /admin/lifecycle/{action} bodies; every action journals one transition. */
export type LifecycleAction =
  | { action: "evaluate"; body: { key: string; version: string; benchmark_id: string } }
  | { action: "approve" | "promote" | "shadow"; body: { key: string; version: string; reason: string } }
  | { action: "rollback"; body: { key: string; version: string; target_version: string | null; reason: string } }
  | { action: "canary"; body: { key: string; version: string; cohort_percent: number; reason: string } };

const lifecycleKey = (key: string) => ["admin", "lifecycle", key] as const;

export function useLifecycleTransitions(key: string): UseQueryResult<LifecycleTransition[]> {
  return useQuery<LifecycleTransition[]>({
    queryKey: [...lifecycleKey(key), "transitions"],
    queryFn: async () => expectRecordArray<LifecycleTransition>(
      await apiFetch<unknown>(`/admin/lifecycle/transitions?key=${encodeURIComponent(key)}&limit=200`),
      "GET /admin/lifecycle/transitions",
    ),
    enabled: key !== "",
    retry: false,
  });
}

function parseVersionMetrics(value: unknown): VersionMetricsRow[] {
  const response = expectRecord(value, "GET /admin/lifecycle/metrics/versions");
  const rows = expectRecordArray<VersionMetricsRow>(response.rows, "GET /admin/lifecycle/metrics/versions.rows");
  rows.forEach((row, index) => {
    const label = `GET /admin/lifecycle/metrics/versions.rows[${index}]`;
    expectNonNegativeInteger(row.approver_count, `${label}.approver_count`);
    expectNonNegativeInteger(row.evaluated_count, `${label}.evaluated_count`);
    expectFiniteNumber(row.quorum_accept_rate, `${label}.quorum_accept_rate`);
    expectFiniteNumber(row.cost_usd_total, `${label}.cost_usd_total`);
    expectNonNegativeInteger(row.cost_call_count, `${label}.cost_call_count`);
  });
  return rows;
}

function parseShadowReport(value: unknown): ShadowReport | null {
  if (value === null) return null;
  const report = expectRecord(value, "GET /admin/lifecycle/shadow/report");
  expectRecord(report.diff_summary, "GET /admin/lifecycle/shadow/report.diff_summary");
  for (const key of ["sample_attempted", "sample_succeeded", "regressions"] as const) {
    expectNonNegativeInteger(report[key], `GET /admin/lifecycle/shadow/report.${key}`);
  }
  for (const key of ["mean_faithfulness", "mean_determinism"] as const) {
    expectFiniteNumber(report[key], `GET /admin/lifecycle/shadow/report.${key}`);
  }
  return report as unknown as ShadowReport;
}

export function useVersionMetrics(key: string): UseQueryResult<VersionMetricsRow[]> {
  return useQuery<VersionMetricsRow[]>({
    queryKey: [...lifecycleKey(key), "metrics"],
    queryFn: async () => parseVersionMetrics(await apiFetch<unknown>(`/admin/lifecycle/metrics/versions?key=${encodeURIComponent(key)}`)),
    enabled: key !== "",
    retry: false,
  });
}

export function useShadowReport(key: string, version: string): UseQueryResult<ShadowReport | null> {
  return useQuery<ShadowReport | null>({
    queryKey: [...lifecycleKey(key), "shadow-report", version],
    queryFn: async () => parseShadowReport(await apiFetch<unknown>(
      `/admin/lifecycle/shadow/report?key=${encodeURIComponent(key)}&version=${encodeURIComponent(version)}`,
    )),
    enabled: key !== "" && version !== "",
    retry: false,
  });
}

export function useCohortRoute(key: string, investigationId: string): UseQueryResult<CohortRoute> {
  return useQuery<CohortRoute>({
    queryKey: [...lifecycleKey(key), "route", investigationId],
    queryFn: async () => expectRecord(
      await apiFetch<unknown>(`/admin/lifecycle/route?key=${encodeURIComponent(key)}&investigation_id=${encodeURIComponent(investigationId)}`),
      "GET /admin/lifecycle/route",
    ) as unknown as CohortRoute,
    enabled: key !== "" && investigationId !== "",
    retry: false,
  });
}

export function useLifecycleAction(): UseMutationResult<LifecycleTransition, Error, LifecycleAction> {
  const qc = useQueryClient();
  return useMutation<LifecycleTransition, Error, LifecycleAction>({
    mutationFn: (a) => apiFetch<LifecycleTransition>(`/admin/lifecycle/${a.action}`, json("POST", a.body)),
    onSuccess: (_t, a) => qc.invalidateQueries({ queryKey: lifecycleKey(a.body.key) }),
  });
}

export function useCanarySignal(): UseMutationResult<CanarySignalResult, Error, { key: string; drift: number; cost: number }> {
  const qc = useQueryClient();
  return useMutation<CanarySignalResult, Error, { key: string; drift: number; cost: number }>({
    mutationFn: (body) => apiFetch<CanarySignalResult>("/admin/lifecycle/canary/signal", json("POST", body)),
    onSuccess: (_r, body) => qc.invalidateQueries({ queryKey: lifecycleKey(body.key) }),
  });
}

export function useShadowRun(): UseMutationResult<ShadowReport, Error, { key: string; version: string; sample_n: number }> {
  const qc = useQueryClient();
  return useMutation<ShadowReport, Error, { key: string; version: string; sample_n: number }>({
    mutationFn: (body) => apiFetch<ShadowReport>("/admin/lifecycle/shadow/run", json("POST", body)),
    onSuccess: (_r, body) => qc.invalidateQueries({ queryKey: lifecycleKey(body.key) }),
  });
}

/* --------------------------------- eval --------------------------------- */

/** admin_eval.py BenchmarkCaseSpec. */
export interface BenchmarkCase {
  outcome_kind: string;
  predicted_verdict: string;
  verified_verdict: string;
  confidence: number;
  version: string | null;
}

/** admin_eval.py BenchmarkInfo. */
export interface BenchmarkInfo {
  id: string;
  key: string;
  name: string;
  case_count: number;
  created_by: string;
  created_at: string;
}

/** admin_eval.py EvalRunInfo. */
export interface EvalRun {
  id: string;
  key: string;
  candidate_version: string;
  baseline_version: string | null;
  benchmark_id: string;
  verdict: string;
  actor: string;
  created_at: string;
  report: Record<string, unknown>;
}

function parseEvalRun(value: unknown, label: string): EvalRun {
  const run = expectRecord(value, label);
  expectRecord(run.report, `${label}.report`);
  return run as unknown as EvalRun;
}

function parseEvalRuns(value: unknown): EvalRun[] {
  return expectRecordArray(value, "GET /admin/eval/runs")
    .map((run, index) => parseEvalRun(run, `GET /admin/eval/runs[${index}]`));
}

export function useEvalRuns(key: string): UseQueryResult<EvalRun[]> {
  return useQuery<EvalRun[]>({
    queryKey: ["admin", "eval", "runs", key],
    queryFn: async () => parseEvalRuns(await apiFetch<unknown>(`/admin/eval/runs?key=${encodeURIComponent(key)}&limit=200`)),
    enabled: key !== "",
    retry: false,
  });
}

export function useRegisterBenchmark(): UseMutationResult<BenchmarkInfo, Error, { key: string; name: string; cases: BenchmarkCase[] }> {
  return useMutation<BenchmarkInfo, Error, { key: string; name: string; cases: BenchmarkCase[] }>({
    mutationFn: async (body) => expectRecord(
      await apiFetch<unknown>("/admin/eval/benchmarks", json("POST", body)),
      "POST /admin/eval/benchmarks",
    ) as unknown as BenchmarkInfo,
  });
}

export function useStartEvalRun(): UseMutationResult<EvalRun, Error, { key: string; candidate_version: string; benchmark_id: string }> {
  const qc = useQueryClient();
  return useMutation<EvalRun, Error, { key: string; candidate_version: string; benchmark_id: string }>({
    mutationFn: async (body) => parseEvalRun(
      await apiFetch<unknown>("/admin/eval/runs", json("POST", body)),
      "POST /admin/eval/runs",
    ),
    onSuccess: (_r, body) => qc.invalidateQueries({ queryKey: ["admin", "eval", "runs", body.key] }),
  });
}

/* -------------------------------- prompts ------------------------------- */

/** admin_prompts.py PromptSummary (the fields the alias page reads). */
export interface PromptKeySummary {
  key: string;
  version: string;
  production_version: string | null;
  aliases: string[];
}

/** admin_prompts.py VersionInfo. */
export interface PromptVersion {
  key: string;
  version: string;
  content_hash: string;
  author: string;
  notes: string;
  created_at: string;
}

/** admin_prompts.py AliasInfo. */
export interface PromptAlias {
  key: string;
  alias: string;
  version: string;
  updated_at: string;
}

/** admin_prompts.py PromptDetail. */
export interface PromptBody {
  key: string;
  version: string;
  body: string;
  content_hash: string;
  author: string;
  notes: string;
  aliases: string[];
  created_at: string;
}

function parsePromptKeys(value: unknown): PromptKeySummary[] {
  const keys = expectRecordArray<PromptKeySummary>(value, "GET /admin/prompts");
  keys.forEach((row, index) => expectStringArray(
    row as unknown as Record<string, unknown>,
    "aliases",
    `GET /admin/prompts[${index}]`,
    true,
  ));
  return keys;
}

function parsePromptBody(value: unknown): PromptBody {
  const label = "GET /admin/prompts/body";
  const body = expectRecord(value, label);
  expectStringArray(body, "aliases", label, true);
  return body as unknown as PromptBody;
}

export function usePromptKeys(): UseQueryResult<PromptKeySummary[]> {
  return useQuery<PromptKeySummary[]>({
    queryKey: ["admin", "prompts", "keys"],
    queryFn: async () => parsePromptKeys(await apiFetch<unknown>("/admin/prompts")),
    retry: false,
  });
}

export function usePromptVersions(key: string): UseQueryResult<PromptVersion[]> {
  return useQuery<PromptVersion[]>({
    queryKey: ["admin", "prompts", "versions", key],
    queryFn: async () => expectRecordArray<PromptVersion>(
      await apiFetch<unknown>(`/admin/prompts/versions?key=${encodeURIComponent(key)}`),
      "GET /admin/prompts/versions",
    ),
    enabled: key !== "",
    retry: false,
  });
}

export function usePromptAliases(key: string): UseQueryResult<PromptAlias[]> {
  return useQuery<PromptAlias[]>({
    queryKey: ["admin", "prompts", "aliases", key],
    queryFn: async () => expectRecordArray<PromptAlias>(
      await apiFetch<unknown>(`/admin/prompts/aliases?key=${encodeURIComponent(key)}`),
      "GET /admin/prompts/aliases",
    ),
    enabled: key !== "",
    retry: false,
  });
}

export function usePromptBody(key: string, version: string): UseQueryResult<PromptBody> {
  return useQuery<PromptBody>({
    queryKey: ["admin", "prompts", "body", key, version],
    queryFn: async () => parsePromptBody(await apiFetch<unknown>(
      `/admin/prompts/body?key=${encodeURIComponent(key)}&version=${encodeURIComponent(version)}`,
    )),
    enabled: key !== "" && version !== "",
    retry: false,
    staleTime: Infinity,
  });
}

export function useSetPromptAlias(): UseMutationResult<PromptAlias, Error, { key: string; alias: string; version: string; reason: string }> {
  const qc = useQueryClient();
  return useMutation<PromptAlias, Error, { key: string; alias: string; version: string; reason: string }>({
    mutationFn: (body) => apiFetch<PromptAlias>("/admin/prompts/aliases", json("PUT", body)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin", "prompts"] }),
  });
}

/* ------------------------------- reconcile ------------------------------ */

/** admin_reconcile.py ReconcileReportResponse. */
export interface ReconcileReport {
  task_id: string;
  signals: {
    task_id: string;
    task_status: string | null;
    task_heartbeat_at: string | null;
    task_started_at: string | null;
    cursor_state: string | null;
    lock_present: boolean | null;
  };
  healed: boolean;
  actions: { kind: string; reason: string }[];
  action_kinds: string[];
}

export function useReconcileTask(): UseMutationResult<ReconcileReport, Error, string> {
  return useMutation<ReconcileReport, Error, string>({
    mutationFn: (taskId) => apiFetch<ReconcileReport>("/admin/reconcile", json("POST", { task_id: taskId })),
  });
}

/* ------------------------------ audit seals ----------------------------- */

/** api/schemas/audit.py AuditSealResponse. */
export interface AuditSeal {
  id: number | null;
  run_id: string;
  seal_hash: string;
  input_hash: string;
  output_hash: string;
  model_id: string;
  task_type: string;
  timestamp: string;
  classification: string | null;
  confidence: string | null;
  evidence_validation_pass: boolean | null;
  content_stored: boolean;
  prompt_content: string | null;
  response_content: string | null;
  created_at: string | null;
}

/** AuditSealListResponse (PaginatedResponse, not a DataEnvelope). */
export interface AuditSealPage {
  total: number;
  page: number;
  page_size: number;
  pages: number;
  items: AuditSeal[];
}

export function useAuditSeals(runId: string, includeContent: boolean, page: number): UseQueryResult<AuditSealPage> {
  return useQuery<AuditSealPage>({
    queryKey: ["admin", "audit-seals", runId, includeContent, page],
    queryFn: () =>
      apiFetch<AuditSealPage>(
        `/audit/seals?run_id=${encodeURIComponent(runId)}&include_content=${includeContent}&page=${page}&page_size=50`,
      ),
    enabled: runId !== "",
    retry: false,
  });
}

/** Walk every page of GET /audit/seals/export for the window and return the
 * concatenated rows (the route caps page_size at 250). */
export async function fetchAuditSealExport(since: string, until: string, includeContent: boolean): Promise<AuditSeal[]> {
  const rows: AuditSeal[] = [];
  for (let page = 1; ; page += 1) {
    const res = await apiFetch<AuditSealPage>(
      `/audit/seals/export?since=${encodeURIComponent(since)}&until=${encodeURIComponent(until)}&include_content=${includeContent}&page=${page}&page_size=250`,
    );
    rows.push(...res.items);
    if (page >= res.pages) return rows;
  }
}

/* ------------------------------- workflows ------------------------------ */

/** api/schemas/transitions.py TransitionView. */
export interface WorkflowTransition {
  run_id: string;
  seq: number;
  from_state: string | null;
  to_state: string;
  event: string;
  duration_ms: number | null;
  error_class: string | null;
  error_message: string | null;
  happened_at: string;
  task_id: string | null;
}

export function useWorkflowTransitions(runId: string): UseQueryResult<WorkflowTransition[]> {
  return useQuery<WorkflowTransition[]>({
    queryKey: ["admin", "workflow-transitions", runId],
    queryFn: () => apiFetch<WorkflowTransition[]>(`/admin/workflows/runs/${encodeURIComponent(runId)}/transitions`),
    enabled: runId !== "",
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useWorkflowTransition(runId: string, seq: number | null): UseQueryResult<WorkflowTransition> {
  return useQuery<WorkflowTransition>({
    queryKey: ["admin", "workflow-transitions", runId, seq],
    queryFn: () => apiFetch<WorkflowTransition>(`/admin/workflows/runs/${encodeURIComponent(runId)}/transitions/${seq ?? 0}`),
    enabled: runId !== "" && seq !== null,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

/* -------------------------------- search -------------------------------- */

/** api/schemas/endpoints.py SearchResult. */
export interface SearchResult {
  entity_type: string;
  entity_id: string;
  title: string;
  snippet: string;
  module_id: string | null;
  score: number;
}

export interface SearchPage {
  results: SearchResult[];
  total: number;
}

export function useGlobalSearch(q: string, entityTypes: readonly string[]): UseQueryResult<SearchPage> {
  const types = entityTypes.join(",");
  return useQuery<SearchPage>({
    queryKey: ["search", q, types],
    queryFn: async () => {
      const env = await apiFetchEnvelope<{ data: SearchResult[]; meta: { total: number } | null }>(
        `/search?q=${encodeURIComponent(q)}&limit=100${types ? `&entity_types=${encodeURIComponent(types)}` : ""}`,
      );
      return { results: env.data, total: env.meta?.total ?? env.data.length };
    },
    enabled: q.trim() !== "",
    retry: false,
    staleTime: 15_000,
  });
}

/* --------------------------------- teams -------------------------------- */

export type TeamMemberRole = "admin" | "operator" | "reader";

/** admin_teams.py TeamMemberResponse. */
export interface TeamMember {
  id: string;
  user_id: string;
  username: string;
  email: string | null;
  role: TeamMemberRole;
  created_at: string;
}

/** users.py UserResponse fields needed by the membership picker. */
export interface AdminUser {
  id: string;
  username: string;
  email: string | null;
  role: TeamMemberRole;
  team_id: string | null;
  team_name: string | null;
  is_active: boolean;
}

/** Active administrator-only user choices for the team-membership picker. */
export function useAdminUsers(enabled = true): UseQueryResult<AdminUser[]> {
  return useQuery<AdminUser[]>({
    queryKey: ["admin", "users", "team-member-candidates"],
    queryFn: () => apiFetch<AdminUser[]>("/users?limit=250"),
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

async function invalidateTeamMembershipQueries(qc: QueryClient, teamId: string): Promise<void> {
  await Promise.all([
    qc.invalidateQueries({ queryKey: ["admin-team-detail", teamId] }),
    qc.invalidateQueries({ queryKey: ["datapage", "/admin/teams"] }),
    qc.invalidateQueries({ queryKey: ["datapage", "/admin/teams/cross-view"] }),
    qc.invalidateQueries({ queryKey: ["admin", "teams", "cross-view"] }),
  ]);
}

export function useAddTeamMember(): UseMutationResult<
  TeamMember,
  Error,
  { teamId: string; userId: string; role: TeamMemberRole }
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ teamId, userId, role }) =>
      apiFetch<TeamMember>(
        `/admin/teams/${encodeURIComponent(teamId)}/members`,
        json("POST", { user_id: userId, role }),
      ),
    onSuccess: (_member, { teamId }) => invalidateTeamMembershipQueries(qc, teamId),
  });
}

export function useRemoveTeamMember(): UseMutationResult<
  { removed: string; team_id: string },
  Error,
  { teamId: string; userId: string }
> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ teamId, userId }) =>
      apiFetch<{ removed: string; team_id: string }>(
        `/admin/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`,
        { method: "DELETE" },
      ),
    onSuccess: (_result, { teamId }) => invalidateTeamMembershipQueries(qc, teamId),
  });
}

/** admin_teams.py CrossTeamStatsRow. */
export interface CrossTeamStats {
  team_id: string;
  team_name: string;
  systems_count: number;
  runs_count: number;
  members_count: number;
}

export function useCrossTeamStats(enabled: boolean): UseQueryResult<CrossTeamStats[]> {
  return useQuery<CrossTeamStats[]>({
    queryKey: ["admin", "teams", "cross-view"],
    queryFn: () => apiFetch<CrossTeamStats[]>("/admin/teams/cross-view"),
    enabled,
    retry: false,
  });
}

/* --------------------------- benchmark suites --------------------------- */

/** vr/eval_suites/contracts.py TaskResultSummary. */
export interface TaskResult {
  task_id: string;
  name: string;
  category: string | null;
  investigation_id: string | null;
  status: string;
  solved: boolean;
  cost_usd: number;
  polarity: string | null;
}

/** vr/eval_suites/contracts.py SuiteRunSummary. */
export interface SuiteRun {
  id: string;
  suite: string;
  status: string;
  solved_count: number;
  total_count: number;
  total_cost_usd: number;
  created_at: string | null;
  finished_at: string | null;
  results: TaskResult[];
}

/** vr/eval_suites/contracts.py LeaderboardRow. */
export interface LeaderboardRow {
  suite: string;
  solved_count: number;
  total_count: number;
  solve_rate: number;
  avg_cost_usd: number;
  last_run_at: string | null;
}

function parseSuiteRun(value: unknown, label: string): SuiteRun {
  const run = expectRecord(value, label);
  expectRecordArray<TaskResult>(run.results, `${label}.results`).forEach((result, index) => {
    expectFiniteNumber(result.cost_usd, `${label}.results[${index}].cost_usd`);
  });
  for (const key of ["solved_count", "total_count"] as const) {
    expectNonNegativeInteger(run[key], `${label}.${key}`);
  }
  expectFiniteNumber(run.total_cost_usd, `${label}.total_cost_usd`);
  return run as unknown as SuiteRun;
}

function parseLeaderboard(value: unknown): LeaderboardRow[] {
  const rows = expectRecordArray<LeaderboardRow>(value, "GET /vr/eval-suites/leaderboard");
  rows.forEach((row, index) => {
    const label = `GET /vr/eval-suites/leaderboard[${index}]`;
    expectNonNegativeInteger(row.solved_count, `${label}.solved_count`);
    expectNonNegativeInteger(row.total_count, `${label}.total_count`);
    expectFiniteNumber(row.solve_rate, `${label}.solve_rate`);
    expectFiniteNumber(row.avg_cost_usd, `${label}.avg_cost_usd`);
  });
  return rows;
}

export function useEvalSuiteRuns(): UseQueryResult<SuiteRun[]> {
  return useQuery<SuiteRun[]>({
    queryKey: ["admin", "eval-suites", "runs"],
    queryFn: async () => expectRecordArray(
      await apiFetch<unknown>("/vr/eval-suites/runs?limit=100"),
      "GET /vr/eval-suites/runs",
    ).map((run, index) => parseSuiteRun(run, `GET /vr/eval-suites/runs[${index}]`)),
    retry: false,
  });
}

export function useEvalSuiteRun(id: string | null): UseQueryResult<SuiteRun | null> {
  return useQuery<SuiteRun | null>({
    queryKey: ["admin", "eval-suites", "run", id],
    queryFn: async () => parseSuiteRun(
      await apiFetch<unknown>(`/vr/eval-suites/runs/${encodeURIComponent(id ?? "")}`),
      "GET /vr/eval-suites/runs/{id}",
    ),
    enabled: id !== null,
    retry: false,
  });
}

export function useEvalSuiteLeaderboard(): UseQueryResult<LeaderboardRow[]> {
  return useQuery<LeaderboardRow[]>({
    queryKey: ["admin", "eval-suites", "leaderboard"],
    queryFn: async () => parseLeaderboard(await apiFetch<unknown>("/vr/eval-suites/leaderboard")),
    retry: false,
  });
}

export function useStartEvalSuiteRun(): UseMutationResult<{ task_id: string; suite: string | null; run_id: string | null }, Error, { suite: string }> {
  const qc = useQueryClient();
  return useMutation<{ task_id: string; suite: string | null; run_id: string | null }, Error, { suite: string }>({
    mutationFn: (body) => apiFetch("/vr/eval-suites/runs", json("POST", body)),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["admin", "eval-suites"] }),
  });
}

export function useCollectEvalSuiteRun(): UseMutationResult<{ task_id: string; run_id: string | null }, Error, string> {
  const qc = useQueryClient();
  return useMutation<{ task_id: string; run_id: string | null }, Error, string>({
    mutationFn: (runId) => apiFetch(`/vr/eval-suites/runs/${encodeURIComponent(runId)}/collect`, json("POST", {})),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["admin", "eval-suites"] }),
  });
}
