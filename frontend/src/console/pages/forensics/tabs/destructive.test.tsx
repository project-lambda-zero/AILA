import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JSX } from "react";

import { DirectivesTab } from "./directives";
import { SolidEvidenceTab } from "./solidEvidence";
import { SuppressionsTab } from "./suppressions";
import { WriteupsTab } from "./writeups";

interface DestructiveCase {
  endpoint: string;
  row: Record<string, unknown>;
  recordName: string;
  recordId: string;
  action: string;
  renderTab: () => JSX.Element;
}

const tabProps = { projectId: "p1", onOpenInvestigation: () => {} };
const CASES: DestructiveCase[] = [
  {
    endpoint: "/writeups",
    row: {
      id: "writeup-1",
      investigation_id: "inv-1",
      title: "Persistence timeline",
      content_markdown: "Evidence",
      methodology: "Timeline review",
      artifacts_referenced: ["artifact-1"],
      created_at: "2026-01-01T00:00:00Z",
    },
    recordName: "Persistence timeline",
    recordId: "writeup-1",
    action: "delete",
    renderTab: () => <WriteupsTab {...tabProps} />,
  },
  {
    endpoint: "/solid-evidence",
    row: {
      id: "solid-1",
      question: "How did it persist?",
      answer: "RunOnce",
      verdict: "true",
      confidence: "high",
      source_investigation_id: "inv-1",
      primary_artifact: "artifact-1",
      corroboration: [],
      tagged_by: "analyst",
      tagged_at: "2026-01-01T00:00:00Z",
      notes: "Verified",
    },
    recordName: "How did it persist?",
    recordId: "solid-1",
    action: "delete",
    renderTab: () => <SolidEvidenceTab {...tabProps} />,
  },
  {
    endpoint: "/findings/suppressions",
    row: {
      id: "suppression-1",
      fingerprint: "fp-1",
      artifact_type: "prefetch",
      executable: "bad.exe",
      path: "C:\\Temp\\bad.exe",
      name: "bad.exe",
      finding_user: "user",
      reasons: ["known-good"],
      notes: "Verified",
      suppressed_by: "analyst",
      suppressed_at: "2026-01-01T00:00:00Z",
    },
    recordName: "bad.exe",
    recordId: "suppression-1",
    action: "delete",
    renderTab: () => <SuppressionsTab {...tabProps} />,
  },
  {
    endpoint: "/directives",
    row: {
      id: "directive-1",
      investigation_id: null,
      text: "Verify persistence evidence",
      created_by: "analyst",
      created_at: "2026-01-01T00:00:00Z",
      resolved_at: null,
      active: true,
      verdict: null,
      strategy_family: null,
      required_artifact: null,
    },
    recordName: "Verify persistence evidence",
    recordId: "directive-1",
    action: "deactivate",
    renderTab: () => <DirectivesTab {...tabProps} />,
  },
];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("forensics destructive confirmations", () => {
  it.each(CASES)("$endpoint names the record, honors decline, and sends only a confirmed DELETE", async ({ endpoint, row, recordName, recordId, action, renderTab }) => {
    const calls: { url: string; method: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      return new Response(JSON.stringify({ data: method === "DELETE" ? {} : [row] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}>{renderTab()}</QueryClientProvider>);

    const actionButton = await screen.findByRole("button", { name: action });
    fireEvent.click(actionButton);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain(recordName);
    expect(dialog.textContent).toContain(recordId);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);

    fireEvent.click(actionButton);
    fireEvent.click(await screen.findByRole("button", { name: `Confirm ${action}` }));
    await waitFor(() => expect(calls.some((call) => call.method === "DELETE" && call.url.includes(endpoint) && call.url.includes(recordId))).toBe(true));
    client.clear();
  });
});
