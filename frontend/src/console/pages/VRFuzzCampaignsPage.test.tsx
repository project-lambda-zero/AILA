// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VRFuzzCampaignCreateDialog } from "./VRFuzzCampaignsPage";

function renderDialog(onClose = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><VRFuzzCampaignCreateDialog onClose={onClose} /></QueryClientProvider>);
  return onClose;
}

function stubFuzzApi() {
  let targetAttempts = 0;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw);
    if (url.pathname === "/vr/workspaces") return Response.json({ data: [{ id: "ws-1", name: "Research" }] });
    if (url.pathname === "/vr/targets") {
      targetAttempts += 1;
      if (targetAttempts === 1) return Response.json({ data: null });
      return Response.json({ data: [{ id: "target-1", display_name: "Parser target", kind: "native_binary", workspace_id: "ws-1", workspace_name: "Research" }] });
    }
    if (url.pathname === "/systems") {
      return Response.json({ items: [{ id: 7, name: "Fuzz host", host: "fuzz.local" }], total: 1, page: 1, page_size: 200, pages: 1 });
    }
    if (url.pathname === "/vr/fuzz/campaigns" && init?.method === "POST") {
      return Response.json({ data: { id: "campaign-1", name: "Parser fuzz", target_id: "target-1", workspace_id: "ws-1" } }, { status: 201 });
    }
    return Response.json({ detail: "not found" }, { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("VR fuzz campaign creation", () => {
  it("labels required field errors and focuses the first invalid field", async () => {
    const fetchMock = stubFuzzApi();
    renderDialog();
    await screen.findByRole("button", { name: "Retry targets" });
    fireEvent.change(screen.getByLabelText("Campaign name"), { target: { value: "   " } });

    fireEvent.click(screen.getByRole("button", { name: "Create campaign" }));

    const name = screen.getByLabelText("Campaign name");
    expect(screen.getByText("Enter a campaign name.")).toBeTruthy();
    expect(screen.getByText("Select a target with a registered workspace.")).toBeTruthy();
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(name.getAttribute("aria-describedby")).toContain("fuzz-name-error");
    expect(document.activeElement).toBe(name);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });

  it("retries malformed targets, derives and locks the workspace, and preserves the typed payload", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFuzzApi();
    const onClose = renderDialog();

    expect(await screen.findByText("Could not load targets")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Campaign name"), { target: { value: "Parser fuzz" } });
    await user.click(screen.getByRole("button", { name: "Retry targets" }));
    expect(screen.getByLabelText("Campaign name")).toHaveProperty("value", "Parser fuzz");

    await user.click(await screen.findByRole("combobox", { name: "target" }));
    await user.click(await screen.findByRole("option", { name: /Parser target/ }));
    const workspace = screen.getByRole("combobox", { name: "workspace" });
    expect(workspace).toHaveProperty("disabled", true);
    expect(workspace.textContent).toContain("Research");

    await user.click(screen.getByRole("combobox", { name: "engine" }));
    await user.click(await screen.findByRole("option", { name: "libfuzzer" }));
    await user.click(screen.getByRole("combobox", { name: "strategy" }));
    await user.click(await screen.findByRole("option", { name: "coverage guided" }));
    fireEvent.change(screen.getByLabelText("Engine config"), { target: { value: "parallel_jobs=2" } });
    fireEvent.change(screen.getByLabelText("Strategy config"), { target: { value: "grammar_path=grammar.json" } });
    fireEvent.change(screen.getByLabelText("Duration (hours)"), { target: { value: "12" } });
    await user.click(screen.getByRole("combobox", { name: "analysis workstation" }));
    await user.click(await screen.findByRole("option", { name: /Fuzz host/ }));
    fireEvent.change(screen.getByLabelText("Notes"), { target: { value: " coverage run " } });
    fireEvent.click(screen.getByRole("button", { name: "Create campaign" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    const createCall = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(createCall).toBeDefined();
    expect(JSON.parse(String(createCall?.[1]?.body))).toEqual({
      target_id: "target-1",
      workspace_id: "ws-1",
      name: "Parser fuzz",
      engine_id: "libfuzzer",
      strategy_id: "coverage_guided",
      engine_config: { parallel_jobs: "2" },
      strategy_config: { grammar_path: "grammar.json" },
      duration_hours: 12,
      analysis_system_id: 7,
      notes: "coverage run",
    });
  });
});
