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
    const confirmation = vi.spyOn(window, "confirm").mockReturnValue(false);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <InvestigationSubView projectId="p1" investigationId="inv-1" onBackToTabs={() => {}} />
      </QueryClientProvider>,
    );

    const cancel = await screen.findByRole("button", { name: "cancel" });
    fireEvent.click(cancel);
    expect(confirmation).toHaveBeenCalledWith(expect.stringContaining("How did it persist?"));
    expect(confirmation).toHaveBeenCalledWith(expect.stringContaining("inv-1"));
    expect(posts).toEqual([]);

    confirmation.mockReturnValue(true);
    fireEvent.click(cancel);
    await waitFor(() => expect(posts.some((url) => url.endsWith("/cancel"))).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "reap" }));
    await waitFor(() => expect(posts.some((url) => url.endsWith("/reap"))).toBe(true));
    expect(confirmation).toHaveBeenLastCalledWith(expect.stringContaining("How did it persist?"));
    client.clear();
  });
});
