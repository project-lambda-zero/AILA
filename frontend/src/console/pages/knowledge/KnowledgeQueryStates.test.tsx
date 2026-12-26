// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SearchPanel } from "./SearchPanel";
import { StatsPanel } from "./StatsPanel";

const states = vi.hoisted(() => ({
  stats: { current: {} as Record<string, unknown> },
  search: { current: {} as Record<string, unknown> },
}));

vi.mock("../../../api/knowledge", () => ({
  useKnowledgeStats: () => states.stats.current,
  useKnowledgeSearch: () => states.search.current,
}));

beforeEach(() => {
  states.stats.current = { data: undefined, isLoading: false, isError: false, isFetching: false, error: null, refetch: vi.fn() };
  states.search.current = { data: undefined, variables: undefined, isPending: false, isError: false, error: null, mutate: vi.fn() };
});

afterEach(cleanup);

describe("knowledge stats states", () => {
  it("distinguishes loading, retryable failure, missing stats, and populated stats", () => {
    states.stats.current = { data: undefined, isLoading: true, isError: false, isFetching: true, error: null, refetch: vi.fn() };
    const view = render(<StatsPanel />);
    expect(screen.getByText("loading corpus stats…")).toBeTruthy();

    const refetch = vi.fn();
    states.stats.current = { data: undefined, isLoading: false, isError: true, isFetching: false, error: new Error("stats offline"), refetch };
    view.rerender(<StatsPanel />);
    expect(screen.getByRole("alert").textContent).toContain("Could not load knowledge stats");
    expect(screen.getByRole("alert").textContent).toContain("stats offline");
    expect(screen.queryByText("no stats returned.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry stats query" }));
    expect(refetch).toHaveBeenCalledOnce();

    states.stats.current = { data: undefined, isLoading: false, isError: false, isFetching: false, error: null, refetch };
    view.rerender(<StatsPanel />);
    expect(screen.getByText("no stats returned.")).toBeTruthy();

    states.stats.current = {
      data: { total_entries: 2, edge_count: 1, by_namespace: [{ key: "vr", count: 2 }], by_source_type: [], by_model: [] },
      isLoading: false,
      isError: false,
      isFetching: false,
      error: null,
      refetch,
    };
    view.rerender(<StatsPanel />);
    expect(screen.getByText("total entries")).toBeTruthy();
    expect(screen.getByText("vr")).toBeTruthy();
  });
});

describe("knowledge search states", () => {
  it("distinguishes idle, pending, retryable failure, empty, and populated results", () => {
    const mutate = vi.fn();
    const view = render(<SearchPanel />);
    expect(screen.getByText("enter a query above to route the corpus.")).toBeTruthy();

    states.search.current = { data: undefined, variables: undefined, isPending: true, isError: false, error: null, mutate };
    view.rerender(<SearchPanel />);
    expect(screen.getByText("routing query…")).toBeTruthy();

    const variables = { query: "cached credentials", top_k: 10 };
    states.search.current = { data: undefined, variables, isPending: false, isError: true, error: new Error("search offline"), mutate };
    view.rerender(<SearchPanel />);
    expect(screen.getByRole("alert").textContent).toContain("Knowledge search failed");
    expect(screen.getByRole("alert").textContent).toContain("search offline");
    expect(screen.queryByText(/no entries cleared/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry search" }));
    expect(mutate).toHaveBeenCalledWith(variables);

    states.search.current = { data: [], variables, isPending: false, isError: false, error: null, mutate };
    view.rerender(<SearchPanel />);
    expect(screen.getByText("no entries cleared the retrieval floor for this query.")).toBeTruthy();

    states.search.current = {
      data: [{ id: "hit-1", namespace: "vr", source_type: "note", model_id: null, score: 0.9, content: "Relevant operator note" }],
      variables,
      isPending: false,
      isError: false,
      error: null,
      mutate,
    };
    view.rerender(<SearchPanel />);
    expect(screen.getByText("Relevant operator note")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
