// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { EventTimeline } from "./EventTimeline";

const clients: QueryClient[] = [];

function renderTimeline(endpoint: string, events: unknown[]): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(queryClient);
  queryClient.setQueryData(["detail-events", endpoint], events);
  render(
    <QueryClientProvider client={queryClient}>
      <EventTimeline endpoint={endpoint} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
});

describe("EventTimeline", () => {
  it("renders activity with semantic statuses", () => {
    renderTimeline("/audit/events?run_id=run-1", [
      { created_at: "2026-12-17T10:00:00Z", stage: "scan", action: "newest", status: "completed", user_id: "12345678-abcd" },
      { created_at: "2026-12-17T09:00:00Z", stage: "scan", action: "oldest", status: "queued" },
    ]);

    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText("newest")).toBeTruthy();
    expect(within(items[0]).getByText("completed")).toBeTruthy();
    expect(within(items[0]).getByText("12345678")).toBeTruthy();
    expect(within(items[1]).getByText("oldest")).toBeTruthy();
  });

  it("renders the shared empty state", () => {
    renderTimeline("/audit/events?run_id=empty", []);
    expect(screen.getByText("no events.")).toBeTruthy();
  });
});
