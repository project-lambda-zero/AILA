// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import DataPage from "./DataPage";
import type { PageConfig } from "./data/types";

let client: QueryClient;
let posts: string[];
const noop = () => undefined;

function renderPage(config: PageConfig) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><DataPage config={config} configKey="test:refresh" windowId="test-refresh" title="Queue" onBack={noop} onMinimize={noop} /></QueryClientProvider>);
}

beforeEach(() => {
  posts = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (init?.method === "POST") posts.push(url.pathname);
    return Response.json({ data: [] });
  }));
});

afterEach(() => {
  cleanup();
  client?.clear();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("DataPage freshly revalidated destructive scope", () => {
  it("requires a second confirmation when the refreshed count changes", async () => {
    const refreshConfirmation = vi.fn()
      .mockResolvedValueOnce("Current queue depth: 2 queued tasks.")
      .mockResolvedValueOnce("Current queue depth: 5 queued tasks.")
      .mockResolvedValueOnce("Current queue depth: 5 queued tasks.");
    renderPage({
      title: "Queue", endpoint: "/records", columns: [{ field: "id", label: "id" }],
      pageActions: [{ label: "Drain", method: "POST", endpoint: "/tasks/drain", destructive: true, confirm: "Drain?", refreshConfirmation }],
    });
    fireEvent.click(await screen.findByRole("button", { name: "Drain" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("2 queued tasks");
    fireEvent.click(within(dialog).getByRole("button", { name: "Drain" }));
    await waitFor(() => expect(dialog.textContent).toContain("5 queued tasks"));
    expect(dialog.textContent).toContain("confirm again");
    expect(posts).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Drain" }));
    await waitFor(() => expect(posts).toEqual(["/tasks/drain"]));
    expect(refreshConfirmation).toHaveBeenCalledTimes(3);
  });

  it("blocks the action and exposes a retryable error when scope refresh fails", async () => {
    const refreshConfirmation = vi.fn().mockResolvedValue(null);
    renderPage({
      title: "Queue", endpoint: "/records", columns: [{ field: "id", label: "id" }],
      pageActions: [{ label: "Drain", method: "POST", endpoint: "/tasks/drain", destructive: true, confirm: "Drain?", refreshConfirmation }],
    });
    fireEvent.click(await screen.findByRole("button", { name: "Drain" }));
    expect(await screen.findByText("Action scope needs refresh")).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(posts).toEqual([]);
    expect(screen.getByRole("button", { name: "Drain" })).toBeTruthy();
  });

  it("fails closed without an undeclared delete outcome", async () => {
    const transport = vi.fn(async (_input?: RequestInfo | URL, _init?: RequestInit) => Response.json({ data: [{ id: "record-1", name: "Alpha" }] }));
    vi.stubGlobal("fetch", transport);
    renderPage({ title: "Records", endpoint: "/records", columns: [{ field: "id", label: "id" }], delete: "/records/{id}" });
    fireEvent.click(await screen.findByRole("row", { name: /record-1/ }));
    fireEvent.click(await screen.findByRole("button", { name: "delete" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Deletion outcome not declared for Alpha (record-1)" });
    expect(dialog.textContent).toContain("No request can be sent");
    expect(within(dialog).queryByRole("button", { name: "Unavailable" })).toBeNull();
    expect(posts).toEqual([]);
    expect(transport.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "DELETE")).toBe(false);
  });
});
