// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { VRDisclosureTrackInfo } from "../../api/vrDisclosures";
import { derivedEmbargoDate, VRDisclosureCreateDialog } from "./VRDisclosuresPage";

const TRACK: VRDisclosureTrackInfo = {
  track_id: "vendor_direct",
  kind: "vendor_direct",
  display_name: "Vendor direct",
  program_url: null,
  required_artifacts: ["root_cause"],
  accepted_poc_tiers: ["working_poc", "sanitized_poc", "no_poc"],
  embargo_default_days: 90,
  severity_schema: "cvss",
  notes: "Send to the vendor security contact.",
};

function renderDialog(onClose = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><VRDisclosureCreateDialog onClose={onClose} /></QueryClientProvider>);
  return onClose;
}

function stubDisclosureApi() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw);
    if (url.pathname === "/vr/workspaces") return Response.json({ data: [{ id: "ws-1", name: "Research" }] });
    if (url.pathname === "/vr/disclosure-tracks") return Response.json({ data: [TRACK] });
    if (url.pathname === "/vr/findings") return Response.json({ data: [{ id: "finding-1", vulnerable_function: "parse_packet" }] });
    if (url.pathname === "/vr/investigations") return Response.json({ data: [{ id: "inv-1", title: "Parser investigation" }] });
    if (url.pathname === "/vr/disclosures" && init?.method === "POST") {
      return Response.json({ data: { id: "disclosure-1" } }, { status: 201 });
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

describe("VR disclosure creation", () => {
  it("derives the current track embargo date and honors an explicit zero override", () => {
    const now = new Date("2026-12-25T12:00:00Z");
    expect(derivedEmbargoDate(TRACK, undefined, now)).toBe("2027-03-25");
    expect(derivedEmbargoDate(TRACK, 0, now)).toBe("2026-12-25");
    expect(derivedEmbargoDate({ ...TRACK, embargo_default_days: null }, undefined, now)).toBeNull();
  });

  it("validates one anchor after continuation and writes only the selected finding anchor", async () => {
    const user = userEvent.setup();
    const fetchMock = stubDisclosureApi();
    const onClose = renderDialog();
    await waitFor(() => expect(screen.getByRole("combobox", { name: "finding anchor" })).toHaveProperty("disabled", false));
    expect(screen.getByLabelText("Derived embargo date").textContent).toContain(derivedEmbargoDate(TRACK, undefined) ?? "");

    fireEvent.click(screen.getByRole("button", { name: "Create disclosure" }));
    expect(await screen.findByText("Select a finding anchor. Exactly one anchor is required.")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);

    await user.click(screen.getByRole("combobox", { name: "finding anchor" }));
    await user.click(await screen.findByRole("option", { name: /parse_packet/ }));
    await user.click(screen.getByRole("combobox", { name: "severity" }));
    await user.click(await screen.findByRole("option", { name: "High" }));
    fireEvent.change(screen.getByLabelText("embargo override days"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Notes"), { target: { value: " coordinated release " } });
    fireEvent.click(screen.getByRole("button", { name: "Create disclosure" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    const createCall = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(createCall).toBeDefined();
    const payload = JSON.parse(String(createCall?.[1]?.body));
    expect(payload).toEqual({
      finding_id: "finding-1",
      track_id: "vendor_direct",
      workspace_id: "ws-1",
      poc_tier: "working_poc",
      severity_rating: "high",
      embargo_days_override: 0,
      notes: "coordinated release",
    });
    expect(payload).not.toHaveProperty("investigation_id");
  });

  it("switches to one investigation picker and omits finding_id from the payload", async () => {
    const user = userEvent.setup();
    const fetchMock = stubDisclosureApi();
    const onClose = renderDialog();
    await user.click(await screen.findByRole("radio", { name: "Investigation" }));
    expect(screen.queryByRole("combobox", { name: "finding anchor" })).toBeNull();

    await user.click(await screen.findByRole("combobox", { name: "investigation anchor" }));
    await user.click(await screen.findByRole("option", { name: /Parser investigation/ }));
    fireEvent.click(screen.getByRole("button", { name: "Create disclosure" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    const createCall = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    const payload = JSON.parse(String(createCall?.[1]?.body));
    expect(payload).toMatchObject({ investigation_id: "inv-1", track_id: "vendor_direct", workspace_id: "ws-1" });
    expect(payload).not.toHaveProperty("finding_id");
    expect(payload).not.toHaveProperty("embargo_days_override");
  });
});
