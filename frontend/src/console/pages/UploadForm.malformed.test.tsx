// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import UploadForm from "./UploadForm";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("malware target intake response validation", () => {
  it("keeps the wizard shell on a malformed workspace list and recovers by retry", async () => {
    let malformed = true;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ data: malformed ? { unexpected: true } : [{ id: "ws-1", name: "Research" }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <UploadForm module="malware" windowId="malware-new" title="Malware target intake" onBack={vi.fn()} onMinimize={vi.fn()} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Could not load workspaces")).toBeTruthy();
    expect(screen.getByText("Could not load workspaces").closest("[role='alert']")?.textContent).toContain("Invalid workspace list response: expected an array.");
    expect(screen.getAllByText("malware · upload target").length).toBeGreaterThan(0);
    expect((screen.getByRole("button", { name: "upload" }) as HTMLButtonElement).disabled).toBe(true);

    malformed = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry workspaces" }));
    await waitFor(() => expect(screen.queryByText("Could not load workspaces")).toBeNull());
    expect(screen.getByRole("combobox", { name: "workspace" }).textContent).toContain("Research");
    client.clear();
  });
});
