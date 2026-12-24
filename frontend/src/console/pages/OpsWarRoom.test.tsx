// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useAuth } from "../../api/auth";
import { apiFetch } from "../../api/client";
import type * as ApiClient from "../../api/client";
import OpsWarRoom from "./OpsWarRoom";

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
