import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ReasoningGraphReplay } from "./ReasoningGraphReplay";

const SNAPSHOTS = [
  { id: "graph-1", step_number: 1, strategy_family: "initial", graph: { nodes: [], edges: [] }, created_at: null, updated_at: null },
  { id: "graph-2", step_number: 2, strategy_family: "triage", graph: { nodes: [], edges: [] }, created_at: null, updated_at: null },
  { id: "graph-3", step_number: 3, strategy_family: "verification", graph: { nodes: [], edges: [] }, created_at: null, updated_at: null },
];

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ReasoningGraphReplay diff controls", () => {
  it("names both step selectors and preserves their selected values", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = new URL(String(input), "http://test.local");
      if (url.pathname.endsWith("/reasoning-graphs/diff")) {
        return jsonResponse({
          diff: {
            from_step: Number(url.searchParams.get("from_step")),
            to_step: Number(url.searchParams.get("to_step")),
            added_nodes: [],
            removed_nodes: [],
            added_edges: [],
            removed_edges: [],
          },
        });
      }
      return jsonResponse(SNAPSHOTS);
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={client}>
        <ReasoningGraphReplay projectId="p1" investigationId="inv-1" />
      </QueryClientProvider>,
    );

    const from = await screen.findByRole("combobox", { name: "Diff from step" });
    const to = screen.getByRole("combobox", { name: "Diff to step" });
    expect(from.textContent).toContain("step 2");
    expect(to.textContent).toContain("step 3");

    await user.click(from);
    await user.click(await screen.findByRole("option", { name: "step 1" }));
    await waitFor(() => expect(from.textContent).toContain("step 1"));
    await user.click(to);
    await user.click(await screen.findByRole("option", { name: "step 2" }));
    await waitFor(() => expect(to.textContent).toContain("step 2"));
    client.clear();
  });

  it("derives only current steps when switching investigations", async () => {
    const diffs: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = new URL(String(input), "http://test.local");
      const current = url.pathname.includes("/inv-2/") ? SNAPSHOTS.slice(0, 2) : SNAPSHOTS.map((snapshot, index) => ({ ...snapshot, id: `old-${index}`, step_number: index + 10 }));
      if (url.pathname.endsWith("/reasoning-graphs/diff")) {
        diffs.push(url.href);
        return jsonResponse({
          diff: {
            from_step: Number(url.searchParams.get("from_step")),
            to_step: Number(url.searchParams.get("to_step")),
            added_nodes: [], removed_nodes: [], added_edges: [], removed_edges: [],
          },
        });
      }
      return jsonResponse(current);
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();
    const view = render(
      <QueryClientProvider client={client}>
        <ReasoningGraphReplay projectId="p1" investigationId="inv-1" />
      </QueryClientProvider>,
    );
    const from = await screen.findByRole("combobox", { name: "Diff from step" });
    await user.click(from);
    await user.click(await screen.findByRole("option", { name: "step 10" }));
    await waitFor(() => expect(from.textContent).toContain("step 10"));

    view.rerender(
      <QueryClientProvider client={client}>
        <ReasoningGraphReplay projectId="p1" investigationId="inv-2" />
      </QueryClientProvider>,
    );
    const currentFrom = await screen.findByRole("combobox", { name: "Diff from step" });
    await waitFor(() => expect(currentFrom.textContent).toContain("step 1"));
    expect(screen.getByRole("combobox", { name: "Diff to step" }).textContent).toContain("step 2");
    await waitFor(() => expect(diffs.some((request) => request.includes("/inv-2/"))).toBe(true));
    const currentDiffs = diffs.filter((request) => request.includes("/inv-2/"));
    expect(currentDiffs.every((request) => request.includes("from_step=1") && request.includes("to_step=2"))).toBe(true);
    expect(currentDiffs.some((request) => request.includes("from_step=10") || request.includes("to_step=12"))).toBe(false);
    client.clear();
  });
});
