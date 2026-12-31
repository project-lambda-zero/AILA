// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useAuth } from "../../api/auth";
import { apiFetch } from "../../api/client";
import type * as ApiClient from "../../api/client";
import type { LiveEvent } from "../../api/liveEvents";
import OpsWarRoom, { LiveFeed } from "./OpsWarRoom";

vi.mock("../../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof ApiClient>();
  return { ...actual, apiFetch: vi.fn() };
});

vi.mock("../../api/liveEvents", () => ({
  useLiveEvents: () => ({ state: "closed", reconnects: 0, error: null, events: [] }),
}));

vi.mock("../window", () => ({
  ConsoleWindow: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

const apiFetchMock = vi.mocked(apiFetch);
const clients: QueryClient[] = [];

function renderPage(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <OpsWarRoom windowId="ops" title="ops war room" onBack={vi.fn()} onMinimize={vi.fn()} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  apiFetchMock.mockReset();
  vi.restoreAllMocks();
  useAuth.setState({ user: null });
});

describe("OpsWarRoom authorization", () => {
  it("does not issue queue-wide requests for a team-scoped admin", () => {
    useAuth.setState({ user: { id: "team-admin", role: "admin", team_id: "team-a" } });

    renderPage();

    expect(screen.getByText("The ops war room is available to platform admins only.")).toBeTruthy();
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it("renders queue-status counts without fetching dead-letter table rows", async () => {
    useAuth.setState({ user: { id: "platform-admin", role: "admin", team_id: null } });
    apiFetchMock.mockImplementation(async (path) => {
      if (path === "/tasks/queue-depth") return { queued: 8, running: 2, dead_letter: 513 };
      if (path === "/tasks?status=running&limit=100") {
        return [{ task_id: "task-running", track: "default", fn_path: "aila.tests.running", started_at: null, heartbeat_at: null }];
      }
      if (path === "/vr/investigations?status=running&limit=100" || path === "/malware/investigations?status=running&limit=100") return [];
      throw new Error(`Unexpected request: ${path}`);
    });

    renderPage();

    expect(await screen.findByText("dead_letter")).toBeTruthy();
    expect(screen.getByRole("button", { name: "513" })).toBeTruthy();
    expect(screen.getByText("queued")).toBeTruthy();
    expect(screen.getByText("8")).toBeTruthy();
    expect(await screen.findByText("aila.tests.running")).toBeTruthy();
    expect(apiFetchMock).not.toHaveBeenCalledWith("/admin/tasks/dead-letter");
  });
});

describe("OpsWarRoom live feed rendering", () => {
  it("bounds visible rows and does not reparse unchanged structured events", () => {
    const events: LiveEvent[] = Array.from({ length: 60 }, (_, index) => ({
      seq: index + 1,
      type: index % 2 === 0 ? "notification" : "queue.changed",
      timestamp: new Date(1_800_000_000_000 + index * 1000).toISOString(),
      investigation: null,
      project: null,
      session: null,
      structuredValue: { sequence: index + 1, detail: "stable payload" },
      summary: JSON.stringify({ sequence: index + 1, detail: "stable payload" }),
    }));
    const parse = vi.spyOn(JSON, "parse");
    const view = render(<LiveFeed events={events} />);
    expect(document.querySelectorAll("tbody tr")).toHaveLength(50);
    expect(parse).toHaveBeenCalledTimes(0);
    expect(screen.getByText("Showing 50 of 60 matching events.")).toBeTruthy();

    const withNewEvent = [...events, { ...events[0], seq: 61, structuredValue: { sequence: 61 }, summary: JSON.stringify({ sequence: 61 }) }];
    view.rerender(<LiveFeed events={withNewEvent} />);
    expect(document.querySelectorAll("tbody tr")).toHaveLength(50);
    expect(parse).toHaveBeenCalledTimes(0);

    fireEvent.click(screen.getByRole("button", { name: "Show 11 more" }));
    expect(document.querySelectorAll("tbody tr")).toHaveLength(61);
    expect(parse).toHaveBeenCalledTimes(0);
    fireEvent.click(screen.getByRole("button", { name: "notification" }));
    expect(screen.queryAllByRole("cell", { name: "queue.changed" })).toHaveLength(0);
  });
});
