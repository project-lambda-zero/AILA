import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EvidenceGraphPanel } from "./EvidenceGraphPanel";

const observableKey = "audit_mcp.read_function.source.decode";

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <EvidenceGraphPanel pane={{ focused: false }} invId="inv-1" />
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("VR evidence graph", () => {
  it("requests the selected layout and fetches full observable content on click", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === "/vr/investigations/inv-1/evidence-graph") {
        const layout = url.searchParams.get("layout") ?? "concentric";
        return response({
          data: {
            investigation_id: "inv-1",
            layout,
            nodes: [
              { id: "inv:inv-1", kind: "investigation", label: "Investigation", state: "running", x: 0, y: 0, attributes: {} },
              { id: `evidence:${observableKey}`, kind: "evidence", label: "read_function: decode", state: "", x: 300, y: 100, attributes: { observable_key: observableKey } },
            ],
            edges: [],
          },
        });
      }
      if (url.pathname === "/vr/investigations/inv-1/observable") {
        expect(url.searchParams.get("key")).toBe(observableKey);
        return response({ data: { key: observableKey, branch_id: "branch-1", value: { function: "decode", source: "Full function body" } } });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    if (!HTMLDialogElement.prototype.showModal) {
      Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
        configurable: true,
        value(this: HTMLDialogElement) { this.setAttribute("open", ""); },
      });
    }

    renderPanel();
    await screen.findByRole("button", { name: "Inspect read_function: decode" });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("layout=concentric");

    await user.selectOptions(screen.getByLabelText("Evidence graph layout"), "radial");
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).includes("layout=radial"))).toBe(true));
    await user.click(await screen.findByRole("button", { name: "Inspect read_function: decode" }));

    expect(await screen.findByText("Full function body")).toBeInTheDocument();
    expect(screen.getByText("Recorded by branch branch-1")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes(`/observable?key=${encodeURIComponent(observableKey)}`))).toBe(true);
  });
});
