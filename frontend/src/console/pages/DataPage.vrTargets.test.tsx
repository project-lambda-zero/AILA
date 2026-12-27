// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DataPage from "./DataPage";
import { PAGE_CONFIGS } from "./configs";

const clients: QueryClient[] = [];

function response(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(status === 200 ? { data } : { detail: data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderTargets() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <DataPage
        config={PAGE_CONFIGS["vr:targets"]}
        configKey="vr:targets"
        windowId="vr-targets"
        title="VR targets"
        onBack={vi.fn()}
        onMinimize={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("VR targets list request states", () => {
  it("shows a visible error instead of an empty list and retries into a successful empty result", async () => {
    let fail = true;
    const fetchMock = vi.fn(() => Promise.resolve(fail ? response("targets offline", 500) : response([])));
    vi.stubGlobal("fetch", fetchMock);
    renderTargets();

    const alert = (await screen.findByText("Could not load vr · targets.")).closest('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("Could not load vr · targets.");
    expect(alert?.textContent).toContain("targets offline");
    expect(alert?.textContent).not.toContain('{"detail"');
    const emptyGuidance = PAGE_CONFIGS["vr:targets"].empty ?? "No records.";
    expect(screen.queryByText(emptyGuidance)).toBeNull();

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(emptyGuidance)).toBeTruthy();
    expect(screen.queryByText("Could not load vr · targets.")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps loading distinct from empty before rendering a loaded target", async () => {
    let resolveRead: ((value: Response) => void) | undefined;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { resolveRead = resolve; })));
    renderTargets();

    expect(screen.getByText("Loading vr targets…")).toBeTruthy();
    expect(screen.queryByText("No records.")).toBeNull();

    if (!resolveRead) throw new Error("target request did not start");
    resolveRead(response([{ id: "target-1", display_name: "target-one", kind: "source_repo", status: "active" }]));
    expect(await screen.findByText("target-one")).toBeTruthy();
    expect(screen.queryByText("Loading vr targets…")).toBeNull();
    expect(screen.queryByText("No records.")).toBeNull();
  });
});
