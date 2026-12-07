// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LlmLogEntry } from "../../../api/cost";
import CostDetail from "./CostDetail";
import { EMPTY_DETAIL_FILTERS } from "./kit";

const states = vi.hoisted(() => ({
  discovery: { current: {} as Record<string, unknown> },
  log: { current: {} as Record<string, unknown> },
  breakdown: { current: {} as Record<string, unknown> },
}));

vi.mock("../../../api/cost", () => ({
  useLlmLog: (query: { limit?: number }) => query.limit === 200 ? states.discovery.current : states.log.current,
  useRunBreakdown: () => states.breakdown.current,
}));

const entry: LlmLogEntry = {
  id: "call-1",
  timestamp: "2026-12-03T00:00:00Z",
  model: "model-1",
  task_type: "vr.research",
  input_tokens: 10,
  output_tokens: 20,
  cost_usd: 0.25,
  duration_ms: 100,
  status: "ok",
  run_id: "run-1234567890",
  user_id: "user-1",
  team_id: null,
  prompt_preview: null,
  response_preview: null,
};

beforeEach(() => {
  const page = { items: [entry], total: 1, limit: 50, offset: 0, total_cost_usd: 0.25 };
  states.discovery.current = { data: { ...page, limit: 200 }, isPending: false, isError: false, error: null, refetch: vi.fn() };
  states.log.current = { data: page, isPending: false, isError: false, error: null, refetch: vi.fn() };
  states.breakdown.current = {
    data: {
      run_id: entry.run_id,
      total_cost_usd: 0.25,
      total_tokens: 30,
      models: [],
      cache_hit_rate: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
    },
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  };
});

afterEach(cleanup);

function renderDetail() {
  return render(<CostDetail filters={EMPTY_DETAIL_FILTERS} onFilters={vi.fn()} />);
}

describe("CostDetail Carbon interaction table", () => {
  it("preserves row activation without button roles and aligns cost numerically", () => {
    renderDetail();
    const region = screen.getByRole("region", { name: "LLM interaction log" });
    const row = screen.getByText("model-1").closest("tr");
    expect(region.tabIndex).toBe(0);
    expect(region.querySelector("table")?.classList.contains("cds--data-table")).toBe(true);
    expect(row?.getAttribute("role")).not.toBe("button");
    expect(row?.getAttribute("aria-pressed")).toBeNull();
    expect(row?.tabIndex).toBe(0);
    expect(row?.getAttribute("aria-selected")).toBe("false");
    if (!row) throw new Error("cost row not rendered");

    fireEvent.keyDown(row, { key: "Enter" });
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText(/run run-1234/)).toBeTruthy();
    fireEvent.keyDown(row, { key: " " });
    expect(row.getAttribute("aria-selected")).toBe("true");

    const costHeader = screen.getByRole("columnheader", { name: "Cost" });
    const costCell = within(row).getByText("$0.2500").closest("td");
    expect(costHeader.style.textAlign).toBe("right");
    expect(costCell?.style.textAlign).toBe("right");
  });

  it("separates pending, request error, and empty states and retries the log query", () => {
    states.log.current = { data: undefined, isPending: true, isError: false, error: null, refetch: vi.fn() };
    const view = renderDetail();
    expect(screen.getByText("Loading interaction log…")).toBeTruthy();
    expect(screen.queryByText("No LLM calls match these filters")).toBeNull();

    const refetch = vi.fn();
    states.log.current = { data: undefined, isPending: false, isError: true, error: new Error("offline"), refetch };
    view.rerender(<CostDetail filters={EMPTY_DETAIL_FILTERS} onFilters={vi.fn()} />);
    expect(screen.getByText("Could not load the interaction log")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledOnce();

    states.log.current = {
      data: { items: [], total: 0, limit: 50, offset: 0, total_cost_usd: 0 },
      isPending: false,
      isError: false,
      error: null,
      refetch,
    };
    view.rerender(<CostDetail filters={EMPTY_DETAIL_FILTERS} onFilters={vi.fn()} />);
    expect(screen.getByText("No LLM calls match these filters")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "LLM interaction log" })).toBeNull();
  });
});
