// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import IntakeWizard from "../IntakeWizard";

function renderWizard(onBind = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><IntakeWizard moduleId="vr" onBind={onBind} /></QueryClientProvider>);
  return onBind;
}

function stubIntake(options: { malformedTargetsOnce?: boolean } = {}) {
  let targetAttempts = 0;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw);
    if (url.pathname === "/vr/workspaces") return Response.json({ data: [{ id: "ws-1", name: "Research" }] });
    if (url.pathname === "/vr/targets") {
      targetAttempts += 1;
      if (options.malformedTargetsOnce && targetAttempts === 1) return Response.json({ data: { id: "not-an-array" } });
      return Response.json({ data: [
        { id: "target-cve", display_name: "CVE target", kind: "cve", workspace_id: "ws-1", workspace_name: "Research" },
        { id: "target-native", display_name: "Native target", kind: "native_binary", workspace_id: "ws-1", workspace_name: "Research" },
      ] });
    }
    if (url.pathname === "/vr/investigations" && init?.method === "POST") {
      return Response.json({ data: { id: "inv-1", title: "Created investigation" } }, { status: 201 });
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

describe("VR IntakeWizard target-first creation", () => {
  it.each([
    { kind: "cve", label: "cve", target: "CVE target", targetId: "target-cve", investigationKind: "n_day" },
    { kind: "native_binary", label: "native binary", target: "Native target", targetId: "target-native", investigationKind: "discovery" },
  ])("creates a $kind investigation through kind, target, and review", async ({ kind, label, target, targetId, investigationKind }) => {
    const user = userEvent.setup();
    const fetchMock = stubIntake({ malformedTargetsOnce: kind === "cve" });
    const onBind = renderWizard();
    expect(screen.queryByText(/fields? needs attention/)).toBeNull();

    await user.click(screen.getByRole("button", { name: label }));
    if (kind === "cve") {
      expect(await screen.findByText("Could not load targets")).toBeTruthy();
      expect(screen.getByText(/Invalid target list response/)).toBeTruthy();
      expect(screen.queryByText(/no cve targets yet/)).toBeNull();
      await user.click(screen.getByRole("button", { name: "Retry targets" }));
    }
    await user.click(await screen.findByRole("button", { name: new RegExp(target) }));
    await user.type(screen.getByLabelText("initial question"), `Investigate ${kind}`);
    await user.click(screen.getByRole("button", { name: /open investigation/ }));

    await waitFor(() => expect(onBind).toHaveBeenCalledWith({ id: "inv-1", title: "Created investigation" }));
    const createCall = fetchMock.mock.calls.find(([input, init]) => String(input).includes("/vr/investigations") && init?.method === "POST");
    expect(createCall).toBeDefined();
    expect(JSON.parse(String(createCall?.[1]?.body))).toMatchObject({
      target_id: targetId,
      initial_question: `Investigate ${kind}`,
      kind: investigationKind,
      auto_pilot: true,
      cost_budget_usd: 50,
    });
  });
});
