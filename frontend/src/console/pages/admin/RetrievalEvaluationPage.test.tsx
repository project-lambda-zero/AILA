// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import RetrievalEvaluationPage from "./RetrievalEvaluationPage";

const { benchmark, run, benchmarkFilters, runFilters } = vi.hoisted(() => ({
  benchmark: {
    id: "bench-1",
    key: "security-docs",
    name: "Security documentation retrieval",
    k: 10,
    case_count: 24,
    created_by: "operator",
    created_at: "2026-12-24T09:00:00Z",
  },
  run: {
    id: "run-1",
    key: "nightly-sweep",
    benchmark_id: "bench-1",
    candidate_label: "hybrid-rerank-v3",
    baseline_label: "vector-v2",
    verdict: "fail",
    actor: "scheduler",
    created_at: "2026-12-25T09:00:00Z",
    report: {
      candidate: { recall_at_k: 0.75, mrr: 0.5 },
      baseline: { recall_at_k: 0.9 },
      regression_tolerance: 0.02,
      failing_cases: ["case-log4j"],
    },
  },
  benchmarkFilters: [] as Record<string, unknown>[],
  runFilters: [] as Record<string, unknown>[],
}));

vi.mock("../../../api/platformAdmin", () => ({
  useRetrievalBenchmarks: (filters: Record<string, unknown>) => {
    benchmarkFilters.push(filters);
    return {
      data: { items: [benchmark], total: 1, offset: 0, limit: 50 },
      isLoading: false,
      isFetching: false,
      error: null,
    };
  },
  useRetrievalRuns: (filters: Record<string, unknown>) => {
    runFilters.push(filters);
    return {
      data: { items: [run], total: 1, offset: 0, limit: 50 },
      isLoading: false,
      isFetching: false,
      error: null,
    };
  },
}));

beforeEach(() => {
  benchmarkFilters.length = 0;
  runFilters.length = 0;
});
afterEach(cleanup);

function renderPage(): void {
  render(
    <RetrievalEvaluationPage
      windowId="admin-retrieval-evaluation"
      title="Retrieval evaluation"
      section={null}
      onNavigate={vi.fn()}
      onBack={vi.fn()}
      onMinimize={vi.fn()}
    />,
  );
}

describe("RetrievalEvaluationPage", () => {
  it("shows retrieval-specific benchmarks, verdicts, and the full report drilldown", async () => {
    renderPage();

    expect(screen.getByText("Security documentation retrieval")).toBeTruthy();
    expect(screen.getByText("24")).toBeTruthy();
    expect(screen.getByText("hybrid-rerank-v3")).toBeTruthy();
    expect(screen.getAllByText("fail").length).toBeGreaterThan(0);
    expect(screen.getByText(/Prompt and agent benchmark runs remain in Eval benchmarks/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Open report for hybrid-rerank-v3" }));

    expect(await screen.findByText("Retrieval report · hybrid-rerank-v3")).toBeTruthy();
    expect(screen.getByText("0.75")).toBeTruthy();
    expect(screen.getByText("0.9")).toBeTruthy();
    expect(screen.getByText("case-log4j")).toBeTruthy();
    expect(screen.getByText(/regression tolerance/i)).toBeTruthy();
  });

  it("filters runs from a benchmark row and applies explicit run filters", async () => {
    renderPage();

    fireEvent.click(screen.getByRole("button", { name: "View runs for Security documentation retrieval" }));
    await waitFor(() => expect(runFilters.at(-1)).toMatchObject({ benchmarkId: "bench-1", offset: 0 }));

    fireEvent.change(screen.getByPlaceholderText("all run keys"), { target: { value: " nightly " } });
    fireEvent.change(screen.getByDisplayValue("all verdicts"), { target: { value: "pass" } });
    fireEvent.click(screen.getByRole("button", { name: "filter runs" }));

    await waitFor(() => {
      expect(runFilters.at(-1)).toMatchObject({
        key: "nightly",
        benchmarkId: "bench-1",
        verdict: "pass",
        offset: 0,
        limit: 50,
      });
    });
  });
});
