// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DataPage from "./DataPage";
import { PAGE_CONFIGS } from "./configs";
import type { DataRow } from "./data/types";

const clients: QueryClient[] = [];

function json(body: unknown): Response {
  return Response.json(body);
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("task queue Resume", () => {
  it("is exposed only for paused rows and posts the current exact grant", async () => {
    const rows: DataRow[] = [
      { task_id: "task-paused", track: "default", status: "paused" },
      { task_id: "task-failed", track: "default", status: "failed" },
    ];
    const resumeBodies: unknown[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname === "/tasks") return json({ data: rows, error: null, meta: { total: rows.length, offset: 0, limit: 50 } });
      if (url.pathname === "/me/integrations/icuhub") {
        return json({
          data: {
            configured: true,
            status: "active",
            account_label: "owner",
            scopes: [],
            grant_id: "grant-resume",
            grant_generation: 4,
            linked_at: null,
            last_verified_at: null,
            revoked_at: null,
            status_reason: null,
            connections: [],
          },
        });
      }
      if (url.pathname === "/tasks/task-paused/resume" && init?.method === "POST") {
        resumeBodies.push(JSON.parse(String(init.body)));
        return json({ data: { task_id: "task-paused", status: "queued" }, error: null, meta: {} });
      }
      return json({ detail: "not found" });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    clients.push(client);
    const view = render(
      <QueryClientProvider client={client}>
        <DataPage
          config={PAGE_CONFIGS["admin:task-queue"]}
          configKey="admin:task-queue"
          windowId="task-queue"
          title="task queue"
          onBack={() => undefined}
          onMinimize={() => undefined}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(view.container.querySelectorAll("tbody tr[data-row-id]")).toHaveLength(2));
    fireEvent.click(view.container.querySelector("[data-row-id='task-failed']") as Element);
    await screen.findByText("ID task-failed");
    expect(screen.queryByRole("button", { name: "resume" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back to list" }));
    fireEvent.click(view.container.querySelector("[data-row-id='task-paused']") as Element);
    fireEvent.click(await screen.findByRole("button", { name: "resume" }));

    await waitFor(() => expect(resumeBodies).toEqual([{ icuhub_grant_id: "grant-resume" }]));
    const resumeCall = fetchMock.mock.calls.find(([input]) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return url.pathname === "/tasks/task-paused/resume";
    });
    expect(new Headers(resumeCall?.[1]?.headers).get("Content-Type")).toBe("application/json");
  });
});
