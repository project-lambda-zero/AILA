// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DataPage from "./DataPage";
import { PAGE_CONFIGS } from "./configs";
import type { PageConfig } from "./data/types";

const clients: QueryClient[] = [];

function response(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(status === 200 ? { data } : { detail: data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderTargets(
  config: PageConfig = PAGE_CONFIGS["vr:targets"],
  onNewClick?: () => void,
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <DataPage
        config={config}
        configKey="vr:targets"
        windowId="vr-targets"
        title="VR targets"
        onNewClick={onNewClick}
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

  it("keeps initial errors out of empty pagination and exposes configured recovery guidance", async () => {
    let fail = true;
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(
      fail ? response("malformed target response", 502) : response([]),
    )));
    const onNewClick = vi.fn();
    renderTargets({
      ...PAGE_CONFIGS["vr:targets"],
      pagination: true,
      empty: "No targets yet -- add an analysis target to begin.",
      blurb: "Targets are the inputs to vulnerability research.",
    }, onNewClick);

    expect(await screen.findByText("Could not load vr · targets.")).toBeTruthy();
    expect(screen.queryByText("No targets yet -- add an analysis target to begin.")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "vr · targets pagination" })).toBeNull();

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No targets yet -- add an analysis target to begin.")).toBeTruthy();
    expect(screen.getByText("Targets are the inputs to vulnerability research.")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "vr · targets pagination" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create vr · targets" }));
    expect(onNewClick).toHaveBeenCalledOnce();

    const heading = screen.getByRole("heading", { name: "vr · targets", level: 1 });
    expect(screen.getByRole("article", { name: "vr · targets" }).contains(heading)).toBe(true);
    expect(screen.queryByRole("main")).toBeNull();
    expect(screen.queryByRole("dialog", { name: "VR targets" })).toBeNull();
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
