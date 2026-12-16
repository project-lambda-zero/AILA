// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DataPage from "./DataPage";
import { PAGE_CONFIGS } from "./configs";

const clients: QueryClient[] = [];

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

describe("dead-letter entry table", () => {
  it("renders returned rows without presenting the capped row count as a total", async () => {
    const entries = [
      { task_id: "dead-1", track: "default", fn_path: "aila.tests.one", exception_class: "RuntimeError", error: "first", attempts: 3, dead_lettered_at: "2026-12-16T09:00:00Z" },
      { task_id: "dead-2", track: "vr", fn_path: "aila.tests.two", exception_class: "ValueError", error: "second", attempts: 3, dead_lettered_at: "2026-12-16T09:01:00Z" },
    ];
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: entries, error: null, meta: {} })));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    clients.push(client);
    const view = render(
      <QueryClientProvider client={client}>
        <DataPage
          config={PAGE_CONFIGS["admin:dead-letter"]}
          configKey="admin:dead-letter"
          windowId="dead-letter"
          title="dead letter"
          onBack={() => undefined}
          onMinimize={() => undefined}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(view.container.querySelectorAll("tbody tr[data-row-id]")).toHaveLength(2));
    expect(screen.getByText("dead-1")).toBeTruthy();
    expect(screen.getByText("dead-2")).toBeTruthy();
    expect(view.container.querySelector(".data-panel-count")).toBeNull();
    expect(screen.queryByText("2 records")).toBeNull();
  });
});
