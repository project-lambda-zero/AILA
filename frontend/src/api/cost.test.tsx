// @vitest-environment jsdom

import { QueryClient, QueryClientProvider, type UseMutationResult, type UseQueryResult } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useCostEstimate, useCostHistory, useCostRoi, useHumanCostEstimate, useLlmLog, useRunBreakdown } from "./cost";

const clients: QueryClient[] = [];

function query<T>(data: unknown, hook: () => UseQueryResult<T>) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data, error: null, meta: {} })));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(hook, { wrapper });
}

function mutation<TData, TVariables>(data: unknown, hook: () => UseMutationResult<TData, Error, TVariables>) {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ data, error: null, meta: {} }));
  vi.stubGlobal("fetch", fetchMock);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { ...renderHook(hook, { wrapper }), fetchMock };
}

const model = {
  model_id: "model-a",
  prompt_tokens: 100,
  completion_tokens: 50,
  total_tokens: 150,
  cost_usd: 0.25,
  known_legacy_cost_usd: 0,
  known_cost_usd: 0.25,
  call_count: 2,
};

const history = {
  months: [{
    year_month: "2026-12",
    total_cost_usd: 0.25,
    known_legacy_cost_usd: 0,
    known_cost_usd: 0.25,
    total_tokens: 150,
    models: [model],
  }],
  grand_total_usd: 0.25,
  known_legacy_cost_usd: 0,
  known_cost_usd: 0.25,
  unpriced_count: 1,
  unknown_pricing_count: 0,
};

const roi = {
  period_start: "2026-07-01",
  period_end: "2026-12-31",
  llm_cost_usd: 10,
  known_legacy_cost_usd: 0,
  known_cost_usd: 10,
  human_equivalent_cost_usd: 100,
  human_equivalent_hours: 2,
  roi_percentage: 900,
  run_count: 2,
  unpriced_count: 0,
  unknown_pricing_count: 0,
};

const breakdown = {
  run_id: "run-1",
  total_cost_usd: 0.25,
  known_legacy_cost_usd: 0,
  known_cost_usd: 0.25,
  total_tokens: 150,
  models: [model],
  unpriced_count: 0,
  unknown_pricing_count: 0,
  cache_hit_rate: 0.5,
  cache_read_tokens: 10,
  cache_write_tokens: 20,
};

const llmPage = {
  items: [{
    id: "call-1",
    timestamp: "2026-12-25T00:00:00Z",
    model: "model-a",
    task_type: "vr.research",
    input_tokens: 100,
    output_tokens: 50,
    cost_usd: 0.25,
    pricing_status: "configured",
    duration_ms: 20,
    status: "ok",
    run_id: "run-1",
    user_id: "operator",
    team_id: null,
    prompt_preview: null,
    response_preview: null,
  }],
  total: 1,
  limit: 50,
  offset: 0,
  total_cost_usd: 0.25,
  known_legacy_cost_usd: 0,
  known_cost_usd: 0.25,
  unpriced_count: 0,
  unknown_pricing_count: 0,
};

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

describe("cost reporting response validation", () => {
  it("rejects malformed history arrays instead of showing an empty spend chart", async () => {
    const { result } = query({ ...history, months: {} }, () => useCostHistory(6));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toContain("GET /cost/history.months: expected a JSON array");
  });

  it("accepts valid monthly history and per-model cost rows", async () => {
    const { result } = query(history, () => useCostHistory(6));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(history);
  });

  it("rejects non-numeric ROI spend and invalid ROI counts", async () => {
    const invalidSpend = query({ ...roi, llm_cost_usd: "10" }, () => useCostRoi(6));
    await waitFor(() => expect(invalidSpend.result.current.isError).toBe(true));
    expect(invalidSpend.result.current.error?.message).toContain("GET /cost/roi.llm_cost_usd: expected a finite number");

    const invalidCount = query({ ...roi, run_count: -1 }, () => useCostRoi(7));
    await waitFor(() => expect(invalidCount.result.current.isError).toBe(true));
    expect(invalidCount.result.current.error?.message).toContain("GET /cost/roi.run_count: expected a non-negative integer");
  });

  it("accepts a valid ROI response", async () => {
    const { result } = query(roi, () => useCostRoi(6));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(roi);
  });

  it("rejects malformed run model rows instead of dropping the breakdown", async () => {
    const { result } = query({ ...breakdown, models: [null] }, () => useRunBreakdown("run-1"));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toContain("GET /cost/runs/{run_id}.models[0]: expected a JSON object");
  });

  it("accepts a valid run breakdown", async () => {
    const { result } = query(breakdown, () => useRunBreakdown("run-1"));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(breakdown);
  });

  it.each<[unknown, string]>([
    [{ ...llmPage, total_cost_usd: undefined }, "GET /admin/llm-log.total_cost_usd: expected a finite number"],
    [{ ...llmPage, offset: -1 }, "GET /admin/llm-log.offset: expected a non-negative integer"],
    [{ ...llmPage, items: [null] }, "GET /admin/llm-log.items[0]: expected a JSON object"],
  ])("rejects malformed interaction-log totals, pagination, and rows", async (data, message) => {
    const { result } = query(data, () => useLlmLog({ limit: 50 }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toContain(message);
    expect(result.current.data).toBeUndefined();
  });

  it("accepts a valid interaction-log page without losing its totals", async () => {
    const { result } = query(llmPage, () => useLlmLog({ limit: 50 }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(llmPage);
  });
});

describe("cost estimate mutations", () => {
  it("posts the exact machine request and accepts its complete response", async () => {
    const data = {
      estimated_cost_usd: 12.5,
      confidence: "historical",
      breakdown: [
        { task_type: "vulnerability.scan", avg_cost_usd: 1.25, sample_count: 8 },
        { task_type: "vr.research", avg_cost_usd: 0.5, sample_count: 4 },
      ],
    };
    const request = { target_count: 4, task_types: ["vulnerability.scan", "vr.research"] };
    const { result, fetchMock } = mutation(data, useCostEstimate);
    await act(async () => { await result.current.mutateAsync(request); });
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual(request);
    await waitFor(() => expect(result.current.data).toEqual(data));
  });

  it("posts the exact human request and accepts its complete response", async () => {
    const data = {
      estimated_hours: 18.5,
      human_cost_usd: 2775,
      confidence: "medium",
      reasoning: "Triaging 12 findings across 4 targets dominates the manual effort.",
    };
    const request = {
      run_id: "run-123",
      target_count: 4,
      finding_count: 12,
      task_types_performed: ["vulnerability.scan", "vr.research"],
      scan_duration_minutes: 42.5,
    };
    const { result, fetchMock } = mutation(data, useHumanCostEstimate);
    await act(async () => { await result.current.mutateAsync(request); });
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual(request);
    await waitFor(() => expect(result.current.data).toEqual(data));
  });

  it("rejects malformed estimate breakdown rows", async () => {
    const { result } = mutation({ estimated_cost_usd: 1, confidence: "historical", breakdown: [null] }, useCostEstimate);
    await act(async () => {
      await expect(result.current.mutateAsync({ target_count: 1, task_types: ["vr.research"] }))
        .rejects.toThrow("POST /cost/estimate.breakdown[0]: expected a JSON object");
    });
    expect(result.current.data).toBeUndefined();
  });

  it("rejects a malformed human cost instead of inventing a dollar amount", async () => {
    const { result } = mutation({ estimated_hours: 2, confidence: "high", reasoning: "Two hours of review." }, useHumanCostEstimate);
    await act(async () => {
      await expect(result.current.mutateAsync({
        run_id: "run-123",
        target_count: 1,
        finding_count: 1,
        task_types_performed: ["vr.research"],
        scan_duration_minutes: 10,
      })).rejects.toThrow("POST /cost/estimate-human.human_cost_usd: expected a finite number");
    });
    expect(result.current.data).toBeUndefined();
  });
});
