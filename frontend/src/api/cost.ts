/**
 * Cost & reporting API hooks (req 47).
 *
 * Backs the bespoke `admin:cost` console page: the overview timeseries +
 * breakdowns (`/cost/history`), the ROI trio (`/cost/roi`), the machine and
 * human estimate forms (`/cost/estimate`, `/cost/estimate-human`), the per-run
 * drill-in (`/cost/runs/{id}`), the detail interaction log (`/admin/llm-log`),
 * and the cost-family config editors (`/config/platform`). No new backend
 * endpoint -- every field maps 1:1 to an existing response model:
 *   - CostHistoryResponse / MonthlyCostEntry / ModelCostEntry (schemas/cost.py)
 *   - CostEstimateResponse, HumanEstimateResponse (schemas/cost.py)
 *   - ROIResponse, CostBreakdownResponse (schemas/cost.py)
 *   - LLMLogResponse / LLMLogEntry (schemas/llm_log.py)
 *   - the platform ConfigRegistry rows (routers/config.py)
 *
 * The cost routes are DataEnvelope-wrapped and `apiFetch` unwraps `.data`.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";

import { apiFetch } from "./client";
import { expectFiniteNumber, expectNonNegativeInteger, expectRecord, expectRecordArray } from "./parse";

/* ------------------------------ cost shapes ------------------------------ */

/** POST /cost/estimate request (CostEstimateRequest). */
export interface CostEstimateRequest {
  target_count: number;
  task_types: string[];
}

/** One task-type row in a pre-scan estimate (TaskTypeEstimate). */
export interface TaskTypeEstimate {
  task_type: string;
  avg_cost_usd: number;
  sample_count: number;
}

/** POST /cost/estimate response (CostEstimateResponse). */
export interface CostEstimate {
  estimated_cost_usd: number;
  confidence: "historical" | "worst_case";
  breakdown: TaskTypeEstimate[];
}

/** POST /cost/estimate-human request (HumanEstimateRequest). */
export interface HumanEstimateRequest {
  run_id: string;
  target_count: number;
  finding_count: number;
  task_types_performed: string[];
  scan_duration_minutes: number;
}

/** POST /cost/estimate-human response (HumanEstimateResponse). */
export interface HumanEstimate {
  estimated_hours: number;
  human_cost_usd: number;
  confidence: "high" | "medium" | "low";
  reasoning: string;
}

/** Per-model cost entry within a run or month (ModelCostEntry). */
export interface ModelCostEntry {
  model_id: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_usd: number;
  known_legacy_cost_usd: number;
  known_cost_usd: number;
  call_count: number;
}

/** One month of aggregated cost with its per-model breakdown. */
export interface MonthlyCostEntry {
  year_month: string; // "2026-04"
  total_cost_usd: number;
  known_legacy_cost_usd: number;
  known_cost_usd: number;
  total_tokens: number;
  models: ModelCostEntry[];
}

/** GET /cost/history (CostHistoryResponse). */
export interface CostHistory {
  months: MonthlyCostEntry[];
  grand_total_usd: number;
  known_legacy_cost_usd: number;
  known_cost_usd: number;
  unpriced_count: number;
  unknown_pricing_count: number;
}

/** GET /cost/roi (ROIResponse). */
export interface CostRoi {
  period_start: string;
  period_end: string;
  llm_cost_usd: number;
  known_legacy_cost_usd: number;
  known_cost_usd: number;
  human_equivalent_cost_usd: number;
  human_equivalent_hours: number;
  roi_percentage: number;
  run_count: number;
  unpriced_count: number;
  unknown_pricing_count: number;
}

/** GET /cost/runs/{run_id} (CostBreakdownResponse). */
export interface CostBreakdown {
  run_id: string;
  total_cost_usd: number;
  known_legacy_cost_usd: number;
  known_cost_usd: number;
  total_tokens: number;
  models: ModelCostEntry[];
  unpriced_count: number;
  unknown_pricing_count: number;
  cache_hit_rate: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
}

/* ---------------------------- llm-log shapes ----------------------------- */

/** One LLM call row (LLMLogEntry). */
export interface LlmLogEntry {
  id: string;
  timestamp: string;
  model: string;
  task_type: string;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number | null;
  pricing_status: "configured" | "unpriced" | "unknown";
  duration_ms: number | null;
  status: string;
  run_id: string;
  user_id: string | null;
  team_id: string | null;
  prompt_preview: string | null;
  response_preview: string | null;
}

/** Paginated llm-log page (LLMLogResponse). `total` counts all matching rows;
 * `total_cost_usd` sums configured spend only. Unpriced and legacy-unknown
 * rows carry null costs and are counted separately. */
export interface LlmLogPage {
  items: LlmLogEntry[];
  total: number;
  limit: number;
  offset: number;
  total_cost_usd: number;
  known_legacy_cost_usd: number;
  known_cost_usd: number;
  unpriced_count: number;
  unknown_pricing_count: number;
}

/** Query for GET /admin/llm-log. `model`/`task_type`/`status` repeat as
 *  separate params (the backend flattens repeated-or-comma-OR); everything
 *  else is a scalar. */
export interface LlmLogQuery {
  limit?: number;
  offset?: number;
  model?: string[];
  task_type?: string[];
  status?: string[];
  user_id?: string;
  timestamp_since?: string;
  timestamp_until?: string;
  cost_usd_min?: string;
  cost_usd_max?: string;
  search?: string;
}

/* ------------------------------ config shapes ---------------------------- */

/** One GET /config/platform row (ConfigEntryResponse subset the editor uses). */
export interface CostConfigRow {
  namespace: string;
  key: string;
  value_type: "str" | "int" | "float" | "bool";
  effective_value: string;
  effective_source: "env" | "db" | "default";
  overridden_by_env: boolean;
  env_key: string;
}

/** Cost-family config key prefixes surfaced in the configs segment. Ordered
 *  by family so the editor can group + label them. */
export const COST_CONFIG_PREFIXES = [
  "llm_monthly_budget_usd_",
  "llm_cost_per_1k_prompt_",
  "llm_cost_per_1k_completion_",
  "llm_budget_max_total_tokens_",
  "llm_cost_estimate_fallback_",
] as const;

/* -------------------------------- hooks ---------------------------------- */

function expectNumbers(record: Record<string, unknown>, keys: readonly string[], label: string): void {
  for (const key of keys) expectFiniteNumber(record[key], `${label}.${key}`);
}

function expectString(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label}: expected a string.`);
  return value;
}

function parseCostEstimate(value: unknown): CostEstimate {
  const label = "POST /cost/estimate";
  const estimate = expectRecord(value, label);
  expectFiniteNumber(estimate.estimated_cost_usd, `${label}.estimated_cost_usd`);
  if (estimate.confidence !== "historical" && estimate.confidence !== "worst_case") {
    throw new Error(`${label}.confidence: expected historical or worst_case.`);
  }
  const breakdown = expectRecordArray(estimate.breakdown, `${label}.breakdown`);
  breakdown.forEach((row, index) => {
    const rowLabel = `${label}.breakdown[${index}]`;
    expectString(row.task_type, `${rowLabel}.task_type`);
    expectFiniteNumber(row.avg_cost_usd, `${rowLabel}.avg_cost_usd`);
    expectNonNegativeInteger(row.sample_count, `${rowLabel}.sample_count`);
  });
  return estimate as unknown as CostEstimate;
}

function parseHumanEstimate(value: unknown): HumanEstimate {
  const label = "POST /cost/estimate-human";
  const estimate = expectRecord(value, label);
  expectFiniteNumber(estimate.estimated_hours, `${label}.estimated_hours`);
  expectFiniteNumber(estimate.human_cost_usd, `${label}.human_cost_usd`);
  if (estimate.confidence !== "high" && estimate.confidence !== "medium" && estimate.confidence !== "low") {
    throw new Error(`${label}.confidence: expected high, medium, or low.`);
  }
  expectString(estimate.reasoning, `${label}.reasoning`);
  return estimate as unknown as HumanEstimate;
}

function parseModelRows(value: unknown, label: string): ModelCostEntry[] {
  const rows = expectRecordArray<ModelCostEntry>(value, label);
  rows.forEach((row, index) => expectNumbers(
    row as unknown as Record<string, unknown>,
    ["prompt_tokens", "completion_tokens", "total_tokens", "cost_usd", "known_legacy_cost_usd", "known_cost_usd", "call_count"],
    `${label}[${index}]`,
  ));
  return rows;
}

function parseCostHistory(value: unknown): CostHistory {
  const label = "GET /cost/history";
  const history = expectRecord(value, label);
  const months = expectRecordArray(history.months, `${label}.months`);
  months.forEach((month, index) => {
    const monthLabel = `${label}.months[${index}]`;
    expectNumbers(month, ["total_cost_usd", "known_legacy_cost_usd", "known_cost_usd", "total_tokens"], monthLabel);
    parseModelRows(month.models, `${monthLabel}.models`);
  });
  expectNumbers(history, ["grand_total_usd", "known_legacy_cost_usd", "known_cost_usd"], label);
  expectNonNegativeInteger(history.unpriced_count, `${label}.unpriced_count`);
  expectNonNegativeInteger(history.unknown_pricing_count, `${label}.unknown_pricing_count`);
  return history as unknown as CostHistory;
}

function parseCostRoi(value: unknown): CostRoi {
  const label = "GET /cost/roi";
  const roi = expectRecord(value, label);
  expectNumbers(roi, [
    "llm_cost_usd", "known_legacy_cost_usd", "known_cost_usd", "human_equivalent_cost_usd",
    "human_equivalent_hours", "roi_percentage",
  ], label);
  for (const key of ["run_count", "unpriced_count", "unknown_pricing_count"] as const) {
    expectNonNegativeInteger(roi[key], `${label}.${key}`);
  }
  return roi as unknown as CostRoi;
}

function parseCostBreakdown(value: unknown): CostBreakdown {
  const label = "GET /cost/runs/{run_id}";
  const breakdown = expectRecord(value, label);
  expectNumbers(breakdown, [
    "total_cost_usd", "known_legacy_cost_usd", "known_cost_usd", "total_tokens", "cache_hit_rate",
    "cache_read_tokens", "cache_write_tokens",
  ], label);
  expectNonNegativeInteger(breakdown.unpriced_count, `${label}.unpriced_count`);
  expectNonNegativeInteger(breakdown.unknown_pricing_count, `${label}.unknown_pricing_count`);
  parseModelRows(breakdown.models, `${label}.models`);
  return breakdown as unknown as CostBreakdown;
}

function parseLlmLog(value: unknown): LlmLogPage {
  const label = "GET /admin/llm-log";
  const page = expectRecord(value, label);
  expectRecordArray<LlmLogEntry>(page.items, `${label}.items`);
  for (const key of ["total", "limit", "offset", "unpriced_count", "unknown_pricing_count"] as const) {
    expectNonNegativeInteger(page[key], `${label}.${key}`);
  }
  expectNumbers(page, ["total_cost_usd", "known_legacy_cost_usd", "known_cost_usd"], label);
  return page as unknown as LlmLogPage;
}

/** Pre-scan estimate from team-scoped, configured-price history (LLM-COST-03). */
export function useCostEstimate(): UseMutationResult<CostEstimate, Error, CostEstimateRequest> {
  return useMutation<CostEstimate, Error, CostEstimateRequest>({
    mutationFn: async (request) => parseCostEstimate(await apiFetch<unknown>("/cost/estimate", {
      method: "POST",
      body: JSON.stringify(request),
    })),
  });
}

/** Human-equivalent estimate for a completed run (LLM-COST-05). */
export function useHumanCostEstimate(): UseMutationResult<HumanEstimate, Error, HumanEstimateRequest> {
  const qc = useQueryClient();
  return useMutation<HumanEstimate, Error, HumanEstimateRequest>({
    mutationFn: async (request) => parseHumanEstimate(await apiFetch<unknown>("/cost/estimate-human", {
      method: "POST",
      body: JSON.stringify(request),
    })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["cost", "roi"] });
      void qc.invalidateQueries({ queryKey: ["cost", "history"] });
      void qc.invalidateQueries({ queryKey: ["cost", "run"] });
    },
  });
}

/** Monthly spend history with per-model breakdown (LLM-COST-04). */
export function useCostHistory(months: number): UseQueryResult<CostHistory> {
  return useQuery<CostHistory>({
    queryKey: ["cost", "history", months],
    queryFn: async () => parseCostHistory(await apiFetch<unknown>(`/cost/history?months=${months}`)),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
}

/** LLM cost vs human-equivalent cost (LLM-COST-05). */
export function useCostRoi(months: number): UseQueryResult<CostRoi> {
  return useQuery<CostRoi>({
    queryKey: ["cost", "roi", months],
    queryFn: async () => parseCostRoi(await apiFetch<unknown>(`/cost/roi?months=${months}`)),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
}

/** Per-model breakdown for one run; only fires when a run is selected. */
export function useRunBreakdown(runId: string | null): UseQueryResult<CostBreakdown> {
  return useQuery<CostBreakdown>({
    queryKey: ["cost", "run", runId],
    queryFn: async () => parseCostBreakdown(await apiFetch<unknown>(`/cost/runs/${encodeURIComponent(runId ?? "")}`)),
    enabled: runId != null && runId !== "",
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
}

/** Build the /admin/llm-log query string from a typed query. */
export function llmLogPath(q: LlmLogQuery): string {
  const p = new URLSearchParams();
  if (q.limit != null) p.set("limit", String(q.limit));
  if (q.offset != null) p.set("offset", String(q.offset));
  for (const m of q.model ?? []) if (m) p.append("model", m);
  for (const t of q.task_type ?? []) if (t) p.append("task_type", t);
  for (const s of q.status ?? []) if (s) p.append("status", s);
  if (q.user_id) p.set("user_id", q.user_id);
  if (q.timestamp_since) p.set("timestamp_since", q.timestamp_since);
  if (q.timestamp_until) p.set("timestamp_until", q.timestamp_until);
  if (q.cost_usd_min) p.set("cost_usd_min", q.cost_usd_min);
  if (q.cost_usd_max) p.set("cost_usd_max", q.cost_usd_max);
  if (q.search) p.set("search", q.search);
  return `/admin/llm-log?${p.toString()}`;
}

/** Paginated LLM interaction log (require_role admin). */
export function useLlmLog(q: LlmLogQuery): UseQueryResult<LlmLogPage> {
  return useQuery<LlmLogPage>({
    queryKey: ["llm-log", q],
    queryFn: async () => parseLlmLog(await apiFetch<unknown>(llmLogPath(q))),
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });
}

/** Cost-family platform config rows (single page; the platform namespace is
 *  well under the 250 cap, same honest single-fetch the sandbox editor uses). */
export function useCostConfig(): UseQueryResult<CostConfigRow[]> {
  return useQuery<CostConfigRow[]>({
    queryKey: ["cost", "config"],
    queryFn: async () => {
      const env = expectRecord(
        await apiFetch<unknown>("/config/platform?page=1&page_size=250"),
        "GET /config/platform",
      );
      const items = expectRecordArray<CostConfigRow>(env.items, "GET /config/platform.items");
      return items.filter((row) => COST_CONFIG_PREFIXES.some((p) => row.key.startsWith(p)));
    },
    staleTime: 10_000,
    refetchOnWindowFocus: false,
  });
}

/** Write one platform config key; invalidates the cost-config read. */
export function useUpdateCostConfig(): UseMutationResult<
  CostConfigRow,
  Error,
  { key: string; value: string; value_type: CostConfigRow["value_type"] }
> {
  const qc = useQueryClient();
  return useMutation<CostConfigRow, Error, { key: string; value: string; value_type: CostConfigRow["value_type"] }>({
    mutationFn: ({ key, value, value_type }) =>
      apiFetch<CostConfigRow>(`/config/platform/${encodeURIComponent(key)}`, {
        method: "PUT",
        body: JSON.stringify({ value, value_type }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["cost", "config"] });
    },
  });
}
