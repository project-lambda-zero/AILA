import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import VRInvestigationSettings from "./VRInvestigationSettings";

const ID = "inv-settings-1";
const clients: QueryClient[] = [];
type FetchInput = RequestInfo | URL;

const INVESTIGATION = {
  id: ID,
  title: "Source comparison",
  target_id: "tgt-primary",
  workspace_id: "ws-1",
  status: "running",
};
const TARGETS = [
  { id: "tgt-primary", display_name: "Vulnerable source", kind: "source_repo", workspace_id: "ws-1" },
  { id: "tgt-secondary", display_name: "Patched fork", kind: "source_repo", workspace_id: "ws-1" },
];
const LINK = {
  id: "link-1",
  investigation_id: ID,
  target_id: "tgt-secondary",
  role: "comparison",
  rationale: "Compare the patched fork",
  attached_at: null,
};

function requestUrl(input: FetchInput): URL {
  if (typeof input === "string") return new URL(input);
  if (input instanceof URL) return input;
  return new URL(input.url);
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(status >= 400 ? data : { data }), { status, headers: { "Content-Type": "application/json" } });
}

function renderSettings() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(client);
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return render(<VRInvestigationSettings investigationId={ID} />, { wrapper });
}

function stubInvestigationRoutes(
  attached: () => boolean,
  onPost?: (body: unknown, attempts: number) => Response | undefined,
  onDetach?: () => void,
) {
  let attachAttempts = 0;
  const fetchMock = vi.fn((input: FetchInput, init?: RequestInit): Promise<Response> => {
    const url = requestUrl(input);
    const method = init?.method ?? "GET";
    if (url.pathname === `/vr/investigations/${ID}` && method === "GET") return Promise.resolve(jsonResponse(INVESTIGATION));
    if (url.pathname === "/vr/targets" && method === "GET") {
      expect(url.searchParams.get("workspace_id")).toBe("ws-1");
      return Promise.resolve(jsonResponse(TARGETS));
    }
    if (url.pathname === `/vr/investigations/${ID}/targets` && method === "GET") return Promise.resolve(jsonResponse(attached() ? [LINK] : []));
    if (url.pathname === `/vr/investigations/${ID}/targets` && method === "POST") {
      attachAttempts += 1;
      const override = onPost?.(JSON.parse(String(init?.body)), attachAttempts);
      if (override) return Promise.resolve(override);
      return Promise.resolve(jsonResponse(LINK, 201));
    }
    if (url.pathname === `/vr/investigations/${ID}/targets/tgt-secondary` && method === "DELETE") {
      onDetach?.();
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    return Promise.resolve(jsonResponse({ detail: `unexpected ${method} ${url.pathname}` }, 404));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("VR investigation target settings", () => {
  it("shows loading and empty states, uses real workspace targets, surfaces conflicts, and attaches", async () => {
    let attached = false;
    const user = userEvent.setup();
    const fetchMock = stubInvestigationRoutes(
      () => attached,
      (_body, attempts) => {
        if (attempts === 1) return jsonResponse({ detail: "target is already attached by another operator" }, 409);
        attached = true;
        return undefined;
      },
    );
    renderSettings();

    expect(screen.getByText("loading investigation…")).toBeTruthy();
    expect(await screen.findByText("No secondary targets attached.")).toBeTruthy();
    await user.click(screen.getByRole("combobox", { name: "target" }));
    expect(screen.queryByRole("option", { name: /Vulnerable source/ })).toBeNull();
    await user.click(await screen.findByRole("option", { name: "Patched fork · source_repo" }));
    await user.type(screen.getByLabelText("rationale"), "Compare the patched fork");
    await user.click(screen.getByRole("button", { name: "attach" }));
    expect(await screen.findByText("Could not attach target")).toBeTruthy();
    expect(screen.getByText("target is already attached by another operator")).toBeTruthy();

    attached = true;
    await user.click(screen.getByRole("button", { name: "attach" }));
    expect(await screen.findByText("Patched fork")).toBeTruthy();
    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(posts[1][1]?.body))).toEqual({ target_id: "tgt-secondary", role: "comparison", rationale: "Compare the patched fork" });
  });

  it("requires detach confirmation before deleting only the VR investigation link", async () => {
    let attached = true;
    const user = userEvent.setup();
    const fetchMock = stubInvestigationRoutes(() => attached, undefined, () => { attached = false; });
    renderSettings();

    await user.click(await screen.findByRole("button", { name: "detach" }));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    await user.click(screen.getByRole("button", { name: "confirm detach" }));

    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(true));
    expect(await screen.findByText("No secondary targets attached.")).toBeTruthy();
    const remove = fetchMock.mock.calls.find(([, init]) => init?.method === "DELETE");
    expect(remove).toBeDefined();
    if (!remove) throw new Error("DELETE request was not issued");
    expect(requestUrl(remove[0]).pathname).toBe(`/vr/investigations/${ID}/targets/tgt-secondary`);
  });
});
