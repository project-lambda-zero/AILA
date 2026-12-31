import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JSX } from "react";

import type { ForensicsFinding } from "../../../api/forensics";
import {
  DirectiveCreateForm,
  InvestigateForm,
  RerunForm,
  SuppressFindingForm,
  TagInvestigationForm,
} from "./forms";

const FINDING: ForensicsFinding = {
  fingerprint: "fp-1",
  artifact_type: "prefetch",
  artifact_family: "execution",
  source_tool: "disk",
  suspicious_reasons: ["unsigned"],
  executable: "bad.exe",
  path: "C:\\Temp\\bad.exe",
  name: "bad.exe",
  user: "analyst",
  last_run: null,
  run_count: 1,
  occurrences: 1,
  workflow_state: "new",
  raw_record: {},
};

const FORM_CASES: { title: string; renderForm: (onClose: () => void) => JSX.Element }[] = [
  {
    title: "ask a question",
    renderForm: (onClose) => <InvestigateForm projectId="p1" onClose={onClose} onCreated={() => {}} />,
  },
  {
    title: "new directive",
    renderForm: (onClose) => <DirectiveCreateForm projectId="p1" onClose={onClose} />,
  },
  {
    title: "Suppress finding",
    renderForm: (onClose) => <SuppressFindingForm projectId="p1" row={FINDING} onClose={onClose} />,
  },
  {
    title: "tag investigation as solid evidence",
    renderForm: (onClose) => <TagInvestigationForm projectId="p1" investigationId="inv-1" onClose={onClose} />,
  },
  {
    title: "rerun investigation",
    renderForm: (onClose) => <RerunForm projectId="p1" investigationId="inv-1" onClose={onClose} />,
  },
];

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("forensics modal family", () => {
  it.each(FORM_CASES)("$title is named, modal, and initially focused", async ({ title, renderForm }) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        {renderForm(() => {})}
      </QueryClientProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: title });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: `Close ${title}` })));
    client.clear();
  });

  it.each([
    ["Confirmed evidence", "true"],
    ["Analyst-verified negative", "false"],
  ])("serializes %s to the backend boolean", async (label, verdict) => {
    const posts: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_input: string | URL, init?: RequestInit) => {
      if (init?.method === "POST") posts.push(String(init.body));
      return new Response(JSON.stringify({ data: init?.method === "POST" ? {} : [] }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TagInvestigationForm projectId="p1" investigationId="inv-1" onClose={() => {}} />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("radio", { name: label }));
    fireEvent.click(screen.getByRole("button", { name: "Save evidence classification" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(JSON.parse(posts[0]).verdict).toBe(verdict);
    client.clear();
  });

  it("requires a specific duplicate suppression reason without calling it a false positive", async () => {
    const posts: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_input: string | URL, init?: RequestInit) => {
      if (init?.method === "POST") posts.push(String(init.body));
      return new Response(JSON.stringify({ data: {} }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SuppressFindingForm projectId="p1" row={FINDING} onClose={() => {}} />
      </QueryClientProvider>,
    );
    const dialog = await screen.findByRole("dialog", { name: "Suppress finding" });
    expect(dialog.getAttribute("aria-label") ?? "").not.toContain("false-positive");
    fireEvent.click(screen.getByRole("button", { name: "Suppress finding" }));
    expect(await screen.findByText("Select at least one specific suppression reason.")).toBeTruthy();
    expect(posts).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "+ duplicate" }));
    fireEvent.click(screen.getByRole("button", { name: "Suppress finding" }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(JSON.parse(posts[0]).reasons).toEqual(["duplicate"]);
    client.clear();
  });
});
