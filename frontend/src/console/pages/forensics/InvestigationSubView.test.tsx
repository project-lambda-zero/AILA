import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InvestigationSubView } from "./InvestigationSubView";

const DETAIL = {
  id: "inv-1",
  project_id: "p1",
  question: "How did it persist?",
  status: "running",
  attempts_used: 1,
  max_attempts: 10,
  final_answer: null,
  confidence: null,
  parent_investigation_id: null,
  steps: [],
  needs_reap: true,
  needs_reap_reason: "worker settled",
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("InvestigationSubView destructive actions", () => {
  it("names the investigation and sends cancel/reap only after confirmation", async () => {
    const posts: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST") posts.push(url);
      const data = url.endsWith("/panel")
        ? { investigation_id: "inv-1", branches: [], outcomes: [], messages: [] }
        : url.endsWith("/investigations/inv-1")
          ? DETAIL
          : [];
      return new Response(JSON.stringify({ data }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <InvestigationSubView projectId="p1" investigationId="inv-1" onBackToTabs={() => {}} />
      </QueryClientProvider>,
    );

    const cancel = await screen.findByRole("button", { name: "cancel" });
    fireEvent.click(cancel);
    const cancelDialog = await screen.findByRole("alertdialog");
    expect(cancelDialog.textContent).toContain("How did it persist?");
    expect(cancelDialog.textContent).toContain("inv-1");
    expect(cancelDialog.textContent).toContain("Active work stops when the worker acknowledges");
    expect(posts).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(posts).toEqual([]);

    fireEvent.click(cancel);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm cancel" }));
    await waitFor(() => expect(posts.some((url) => url.endsWith("/cancel"))).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "Recover stalled investigation" }));
    const reapDialog = await screen.findByRole("alertdialog");
    expect(reapDialog.textContent).toContain("How did it persist?");
    expect(reapDialog.textContent).toContain("force-marks the settled run failed");
    fireEvent.click(screen.getByRole("button", { name: "Confirm recovery" }));
    await waitFor(() => expect(posts.some((url) => url.endsWith("/reap"))).toBe(true));
    client.clear();
  });

  it.each([
    { action: "cancel", button: "cancel", confirm: "Confirm cancel", retry: "Retry cancel investigation", error: "Could not cancel investigation", server: "cancel rejected by worker", accepted: "Cancellation request accepted" },
    { action: "reap", button: "Recover stalled investigation", confirm: "Confirm recovery", retry: "Retry stalled investigation recovery", error: "Could not recover stalled investigation", server: "recovery rejected by worker", accepted: "Recovery request accepted" },
  ])("surfaces $action failure and retries exactly once", async ({ action, button, confirm, retry, error, server, accepted }) => {
    let attempts = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if ((init?.method ?? "GET") === "POST" && url.endsWith(`/${action}`)) {
        attempts += 1;
        if (attempts === 1) {
          return new Response(JSON.stringify({ detail: server }), { status: 409, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ data: {} }), { status: 200, headers: { "content-type": "application/json" } });
      }
      const data = url.endsWith("/panel")
        ? { investigation_id: "inv-1", branches: [], outcomes: [], messages: [] }
        : url.endsWith("/investigations/inv-1") ? DETAIL : [];
      return new Response(JSON.stringify({ data }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <InvestigationSubView projectId="p1" investigationId="inv-1" onBackToTabs={() => {}} />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: button }));
    fireEvent.click(await screen.findByRole("button", { name: confirm }));
    expect((await screen.findByText(new RegExp(error))).textContent).toContain(server);
    expect(screen.queryByText(new RegExp(accepted))).toBeNull();
    expect(attempts).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: retry }));
    await waitFor(() => expect(attempts).toBe(2));
    expect(await screen.findByText(new RegExp(accepted))).toBeTruthy();
    expect(attempts).toBe(2);
    client.clear();
  });
});
