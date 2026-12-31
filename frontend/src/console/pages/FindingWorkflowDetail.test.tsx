import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FindingWorkflowDetail } from "./FindingWorkflowDetail";

function workflow(findingId: string) {
  return {
    finding_id: findingId,
    current_state: "verified",
    history: [
      { id: `${findingId}-1`, finding_id: findingId, module_id: "platform", current_state: "investigating", previous_state: "new", transitioned_by: "operator-a", notes: "First review", created_at: "2026-12-25T09:00:00Z" },
      { id: `${findingId}-2`, finding_id: findingId, module_id: "platform", current_state: "verified", previous_state: "investigating", transitioned_by: "operator-b", notes: "Evidence confirmed", created_at: "2026-12-25T10:00:00Z" },
    ],
  };
}

function envelope(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(status === 200 ? { data: value } : value), { status, headers: { "Content-Type": "application/json" } });
}

function renderDetail(row: Record<string, unknown>): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><FindingWorkflowDetail row={row} /></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each([
  { host: "VR", id: "vr-finding-1", row: { id: "vr-finding-1", workflow_state: "investigating", crash_type: "overflow_heap" } },
  { host: "malware", id: "malware-finding-1", row: { id: "malware-finding-1", workflow_state: "investigating", kind: "persistence" } },
])("FindingWorkflowDetail $host host", ({ id, row }) => {
  it("shows the finding record, current state, and chronological history", async () => {
    const fetchMock = vi.fn().mockResolvedValue(envelope(workflow(id)));
    vi.stubGlobal("fetch", fetchMock);
    renderDetail(row);

    const history = await screen.findByRole("list", { name: "Workflow transition history" });
    const items = within(history).getAllByRole("listitem");
    expect(items[0].textContent).toContain("new → investigating");
    expect(items[0].textContent).toContain("First review");
    expect(items[1].textContent).toContain("investigating → verified");
    expect(items[1].textContent).toContain("Evidence confirmed");
    const section = screen.getByRole("region", { name: "Finding workflow history" });
    expect(within(section).getByText("Verified")).toBeTruthy();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`http://localhost:8000/findings/${id}/workflow`);
  });

  it("keeps the record visible when workflow history fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(envelope({ detail: `${id} history failed` }, 500)));
    renderDetail(row);

    expect(await screen.findByText("The service could not complete the request (HTTP 500).")).toBeTruthy();
    expect(screen.queryByText(`${id} history failed`)).toBeNull();
    expect(screen.getByText("workflow state")).toBeTruthy();
  });
});
