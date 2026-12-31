// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import UploadForm from "./UploadForm";

function renderForm(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <UploadForm module="malware" windowId="malware-new" title="Malware target intake" onBack={vi.fn()} onMinimize={vi.fn()} />
    </QueryClientProvider>,
  );
  return client;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("target intake workspace response validation", () => {
  it("keeps the wizard shell on a malformed workspace list and recovers by retry", async () => {
    let malformed = true;
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      data: malformed ? { unexpected: true } : [{ id: "ws-1", name: "Research" }],
      error: null,
      meta: {},
    })));
    const client = renderForm();

    expect(await screen.findByText("Could not load workspaces")).toBeTruthy();
    expect(screen.getByText("Could not load workspaces").closest("[role='alert']")?.textContent)
      .toContain("Invalid workspace list response: expected an array.");
    expect(screen.queryByText(/no workspaces/i)).toBeNull();
    expect(screen.getByRole("button", { name: "upload" })).toHaveAttribute("aria-disabled", "true");
    expect((screen.getByRole("button", { name: "upload" }) as HTMLButtonElement).disabled).toBe(false);

    malformed = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry workspaces" }));
    await waitFor(() => expect(screen.queryByText("Could not load workspaces")).toBeNull());
    expect(screen.getByRole("combobox", { name: "workspace" }).textContent).toContain("ws-1");
    client.clear();
  });

  it("distinguishes a failed workspace request from none available", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ detail: "registry offline" }, { status: 503 })));
    const client = renderForm();
    expect(await screen.findByText("Could not load workspaces")).toBeTruthy();
    expect(screen.getByText(/The service could not complete the request \(HTTP 503\)/)).toBeTruthy();
    expect(screen.queryByText(/no workspaces/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Retry workspaces" })).toBeTruthy();
    client.clear();
  });

  it("shows the genuine empty state only for a valid empty list", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [], error: null, meta: {} })));
    const client = renderForm();
    expect(await screen.findByText(/no workspaces/i)).toBeTruthy();
    expect(screen.queryByText("Could not load workspaces")).toBeNull();
    client.clear();
  });
});
