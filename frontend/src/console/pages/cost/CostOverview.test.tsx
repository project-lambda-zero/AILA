// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import CostOverview from "./CostOverview";

const states = vi.hoisted(() => ({
  history: { current: {} as Record<string, unknown> },
  roi: { current: {} as Record<string, unknown> },
  log: { current: {} as Record<string, unknown> },
}));

vi.mock("../../../api/cost", () => ({
  useCostHistory: () => states.history.current,
  useCostRoi: () => states.roi.current,
  useLlmLog: () => states.log.current,
}));

const historyData = {
  grand_total_usd: 1.25,
  known_legacy_cost_usd: 0,
  known_cost_usd: 1.25,
  unpriced_count: 0,
  unknown_pricing_count: 0,
  months: [{
    year_month: "2026-12",
    total_cost_usd: 1.25,
    known_legacy_cost_usd: 0,
    known_cost_usd: 1.25,
    total_tokens: 100,
    models: [{ model_id: "model-1", prompt_tokens: 50, completion_tokens: 50, total_tokens: 100, cost_usd: 1.25, known_legacy_cost_usd: 0, known_cost_usd: 1.25, call_count: 1 }],
  }],
};

const roiData = {
  period_start: "2026-12-01",
  period_end: "2026-12-16",
  llm_cost_usd: 1.25,
  known_legacy_cost_usd: 0,
  known_cost_usd: 1.25,
  human_equivalent_cost_usd: 10,
  human_equivalent_hours: 2,
  roi_percentage: 700,
  run_count: 1,
  unpriced_count: 0,
  unknown_pricing_count: 0,
};

const logData = {
  items: [{ id: "call-1", timestamp: "2026-12-16T00:00:00Z", model: "model-1", task_type: "vr.research", cost_usd: 1.25, pricing_status: "configured" }],
  total: 1,
  limit: 200,
  offset: 0,
  total_cost_usd: 1.25,
  known_legacy_cost_usd: 0,
  known_cost_usd: 1.25,
  unpriced_count: 0,
  unknown_pricing_count: 0,
};

beforeEach(() => {
  states.history.current = { data: historyData, isLoading: false, isError: false, isFetching: false, error: null, refetch: vi.fn() };
  states.roi.current = { data: roiData, isLoading: false, isError: false, isFetching: false, error: null, refetch: vi.fn() };
  states.log.current = { data: logData, isLoading: false, isError: false, isFetching: false, error: null, refetch: vi.fn() };
});

afterEach(cleanup);

function renderOverview() {
  return render(<CostOverview dim={null} onDim={vi.fn()} />);
}

describe("CostOverview request states", () => {
  it("keeps pending and successful empty aggregates distinct", () => {
    states.history.current = { data: undefined, isLoading: true, isError: false, isFetching: true, error: null, refetch: vi.fn() };
    states.roi.current = { data: undefined, isLoading: true, isError: false, isFetching: true, error: null, refetch: vi.fn() };
    states.log.current = { data: undefined, isLoading: true, isError: false, isFetching: true, error: null, refetch: vi.fn() };
    const view = renderOverview();
    expect(screen.getByText("loading cost history…")).toBeTruthy();
    expect(screen.getByText("loading roi…")).toBeTruthy();
    expect(screen.queryByText("no spend recorded in this window")).toBeNull();

    states.history.current = { data: { months: [], grand_total_usd: 0, known_legacy_cost_usd: 0, known_cost_usd: 0, unpriced_count: 0, unknown_pricing_count: 0 }, isLoading: false, isError: false, isFetching: false, error: null, refetch: vi.fn() };
    states.roi.current = { data: undefined, isLoading: false, isError: false, isFetching: false, error: null, refetch: vi.fn() };
    states.log.current = { data: { items: [], total: 0, limit: 200, offset: 0, total_cost_usd: 0, known_legacy_cost_usd: 0, known_cost_usd: 0, unpriced_count: 0, unknown_pricing_count: 0 }, isLoading: false, isError: false, isFetching: false, error: null, refetch: vi.fn() };
    view.rerender(<CostOverview dim={null} onDim={vi.fn()} />);
    expect(screen.getByText("no spend recorded in this window")).toBeTruthy();
    expect(screen.getByText("no roi data")).toBeTruthy();
    expect(screen.getByText("no model activity")).toBeTruthy();
    expect(screen.getAllByText("no recent calls")).toHaveLength(2);
  });

  it("shows request details and retries every failed cost feed", () => {
    const historyRefetch = vi.fn();
    const roiRefetch = vi.fn();
    const logRefetch = vi.fn();
    states.history.current = { data: undefined, isLoading: false, isError: true, isFetching: false, error: new Error("history offline"), refetch: historyRefetch };
    states.roi.current = { data: undefined, isLoading: false, isError: true, isFetching: false, error: new Error("roi offline"), refetch: roiRefetch };
    states.log.current = { data: undefined, isLoading: false, isError: true, isFetching: false, error: new Error("log offline"), refetch: logRefetch };
    renderOverview();

    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(5);
    expect(alerts.map((alert) => alert.textContent).join(" ")).toContain("history offline");
    expect(alerts.map((alert) => alert.textContent).join(" ")).toContain("roi offline");
    expect(alerts.map((alert) => alert.textContent).join(" ")).toContain("log offline");
    expect(screen.queryByText("no spend recorded in this window")).toBeNull();
    expect(screen.queryByText("no recent calls")).toBeNull();

    for (const retry of screen.getAllByRole("button", { name: "Retry" })) fireEvent.click(retry);
    expect(historyRefetch).toHaveBeenCalledTimes(2);
    expect(roiRefetch).toHaveBeenCalledOnce();
    expect(logRefetch).toHaveBeenCalledTimes(2);
  });

  it("renders populated history, ROI, and breakdowns", () => {
    renderOverview();
    expect(screen.getByRole("img", { name: "spend over time" })).toBeTruthy();
    expect(screen.getAllByText("$1.25")).toHaveLength(2);
    expect(screen.getAllByText("model-1").length).toBeGreaterThan(0);
    expect(screen.getByText("vr.research")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("renders positive legacy spend in the chart, model breakdown, and ROI", () => {
    const month = historyData.months[0];
    states.history.current = {
      data: {
        ...historyData,
        known_legacy_cost_usd: 0.75,
        known_cost_usd: 2,
        months: [{
          ...month,
          known_legacy_cost_usd: 0.75,
          known_cost_usd: 2,
          models: [
            ...month.models,
            {
              model_id: "legacy-model",
              prompt_tokens: 0,
              completion_tokens: 0,
              total_tokens: 0,
              cost_usd: 0,
              known_legacy_cost_usd: 0.75,
              known_cost_usd: 0.75,
              call_count: 0,
            },
          ],
        }],
      },
      isLoading: false,
      isError: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    };
    states.roi.current = {
      data: { ...roiData, known_legacy_cost_usd: 0.75, known_cost_usd: 2, roi_percentage: 80 },
      isLoading: false,
      isError: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    };
    renderOverview();

    expect(screen.getByRole("img", { name: "spend over time" }).querySelector("title")?.textContent).toBe("26-12: $2.00");
    expect(screen.getByText("$0.75 · 0 calls")).toBeTruthy();
    expect(screen.getByText("configured $1.25 + recorded legacy $0.75")).toBeTruthy();
    expect(screen.getByText("80.0%")).toBeTruthy();
  });

  it("excludes zero unpriced and unknown rows but retains configured zeroes", () => {
    const configured = logData.items[0];
    states.history.current = {
      data: { ...historyData, unpriced_count: 2 },
      isLoading: false,
      isError: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    };
    states.roi.current = {
      data: { ...roiData, unknown_pricing_count: 2 },
      isLoading: false,
      isError: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    };
    states.log.current = {
      data: {
        ...logData,
        items: [
          configured,
          { ...configured, id: "call-free", task_type: "free.research", cost_usd: 0 },
          { ...configured, id: "call-unpriced", task_type: "malware.analysis", cost_usd: null, pricing_status: "unpriced" },
          { ...configured, id: "call-unknown", task_type: "forensics.review", cost_usd: null, pricing_status: "unknown" },
        ],
        total: 4,
        total_cost_usd: 1.25,
        known_legacy_cost_usd: 0,
        known_cost_usd: 1.25,
        unpriced_count: 1,
        unknown_pricing_count: 1,
      },
      isLoading: false,
      isError: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    };
    const view = renderOverview();

    expect(screen.queryByText("malware.analysis")).toBeNull();
    expect(screen.queryByText("forensics.review")).toBeNull();
    expect(screen.getByText("free.research")).toBeTruthy();
    expect(screen.getAllByText("$0 · 1 call")).toHaveLength(2);
    expect(screen.getAllByText(/1 unpriced · 1 unknown pricing excluded from configured cost/)).toHaveLength(2);
    expect(screen.getAllByText(/2 unpriced excluded from configured cost/)).toHaveLength(2);
    expect(screen.getByText(/2 unknown pricing excluded from configured cost/)).toBeTruthy();

    view.rerender(
      <CostOverview
        dim={{ kind: "task_type", value: "vr.research", taskTypes: ["vr.research"] }}
        onDim={vi.fn()}
      />,
    );
    expect(screen.getAllByText(/1 unpriced · 1 unknown pricing excluded from configured cost/)).toHaveLength(3);
  });

  it("discloses a window with no recorded-cost rows", () => {
    const configured = logData.items[0];
    states.log.current = {
      data: {
        ...logData,
        items: [
          { ...configured, id: "call-unpriced", task_type: "malware.analysis", cost_usd: null, pricing_status: "unpriced" },
          { ...configured, id: "call-unknown", task_type: "forensics.review", cost_usd: null, pricing_status: "unknown" },
        ],
        total: 2,
        total_cost_usd: 0,
        known_legacy_cost_usd: 0,
        known_cost_usd: 0,
        unpriced_count: 1,
        unknown_pricing_count: 1,
      },
      isLoading: false,
      isError: false,
      isFetching: false,
      error: null,
      refetch: vi.fn(),
    };
    renderOverview();

    expect(screen.getAllByText(/no recorded-cost calls; 1 unpriced · 1 unknown pricing excluded from configured cost/)).toHaveLength(2);
    expect(screen.queryByText("malware.analysis")).toBeNull();
    expect(screen.queryByText("forensics.review")).toBeNull();
  });
});
