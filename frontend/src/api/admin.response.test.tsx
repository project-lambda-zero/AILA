// @vitest-environment jsdom

import { QueryClient, QueryClientProvider, type UseQueryResult } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  useEvalRuns,
  useEvalSuiteRuns,
  useLifecycleTransitions,
  usePromptAliases,
  usePromptVersions,
  useVersionMetrics,
} from "./admin";

const clients: QueryClient[] = [];

function envelope(data: unknown): Response {
  return Response.json({ data, error: null, meta: {} });
}

function query<T>(hook: () => UseQueryResult<T>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(hook, { wrapper });
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

describe("lifecycle response validation", () => {
  it("rejects a malformed transition list instead of exposing it as rows", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => envelope({ transitions: [] })));
    const { result } = query(() => useLifecycleTransitions("vr.researcher.system"));

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toContain("GET /admin/lifecycle/transitions: expected a JSON array");
    expect(result.current.data).toBeUndefined();
  });

  it("accepts the version-metrics envelope and preserves its numeric totals", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => envelope({
      key: "vr.researcher.system",
      rows: [{
        key: "vr.researcher.system",
        version: "v2",
        latest_stage: "production",
        eval_verdict: "pass",
        eval_run_id: "eval-1",
        eval_created_at: "2026-12-25T00:00:00Z",
        approver_count: 2,
        evaluated_count: 1,
        quorum_accept_rate: 1,
        cost_usd_total: 0.125,
        cost_call_count: 4,
        drift_status: "stable",
        drift_last_recorded: null,
      }],
    })));
    const { result } = query(() => useVersionMetrics("vr.researcher.system"));

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.[0]).toMatchObject({ version: "v2", cost_usd_total: 0.125, cost_call_count: 4 });
  });
});

describe("eval benchmark response validation", () => {
  it("rejects a malformed run list with a named error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => envelope({ runs: [] })));
    const { result } = query(() => useEvalRuns("vr.researcher.system"));

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toContain("GET /admin/eval/runs: expected a JSON array");
  });

  it("accepts scored runs with their report object", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => envelope([{
      id: "run-1",
      key: "vr.researcher.system",
      candidate_version: "v2",
      baseline_version: "v1",
      benchmark_id: "bench-1",
      verdict: "pass",
      actor: "operator",
      created_at: "2026-12-25T00:00:00Z",
      report: { score: 1 },
    }])));
    const { result } = query(() => useEvalRuns("vr.researcher.system"));

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.[0].report).toEqual({ score: 1 });
  });
});

describe("prompt alias response validation", () => {
  it("rejects a malformed alias list instead of iterating an object", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => envelope({ aliases: [] })));
    const { result } = query(() => usePromptAliases("vr.researcher.system"));

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toContain("GET /admin/prompts/aliases: expected a JSON array");
  });

  it("accepts registered versions for the alias deployment controls", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => envelope([{
      key: "vr.researcher.system",
      version: "v2",
      content_hash: "abcdef123456",
      author: "operator",
      notes: "candidate",
      created_at: "2026-12-25T00:00:00Z",
    }])));
    const { result } = query(() => usePromptVersions("vr.researcher.system"));

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.map((row) => row.version)).toEqual(["v2"]);
  });
});

describe("eval suite response validation", () => {
  it("rejects malformed per-task results before the detail grid maps them", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => envelope([{
      id: "run-1",
      suite: "cybench",
      status: "completed",
      solved_count: 0,
      total_count: 0,
      total_cost_usd: 0,
      created_at: null,
      finished_at: null,
      results: {},
    }])));
    const { result } = query(() => useEvalSuiteRuns());

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toContain("GET /vr/eval-suites/runs[0].results: expected a JSON array");
  });

  it("accepts runs and their valid empty task list", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => envelope([{
      id: "run-1",
      suite: "cybench",
      status: "running",
      solved_count: 0,
      total_count: 2,
      total_cost_usd: 0.25,
      created_at: "2026-12-25T00:00:00Z",
      finished_at: null,
      results: [],
    }])));
    const { result } = query(() => useEvalSuiteRuns());

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toHaveLength(1);
    expect(result.current.data?.[0].total_cost_usd).toBe(0.25);
  });
});
