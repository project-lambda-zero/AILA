// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { EventTimeline } from "./EventTimeline";

const clients: QueryClient[] = [];

function renderTimeline(endpoint: string, events: unknown[]): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(queryClient);
  queryClient.setQueryData(["detail-events", endpoint, "items"], events);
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
    const actorId = "3f6aaf82-92ca-4fa5-9c2c-e5481a07a6bc";
    renderTimeline("/audit/events?run_id=run-1", [
      { created_at: "2026-12-17T11:00:00+01:00", stage: "scan", action: "create_api_key", status: "completed", user_id: actorId, user_name: "alice" },
      { created_at: "2026-12-17T09:00:00Z", stage: "scan", action: "reconcile_state", status: "queued", user_id: "system" },
    ]);

    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText("create api key")).toBeTruthy();
    expect(within(items[0]).getByText("17 Dec 2026, 10:00:00 UTC")).toBeTruthy();
    expect(within(items[0]).getByText("completed")).toBeTruthy();
    expect(within(items[0]).getByText("alice")).toBeTruthy();
    expect(within(items[0]).queryByText(actorId)).toBeNull();
    expect(within(items[0]).queryByText(/create_api_key/)).toBeNull();
    expect(within(items[1]).getByText("reconcile state")).toBeTruthy();
    expect(within(items[1]).getByText("System")).toBeTruthy();
  });

  it("renders the shared empty state", () => {
    renderTimeline("/audit/events?run_id=empty", []);
    expect(screen.getByText("No activity yet. Events for this record will appear here.")).toBeTruthy();
  });
});
