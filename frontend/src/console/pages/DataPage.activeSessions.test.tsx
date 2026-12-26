// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DataPage from "./DataPage";
import { PAGE_CONFIGS } from "./configs";

const clients: QueryClient[] = [];

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("active authentication sessions", () => {
  it("lists /auth/sessions metadata and revokes the selected session with DELETE", async () => {
    let sessions = [{
      id: "refresh-session-1",
      user_id: "user-1",
      username: "operator-one",
      ip_address: "192.0.2.10",
      user_agent: "AILA test browser",
      created_at: "2026-12-16T09:00:00Z",
      expires_at: "2026-12-17T09:00:00Z",
    }];
    const calls: { path: string; method: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const method = init?.method ?? "GET";
      calls.push({ path: url.pathname, method });
      if (url.pathname === "/auth/sessions" && method === "GET") {
        return Response.json({ data: sessions, error: null, meta: {} });
      }
      if (url.pathname === "/auth/sessions/refresh-session-1" && method === "DELETE") {
        sessions = [];
        return Response.json({ data: { revoked: "refresh-session-1" }, error: null, meta: {} });
      }
      return Response.json({ detail: "not found" }, { status: 404 });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    clients.push(client);
    const view = render(
      <QueryClientProvider client={client}>
        <DataPage
          config={PAGE_CONFIGS["admin:sessions"]}
          configKey="admin:sessions"
          windowId="active-sessions"
          title="active sessions"
          onBack={() => undefined}
          onMinimize={() => undefined}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("refresh-session-1")).toBeTruthy();
    expect(screen.getByText("operator-one")).toBeTruthy();
    expect(screen.getByText("AILA test browser")).toBeTruthy();
    expect(screen.getByText("192.0.2.10")).toBeTruthy();
    expect(calls).toEqual([{ path: "/auth/sessions", method: "GET" }]);

    fireEvent.click(view.container.querySelector("[data-row-id='refresh-session-1']") as Element);
    fireEvent.click(await screen.findByRole("button", { name: "revoke" }));
    const confirmation = await screen.findByRole("alertdialog", { name: "revoke" });
    expect(confirmation.textContent).toContain("Revoke this active session");
    fireEvent.click(within(confirmation).getByRole("button", { name: "revoke" }));

    await waitFor(() => expect(calls).toContainEqual({ path: "/auth/sessions/refresh-session-1", method: "DELETE" }));
    expect(await screen.findByText("No active sessions.")).toBeTruthy();
    expect(calls.some((call) => call.path === "/sessions")).toBe(false);
  });

  it("revokes every owned refresh session after explicit confirmation", async () => {
    let sessions = [{
      id: "refresh-session-1",
      user_id: "user-1",
      username: "operator-one",
      ip_address: "192.0.2.10",
      user_agent: "AILA test browser",
      created_at: "2026-12-16T09:00:00Z",
      expires_at: "2026-12-17T09:00:00Z",
    }];
    const calls: { path: string; method: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const method = init?.method ?? "GET";
      calls.push({ path: url.pathname, method });
      if (url.pathname === "/auth/sessions" && method === "GET") {
        return Response.json({ data: sessions, error: null, meta: {} });
      }
      if (url.pathname === "/auth/sessions" && method === "DELETE") {
        const revokedCount = sessions.length;
        sessions = [];
        return Response.json({ data: { revoked_count: revokedCount }, error: null, meta: {} });
      }
      return Response.json({ detail: "not found" }, { status: 404 });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    clients.push(client);
    render(
      <QueryClientProvider client={client}>
        <DataPage
          config={PAGE_CONFIGS["admin:sessions"]}
          configKey="admin:sessions"
          windowId="active-sessions"
          title="active sessions"
          onBack={() => undefined}
          onMinimize={() => undefined}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "revoke everywhere" }));
    const confirmation = await screen.findByRole("alertdialog", { name: "revoke everywhere" });
    expect(confirmation.textContent).toContain("including this one");
    fireEvent.click(within(confirmation).getByRole("button", { name: "revoke everywhere" }));

    await waitFor(() => expect(calls).toContainEqual({ path: "/auth/sessions", method: "DELETE" }));
    expect(await screen.findByText("No active sessions.")).toBeTruthy();
  });
});
