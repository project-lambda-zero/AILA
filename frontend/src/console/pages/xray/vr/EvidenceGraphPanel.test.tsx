import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EvidenceGraphPanel } from "./EvidenceGraphPanel";

const ID = "inv-graph-1";
const GRAPH_PATH = `/vr/investigations/${ID}/evidence-graph`;
const clients: QueryClient[] = [];
type FetchInput = RequestInfo | URL;

function requestUrl(input: FetchInput): URL {
  if (typeof input === "string") return new URL(input);
  if (input instanceof URL) return input;
  return new URL(input.url);
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(status >= 400 ? data : { data }), { status, headers: { "Content-Type": "application/json" } });
}

function emptyGraph() {
  return { investigation_id: ID, layout: "concentric", nodes: [], edges: [] };
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(client);
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return render(<EvidenceGraphPanel pane={{ focused: false }} invId={ID} />, { wrapper });
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("VR evidence graph states", () => {
  it("shows loading and then a genuine empty state", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(jsonResponse(emptyGraph()))));
    renderPanel();
    expect(screen.getByText("loading evidence graph…")).toBeTruthy();

    expect(await screen.findByText("No evidence has been recorded for this investigation.")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("surfaces ownership errors and retries the same VR graph route", async () => {
    let allowed = false;
    const fetchMock = vi.fn((input: FetchInput) => {
      expect(requestUrl(input).pathname).toBe(GRAPH_PATH);
      return Promise.resolve(allowed ? jsonResponse(emptyGraph()) : jsonResponse({ detail: "investigation belongs to another team" }, 403));
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPanel();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load evidence graph");
    expect(alert.textContent).toContain("investigation belongs to another team");
    allowed = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry evidence graph" }));
    expect(await screen.findByText("No evidence has been recorded for this investigation.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("VR evidence observable drill-down", () => {
  it("selects evidence, traverses connections, and fetches the full observable by key", async () => {
    const graph = {
      investigation_id: ID,
      layout: "concentric",
      nodes: [
        { id: "hypothesis:h1", kind: "hypothesis", label: "h1: unchecked size", state: "live", x: 0, y: 0, attributes: { claim: "unchecked size" } },
        { id: "evidence:audit_mcp.read_function.source.parse", kind: "evidence", label: "read_function: parse", state: "", x: 300, y: 0, attributes: { observable_key: "audit_mcp.read_function.source.parse", tool: "read_function" } },
      ],
      edges: [{ source: "evidence:audit_mcp.read_function.source.parse", target: "hypothesis:h1", kind: "supports", attributes: {} }],
    };
    const fetchMock = vi.fn((input: FetchInput) => {
      const url = requestUrl(input);
      if (url.pathname === GRAPH_PATH) return Promise.resolve(jsonResponse(graph));
      if (url.pathname === `/vr/investigations/${ID}/observable`) {
        expect(url.searchParams.get("key")).toBe("audit_mcp.read_function.source.parse");
        return Promise.resolve(jsonResponse({ key: "audit_mcp.read_function.source.parse", branch_id: "branch-1", value: "static int parse(void) { return size; }" }));
      }
      return Promise.resolve(jsonResponse({ detail: "unexpected" }, 404));
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Inspect evidence read_function: parse" }));
    expect((await screen.findByLabelText("Observable value")).textContent).toContain("static int parse");
    expect(screen.getByText("source branch: branch-1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "supports · h1: unchecked size" }));
    expect((await screen.findByLabelText("hypothesis details")).textContent).toContain("h1: unchecked size");
    await waitFor(() => expect(fetchMock.mock.calls.filter(([input]) => requestUrl(input).pathname.endsWith("/observable"))).toHaveLength(1));
  });
});
