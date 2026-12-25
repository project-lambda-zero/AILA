import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InvestigationSubView } from "./InvestigationSubView";

const DETAIL = {
  id: "inv-1",
  project_id: "p1",
  question: "How did it persist?",
  status: "running",
  attempts_used: 1,
  max_attempts: 10,
  final_answer: null,
  confidence: null,
  parent_investigation_id: null,
  steps: [],
  needs_reap: true,
  needs_reap_reason: "worker settled",
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window.navigator, "clipboard");
});

describe("InvestigationSubView recovery and output controls", () => {
  it("names the investigation and sends cancel/recovery only after confirmation", async () => {
    const posts: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST") posts.push(url);
      const data = url.endsWith("/panel")
        ? { investigation_id: "inv-1", branches: [], outcomes: [], messages: [] }
        : url.endsWith("/investigations/inv-1")
          ? DETAIL
          : [];
      return new Response(JSON.stringify({ data }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <InvestigationSubView projectId="p1" investigationId="inv-1" onBackToTabs={() => {}} />
      </QueryClientProvider>,
    );

    const cancel = await screen.findByRole("button", { name: "cancel" });
    expect(screen.getByText(/Recovery needed: worker settled/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("zombie:");
    fireEvent.click(cancel);
    const cancelDialog = await screen.findByRole("alertdialog");
    expect(cancelDialog.textContent).toContain("How did it persist?");
    expect(cancelDialog.textContent).toContain("inv-1");
    expect(posts).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(posts).toEqual([]);

    fireEvent.click(cancel);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm cancel" }));
    await waitFor(() => expect(posts.some((url) => url.endsWith("/cancel"))).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "mark as failed" }));
    const recoveryDialog = await screen.findByRole("alertdialog");
    expect(recoveryDialog.textContent).toContain("How did it persist?");
    expect(recoveryDialog.textContent).toContain("Recorded evidence is not deleted");
    fireEvent.click(screen.getByRole("button", { name: "Confirm mark as failed" }));
    await waitFor(() => expect(posts.some((url) => url.endsWith("/reap"))).toBe(true));
    client.clear();
  });

  it("copies, wraps, and expands long workbench output", async () => {
    const stdout = "analysis-result-".repeat(80);
    const detail = {
      ...DETAIL,
      status: "completed",
      needs_reap: false,
      needs_reap_reason: null,
      steps: [{
        id: "step-1",
        step_number: 1,
        action: "tool_run",
        script_content: null,
        command: "inspect evidence",
        stdout,
        stderr: null,
        exit_code: 0,
        reasoning: "Check the recovered output.",
        created_at: null,
        contract: null,
        hypotheses: [],
        rejected: [],
        observables: null,
        provenance: null,
        expected_observation: null,
        submitted: true,
      }],
    };
    const writeText = vi.fn(async () => {});
    Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: { writeText } });
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      const data = url.endsWith("/panel")
        ? { investigation_id: "inv-1", branches: [], outcomes: [], messages: [] }
        : url.endsWith("/investigations/inv-1") ? detail : [];
      return new Response(JSON.stringify({ data }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <InvestigationSubView projectId="p1" investigationId="inv-1" onBackToTabs={() => {}} />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /step 1/ }));
    const output = screen.getByLabelText("stdout output");
    fireEvent.click(screen.getByRole("button", { name: "Copy stdout" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(stdout));

    fireEvent.click(screen.getByRole("button", { name: "Enable wrapping for stdout" }));
    expect(output.classList.contains("forensics-code-wrap")).toBe(true);
    expect(screen.getByRole("button", { name: "Disable wrapping for stdout" }).getAttribute("aria-pressed")).toBe("true");

    const expand = screen.getByRole("button", { name: "Expand stdout" });
    fireEvent.click(expand);
    expect(output.classList.contains("forensics-code-expanded")).toBe(true);
    expect(screen.getByRole("button", { name: "Collapse stdout" }).getAttribute("aria-expanded")).toBe("true");
    client.clear();
  });
});
