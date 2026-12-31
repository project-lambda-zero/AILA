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
  queries: { current: [] as Array<{ limit?: number; offset?: number; timestamp_since?: string; timestamp_until?: string; model?: string[] }> },
}));

vi.mock("../../../api/cost", () => ({
  useLlmLog: (query: { limit?: number; offset?: number; timestamp_since?: string; timestamp_until?: string; model?: string[] }) => {
    states.queries.current.push(query);
    return query.limit === 200 ? states.discovery.current : states.log.current;
  },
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
  pricing_status: "configured",
  duration_ms: 100,
  status: "ok",
  run_id: "run-1234567890",
  user_id: "user-1",
  team_id: null,
  prompt_preview: null,
  response_preview: null,
};

beforeEach(() => {
  states.queries.current = [];
  const page = { items: [entry], total: 1, limit: 50, offset: 0, total_cost_usd: 0.25, known_legacy_cost_usd: 0, known_cost_usd: 0.25, unpriced_count: 0, unknown_pricing_count: 0 };
  states.discovery.current = { data: { ...page, limit: 200 }, isPending: false, isError: false, error: null, refetch: vi.fn() };
  states.log.current = { data: page, isPending: false, isError: false, error: null, refetch: vi.fn() };
  states.breakdown.current = {
    data: {
      run_id: entry.run_id,
      total_cost_usd: 0.25,
      known_legacy_cost_usd: 0,
      known_cost_usd: 0.25,
      total_tokens: 30,
      models: [],
      unpriced_count: 0,
      unknown_pricing_count: 0,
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

function renderDetail(filters = EMPTY_DETAIL_FILTERS, onFilters = vi.fn()) {
  return render(<CostDetail filters={filters} onFilters={onFilters} />);
}

describe("CostDetail accessible interaction table", () => {
  it("preserves keyboard row activation and selected state", () => {
    renderDetail();
    const region = screen.getByRole("region", { name: "LLM interaction log" });
    const row = screen.getByText("model-1").closest("tr");
    expect(region.tabIndex).toBe(0);
    expect(screen.getByRole("table", { name: "LLM interaction log" })).toBeTruthy();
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

    expect(screen.getByRole("columnheader", { name: "Cost" })).toBeTruthy();
    expect(within(row).getByText("$0.25").closest("td")).toBeTruthy();
  });

  it("renders unpriced work without displaying a zero-dollar cost", () => {
    const unpriced: LlmLogEntry = { ...entry, cost_usd: null, pricing_status: "unpriced" };
    const legacy: LlmLogEntry = {
      ...entry,
      id: "call-legacy",
      model: "model-legacy",
      cost_usd: null,
      pricing_status: "unknown",
    };
    states.log.current = {
      data: {
        items: [unpriced, legacy],
        total: 2,
        limit: 50,
        offset: 0,
        total_cost_usd: 0,
        known_legacy_cost_usd: 0,
        known_cost_usd: 0,
        unpriced_count: 1,
        unknown_pricing_count: 1,
      },
      isPending: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };
    renderDetail();
    const row = screen.getByText("model-1").closest("tr");
    if (!row) throw new Error("cost row not rendered");
    expect(within(row).getByText("Unpriced")).toBeTruthy();
    expect(within(row).queryByText("$0")).toBeNull();
    expect(within(row).queryByText("$0.0000")).toBeNull();
    expect(document.body.textContent).toContain("known $0 · configured $0 · 1 unpriced · 1 unknown pricing");
  });

  it("preserves positive unpriced and legacy rows in the known total", () => {
    const recordedUnpriced: LlmLogEntry = {
      ...entry,
      id: "call-recorded-unpriced",
      model: "model-recorded-unpriced",
      cost_usd: 0.5,
      pricing_status: "unpriced",
    };
    const recordedLegacy: LlmLogEntry = {
      ...entry,
      id: "call-recorded-legacy",
      model: "model-recorded-legacy",
      cost_usd: 0.75,
      pricing_status: "unknown",
    };
    states.log.current = {
      data: {
        items: [recordedUnpriced, recordedLegacy],
        total: 2,
        limit: 50,
        offset: 0,
        total_cost_usd: 0,
        known_legacy_cost_usd: 1.25,
        known_cost_usd: 1.25,
        unpriced_count: 1,
        unknown_pricing_count: 1,
      },
      isPending: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };
    renderDetail();

    const unpricedRow = screen.getByText("model-recorded-unpriced").closest("tr");
    const legacyRow = screen.getByText("model-recorded-legacy").closest("tr");
    if (!unpricedRow || !legacyRow) throw new Error("recorded cost rows not rendered");
    expect(within(unpricedRow).getByText("$0.5")).toBeTruthy();
    expect(within(legacyRow).getByText("$0.75")).toBeTruthy();
    expect(document.body.textContent).toContain(
      "known $1.25 · configured $0 · recorded legacy $1.25 · 1 unpriced · 1 unknown pricing",
    );
  });

  it("preserves a configured zero total as a real zero", () => {
    const freeCall: LlmLogEntry = { ...entry, cost_usd: 0, pricing_status: "configured" };
    states.log.current = {
      data: {
        items: [freeCall],
        total: 1,
        limit: 50,
        offset: 0,
        total_cost_usd: 0,
        known_legacy_cost_usd: 0,
        known_cost_usd: 0,
        unpriced_count: 0,
        unknown_pricing_count: 0,
      },
      isPending: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };
    renderDetail();
    const row = screen.getByText("model-1").closest("tr");
    if (!row) throw new Error("cost row not rendered");
    expect(within(row).getByText("$0")).toBeTruthy();
    expect(document.body.textContent).toContain("known $0 · configured $0");
    expect(document.body.textContent).not.toContain("unpriced ·");
    expect(document.body.textContent).not.toContain("unknown pricing");
  });

  it("discloses run exclusions and preserves zero and positive legacy models", () => {
    states.breakdown.current = {
      data: {
        run_id: entry.run_id,
        total_cost_usd: 0,
        known_legacy_cost_usd: 50,
        known_cost_usd: 50,
        total_tokens: 15,
        models: [{
          model_id: "configured-free-run",
          prompt_tokens: 10,
          completion_tokens: 5,
          total_tokens: 15,
          cost_usd: 0,
          known_legacy_cost_usd: 0,
          known_cost_usd: 0,
          call_count: 1,
        }, {
          model_id: "recorded-legacy-run",
          prompt_tokens: 0,
          completion_tokens: 0,
          total_tokens: 0,
          cost_usd: 0,
          known_legacy_cost_usd: 50,
          known_cost_usd: 50,
          call_count: 0,
        }],
        unpriced_count: 1,
        unknown_pricing_count: 1,
        cache_hit_rate: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
      },
      isPending: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };
    renderDetail();
    const row = screen.getByText("model-1").closest("tr");
    if (!row) throw new Error("cost row not rendered");
    fireEvent.click(row);

    expect(screen.getByText("known cost")).toBeTruthy();
    expect(screen.getByText("configured cost")).toBeTruthy();
    expect(screen.getByText("recorded legacy")).toBeTruthy();
    expect(screen.getByText("1 unpriced · 1 unknown pricing")).toBeTruthy();
    const modelRow = screen.getByText("configured-free-run").parentElement;
    if (!modelRow) throw new Error("configured model row not rendered");
    expect(within(modelRow).getByText("$0")).toBeTruthy();
    expect(within(modelRow).getByText("1 configured call")).toBeTruthy();
    const legacyRow = screen.getByText("recorded-legacy-run").parentElement;
    if (!legacyRow) throw new Error("legacy model row not rendered");
    expect(within(legacyRow).getByText("$50.00")).toBeTruthy();
    expect(within(legacyRow).getByText("0 configured calls")).toBeTruthy();
    expect(within(legacyRow).getByText("configured $0 + recorded legacy $50.00")).toBeTruthy();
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
      data: { items: [], total: 0, limit: 50, offset: 0, total_cost_usd: 0, known_legacy_cost_usd: 0, known_cost_usd: 0, unpriced_count: 0, unknown_pricing_count: 0 },
      isPending: false,
      isError: false,
      error: null,
      refetch,
    };
    view.rerender(<CostDetail filters={EMPTY_DETAIL_FILTERS} onFilters={vi.fn()} />);
    expect(screen.getByText("No LLM calls match these filters")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "LLM interaction log" })).toBeNull();
  });

  it("paginates through the server-side log with previous-page guards", () => {
    const data = states.log.current.data as Record<string, unknown>;
    states.log.current = { ...states.log.current, data: { ...data, total: 120 } };
    renderDetail();
    fireEvent.click(screen.getByRole("button", { name: "Go to previous page" }));
    expect(states.queries.current.filter((query) => query.limit === 50).at(-1)?.offset).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "Go to next page" }));
    expect(states.queries.current.filter((query) => query.limit === 50).at(-1)?.offset).toBe(50);
    expect(screen.getByRole("button", { name: "Page 2" }).getAttribute("aria-current")).toBe("page");
  });

  it("serializes selected local dates as an explicit half-open UTC interval", () => {
    renderDetail({ ...EMPTY_DETAIL_FILTERS, since: "2026-12-03", until: "2026-12-03", model: "claude-*" });
    const query = states.queries.current.find((item) => item.limit === 50);
    expect(query?.timestamp_since).toBe(new Date(2026, 11, 3).toISOString());
    expect(query?.timestamp_until).toBe(new Date(2026, 11, 4).toISOString());
    expect(query?.timestamp_until).not.toContain("23:59:59");
    expect(query?.model).toEqual(["claude-*"]);
    expect(screen.getByText(/use \\\* for a literal asterisk/)).toBeTruthy();
  });

  it("blocks reversed ranges, identifies both fields, and preserves drafts while correcting them", () => {
    const onFilters = vi.fn();
    renderDetail(EMPTY_DETAIL_FILTERS, onFilters);
    fireEvent.change(screen.getByLabelText("since"), { target: { value: "2026-12-04" } });
    fireEvent.change(screen.getByLabelText("until"), { target: { value: "2026-12-03" } });
    fireEvent.change(screen.getByLabelText("cost min ($)"), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("cost max ($)"), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "apply" }));

    expect(onFilters).not.toHaveBeenCalled();
    expect(screen.getAllByText("Start date must be on or before the end date.")).toHaveLength(2);
    expect(screen.getAllByText("Minimum cost must be less than or equal to maximum cost.")).toHaveLength(2);
    expect(document.activeElement).toBe(screen.getByLabelText("since"));

    fireEvent.change(screen.getByLabelText("since"), { target: { value: "2026-12-02" } });
    fireEvent.click(screen.getByRole("button", { name: "apply" }));
    expect(onFilters).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByLabelText("cost min ($)"));
    fireEvent.change(screen.getByLabelText("cost min ($)"), { target: { value: "0.5" } });
    fireEvent.click(screen.getByRole("button", { name: "apply" }));
    expect(onFilters).toHaveBeenCalledWith({
      ...EMPTY_DETAIL_FILTERS,
      since: "2026-12-02",
      until: "2026-12-03",
      costMin: "0.5",
      costMax: "1",
    });
  });
});
