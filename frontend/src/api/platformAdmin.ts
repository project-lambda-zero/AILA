/** Typed god-tier operator APIs for auto-patch review, retrieval evaluation,
 * and bounded journal dead-letter replay. These routes are platform-wide and
 * intentionally separate from prompt/agent evaluation and task dead letters. */
import { useMutation, useQuery } from "@tanstack/react-query";

import { apiFetch, apiFetchEnvelope } from "./client";
import { expectNonNegativeInteger, expectRecord, expectRecordArray } from "./parse";

export interface PatchAttempt {
  id: string;
  investigation_id: string | null;
  outcome_id: string | null;
  module_id: string;
  team_id: string | null;
  finding_ref: string;
  synth_model: string;
  synth_task_type: string;
  synth_prompt_tokens: number;
  synth_completion_tokens: number;
  synth_cost_usd: number;
  patch_diff: string;
  patch_files: string[];
  verify_status: string;
  verify_backend: string;
  verify_exit_code: number | null;
  verify_stdout: string;
  verify_stderr: string;
  verify_duration_s: number;
  verify_reason: string;
  harness: Record<string, unknown>;
  total_cost_usd: number;
  created_at: string;
  updated_at: string;
}

export interface PatchAttemptPage {
  attempts: PatchAttempt[];
  count: number;
  limit: number;
  offset: number;
}

export interface PatchAttemptFilters {
  investigationId?: string;
  moduleId?: string;
  verifyStatus?: string;
  limit: number;
  offset: number;
}

function query(entries: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  return params.toString();
}

export function fetchPatchAttempts(filters: PatchAttemptFilters): Promise<PatchAttemptPage> {
  return apiFetch<PatchAttemptPage>(`/platform/patching/attempts?${query({
    investigation_id: filters.investigationId,
    module_id: filters.moduleId,
    verify_status: filters.verifyStatus,
    limit: filters.limit,
    offset: filters.offset,
  })}`);
}

export function usePatchAttempts(filters: PatchAttemptFilters) {
  return useQuery({
    queryKey: ["admin", "patch-attempts", filters],
    queryFn: () => fetchPatchAttempts(filters),
    retry: false,
  });
}

export function fetchPatchAttempt(attemptId: string): Promise<PatchAttempt> {
  return apiFetch<PatchAttempt>(`/platform/patching/attempts/${encodeURIComponent(attemptId)}`);
}

export function usePatchAttempt(attemptId: string | null) {
  return useQuery({
    queryKey: ["admin", "patch-attempts", "detail", attemptId],
    queryFn: () => fetchPatchAttempt(attemptId as string),
    enabled: attemptId !== null,
    retry: false,
  });
}

export interface RetrievalBenchmark {
  id: string;
  key: string;
  name: string;
  k: number;
  case_count: number;
  created_by: string;
  created_at: string;
}

export interface RetrievalRun {
  id: string;
  key: string;
  benchmark_id: string;
  candidate_label: string;
  baseline_label: string | null;
  verdict: string;
  actor: string;
  created_at: string;
  report: Record<string, unknown>;
}

export interface RetrievalList<T> {
  items: T[];
  total: number;
  offset: number;
  limit: number;
}

function retrievalList<T extends object>(value: unknown, label: string): RetrievalList<T> {
  const envelope = expectRecord(value, label);
  const meta = expectRecord(envelope.meta, `${label}.meta`);
  const limit = expectNonNegativeInteger(meta.limit, `${label}.meta.limit`);
  if (limit === 0) throw new Error(`${label}.meta.limit: expected a positive integer.`);
  return {
    items: expectRecordArray<T>(envelope.data, `${label}.data`),
    total: expectNonNegativeInteger(meta.total, `${label}.meta.total`),
    offset: expectNonNegativeInteger(meta.offset, `${label}.meta.offset`),
    limit,
  };
}

export interface RetrievalBenchmarkFilters {
  key?: string;
  limit: number;
  offset: number;
}

export interface RetrievalRunFilters {
  key?: string;
  benchmarkId?: string;
  verdict?: string;
  limit: number;
  offset: number;
}

export async function fetchRetrievalBenchmarks(
  filters: RetrievalBenchmarkFilters,
): Promise<RetrievalList<RetrievalBenchmark>> {
  const envelope = await apiFetchEnvelope<unknown>(
    `/platform/retrieval-eval/benchmarks?${query({
      key: filters.key,
      limit: filters.limit,
      offset: filters.offset,
    })}`,
  );
  const page = retrievalList<RetrievalBenchmark>(envelope, "GET /platform/retrieval-eval/benchmarks");
  page.items.forEach((benchmark, index) => {
    expectNonNegativeInteger(benchmark.k, `GET /platform/retrieval-eval/benchmarks.data[${index}].k`);
    expectNonNegativeInteger(benchmark.case_count, `GET /platform/retrieval-eval/benchmarks.data[${index}].case_count`);
  });
  return page;
}

export function useRetrievalBenchmarks(filters: RetrievalBenchmarkFilters) {
  return useQuery({
    queryKey: ["admin", "retrieval-eval", "benchmarks", filters],
    queryFn: () => fetchRetrievalBenchmarks(filters),
    retry: false,
  });
}

export async function fetchRetrievalRuns(
  filters: RetrievalRunFilters,
): Promise<RetrievalList<RetrievalRun>> {
  const envelope = await apiFetchEnvelope<unknown>(
    `/platform/retrieval-eval/runs?${query({
      key: filters.key,
      benchmark_id: filters.benchmarkId,
      verdict: filters.verdict,
      limit: filters.limit,
      offset: filters.offset,
    })}`,
  );
  const page = retrievalList<RetrievalRun>(envelope, "GET /platform/retrieval-eval/runs");
  page.items.forEach((run, index) => expectRecord(run.report, `GET /platform/retrieval-eval/runs.data[${index}].report`));
  return page;
}

export function useRetrievalRuns(filters: RetrievalRunFilters) {
  return useQuery({
    queryKey: ["admin", "retrieval-eval", "runs", filters],
    queryFn: () => fetchRetrievalRuns(filters),
    retry: false,
  });
}

export interface JournalReplayRequest {
  team_id: string | null;
  limit: number;
}

export interface JournalReplayEntry {
  deadletter_id: string;
  chain_id: string;
  team_id: string | null;
  replayed: boolean;
  journal_id: string | null;
  seq: number | null;
  error: string | null;
}

export interface JournalReplayResult {
  scanned: number;
  replayed: number;
  failed: number;
  entries: JournalReplayEntry[];
}

export function replayJournalDeadletters(body: JournalReplayRequest): Promise<JournalReplayResult> {
  return apiFetch<JournalReplayResult>("/admin/journal/deadletter/replay", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function useReplayJournalDeadletters() {
  return useMutation({ mutationFn: replayJournalDeadletters });
}
