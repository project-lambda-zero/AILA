// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import AdminFindingStatesPage from "./AdminFindingStatesPage";

vi.mock("../window", () => ({
  ConsoleWindow: ({ children }: { children: ReactNode }) => <section>{children}</section>,
}));

const clients: QueryClient[] = [];

function renderPage(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <AdminFindingStatesPage windowId="finding-states" title="Finding states" onBack={vi.fn()} onMinimize={vi.fn()} />
    </QueryClientProvider>,
  );
}

function envelope(data: unknown): Response {
  return Response.json({ data, error: null, meta: {} });
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

describe("AdminFindingStatesPage", () => {
  it("renders the workflow legend, state nodes, edges, and terminal states", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => envelope({
      states: ["new", "closed"],
      transitions: { new: ["closed"], closed: [] },
    })));
    renderPage();

    expect(await screen.findByText(/State badges are graph nodes/)).toBeTruthy();
    expect(screen.getByText("platform base states")).toBeTruthy();
    expect(screen.getAllByText("closed").length).toBeGreaterThan(0);
    expect(screen.getByText("terminal (no outbound transitions)")).toBeTruthy();
  });

  it("shows a named retryable error for malformed state arrays", async () => {
    let attempt = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      attempt += 1;
      return envelope(attempt === 1
        ? { states: {}, transitions: {} }
        : { states: ["new"], transitions: { new: [] } });
    }));
    renderPage();

    expect(await screen.findByText(/GET \/findings\/workflow\/states\.states: expected an array of strings/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry finding states" }));
    expect(await screen.findByText("terminal (no outbound transitions)")).toBeTruthy();
    expect(attempt).toBe(2);
  });

  it("explains a valid empty state machine instead of leaving a blank viewport", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => envelope({ states: [], transitions: {} })));
    renderPage();

    expect(await screen.findByText("No finding states are registered. The workflow graph is empty.")).toBeTruthy();
  });
});
