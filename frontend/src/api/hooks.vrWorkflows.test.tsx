import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  useAttachVrInvestigationTarget,
  useDetachVrInvestigationTarget,
  useVrEvidenceGraph,
  useVrInvestigationTargets,
  useVrObservable,
} from "./hooks";

const ID = "inv-vr-1";
const clients: QueryClient[] = [];
type FetchInput = RequestInfo | URL;

function requestUrl(input: FetchInput): URL {
  if (typeof input === "string") return new URL(input);
  if (input instanceof URL) return input;
  return new URL(input.url);
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data }), { status, headers: { "Content-Type": "application/json" } });
}

function renderWithClient<T>(hook: () => T) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(client);
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { ...renderHook(hook, { wrapper }), client };
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("VR evidence API clients", () => {
  it("requests the selected graph layout and an encoded observable key with branch context", async () => {
    const fetchMock = vi.fn((input: FetchInput): Promise<Response> => {
      const url = requestUrl(input);
      if (url.pathname === `/vr/investigations/${ID}/evidence-graph`) {
        expect(url.searchParams.get("layout")).toBe("grid");
        return Promise.resolve(jsonResponse({ investigation_id: ID, layout: "grid", nodes: [], edges: [] }));
      }
      if (url.pathname === `/vr/investigations/${ID}/observable`) {
        expect(url.searchParams.get("key")).toBe("audit_mcp.read_function.source.fn name?=/x");
        expect(url.searchParams.get("branch_id")).toBe("branch/one");
        return Promise.resolve(jsonResponse({ key: "audit_mcp.read_function.source.fn name?=/x", branch_id: "branch/one", value: "full source" }));
      }
      return Promise.resolve(jsonResponse({ detail: "unexpected" }, 404));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderWithClient(() => ({
      graph: useVrEvidenceGraph(ID, "grid"),
      observable: useVrObservable(ID, "audit_mcp.read_function.source.fn name?=/x", "branch/one"),
    }));

    await waitFor(() => {
      expect(result.current.graph.error).toBeNull();
      expect(result.current.observable.error).toBeNull();
      expect(result.current.graph.isSuccess && result.current.observable.isSuccess).toBe(true);
    });
    expect(result.current.graph.data?.layout).toBe("grid");
    expect(result.current.observable.data?.value).toBe("full source");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("VR investigation target API clients", () => {
  it("lists, attaches with the exact contract body, detaches, and invalidates link and graph queries", async () => {
    const link = {
      id: "link-1",
      investigation_id: ID,
      target_id: "tgt/secondary",
      role: "comparison",
      rationale: "Compare the patched fork",
      attached_at: "2026-12-25T00:00:00Z",
    };
    const fetchMock = vi.fn((input: FetchInput, init?: RequestInit): Promise<Response> => {
      const path = requestUrl(input).pathname;
      const method = init?.method ?? "GET";
      if (path === `/vr/investigations/${ID}/targets` && method === "GET") return Promise.resolve(jsonResponse([]));
      if (path === `/vr/investigations/${ID}/targets` && method === "POST") return Promise.resolve(jsonResponse(link, 201));
      if (path === `/vr/investigations/${ID}/targets/${encodeURIComponent("tgt/secondary")}` && method === "DELETE") return Promise.resolve(new Response(null, { status: 204 }));
      return Promise.resolve(jsonResponse({ detail: `unexpected ${method} ${path}` }, 404));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { result, client } = renderWithClient(() => ({
      links: useVrInvestigationTargets(ID),
      attach: useAttachVrInvestigationTarget(ID),
      detach: useDetachVrInvestigationTarget(ID),
    }));
    await waitFor(() => expect(result.current.links.isSuccess).toBe(true));
    const invalidate = vi.spyOn(client, "invalidateQueries");

    await act(async () => {
      await result.current.attach.mutateAsync({ target_id: "tgt/secondary", role: "comparison", rationale: "Compare the patched fork" });
    });
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ target_id: "tgt/secondary", role: "comparison", rationale: "Compare the patched fork" });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["vr", "investigation-targets", ID] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["vr", "evidence-graph", ID] });

    await act(async () => {
      await result.current.detach.mutateAsync("tgt/secondary");
    });
    const remove = fetchMock.mock.calls.find(([, init]) => init?.method === "DELETE");
    expect(remove).toBeDefined();
    if (!remove) throw new Error("DELETE request was not issued");
    expect(requestUrl(remove[0]).pathname).toBe(`/vr/investigations/${ID}/targets/${encodeURIComponent("tgt/secondary")}`);
    expect(remove[1]?.body).toBeUndefined();
  });
});
