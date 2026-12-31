import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import SastAuditResults from "./SastAuditResults";

function json(data: unknown): Response {
  return new Response(JSON.stringify({ data, meta: {} }), { status: 200, headers: { "content-type": "application/json" } });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function visibleRowValues(attribute: "data-skill-id" | "data-investigation-id"): string[] {
  const table = screen.getByRole("table", { name: "SAST prepared skill results" });
  return Array.from(table.querySelectorAll<HTMLTableRowElement>("tbody tr"), (row) => row.getAttribute(attribute) ?? "");
}

function visibleSkillTitles(): string[] {
  const table = screen.getByRole("table", { name: "SAST prepared skill results" });
  return Array.from(table.querySelectorAll<HTMLTableRowElement>("tbody tr"), (row) => within(row).getAllByRole("button")[0]?.textContent ?? "");
}

const SORT_ROWS = [
  { skill_id: "skill-z", title: "Zulu", phase: "detection", investigation_id: "inv-z", status: "running", outcome_kind: null, summary: null },
  { skill_id: "skill-a", title: "Alpha", phase: "analysis", investigation_id: "inv-a", status: "completed", outcome_kind: "assessment_report", confidence: "high", summary: "Alpha evidence" },
  { skill_id: "skill-b", title: "Bravo", phase: "analysis", investigation_id: "inv-b", status: "completed", outcome_kind: "verification_report", confidence: "low", summary: "Bravo evidence" },
  { skill_id: "skill-m", title: "Missing", phase: "report", investigation_id: "inv-m", status: "created", outcome_kind: null, summary: null },
];

function renderSortableResults(rows: Array<Record<string, unknown>> = SORT_ROWS) {
  const fetchMock = vi.fn(async (input: string | URL) => {
    const path = new URL(String(input)).pathname;
    if (path === "/vr/investigations") return json([{ id: "sast-parent", kind: "sast_audit" }]);
    if (path.endsWith("/sast-audit-aggregate")) return json({
      parent_status: "running",
      status_counts: {},
      results: rows,
    });
    throw new Error(`Unexpected ${path}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><SastAuditResults targetId="source-1" onOpenXray={vi.fn()} /></QueryClientProvider>);
  return fetchMock;
}

describe("SastAuditResults", () => {
  it("renders the staged prepared list and opens a skill investigation", async () => {
    const onOpen = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === "/vr/investigations") return json([{ id: "sast-parent", kind: "sast_audit" }]);
      if (path.endsWith("/sast-audit-aggregate")) return json({
        parent_status: "running",
        status_counts: { running: 14, completed: 1, created: 1 },
        results: [
          { skill_id: "sast-analysis", title: "Codebase analysis", phase: "analysis", investigation_id: "analysis-1", status: "completed", outcome_kind: "assessment_report", confidence: "high", summary: "Architecture mapped" },
          { skill_id: "sast-sqli", title: "SQL injection", phase: "detection", investigation_id: "sqli-1", status: "running" },
          { skill_id: "sast-report", title: "Consolidated report", phase: "report", investigation_id: "report-1", status: "created" },
        ],
      });
      throw new Error(`Unexpected ${path}`);
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><SastAuditResults targetId="source-1" onOpenXray={onOpen} /></QueryClientProvider>);
    expect(await screen.findByText("Architecture mapped")).toBeTruthy();
    expect(screen.getByText("3 skills · 1 detectors")).toBeTruthy();
    expect(screen.getByRole("region", { name: "SAST prepared skill results" }).tabIndex).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "SQL injection" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "sqli-1", target_id: "source-1" }));
  });

  it("shows a parent request failure instead of empty and recovers with Retry", async () => {
    let parentRequests = 0;
    const fetchMock = vi.fn(async (input: string | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === "/vr/investigations") {
        parentRequests += 1;
        if (parentRequests === 1) throw new Error("Parent service unavailable");
        return json([{ id: "sast-parent", kind: "sast_audit" }]);
      }
      if (path.endsWith("/sast-audit-aggregate")) return json({
        parent_status: "completed",
        status_counts: { completed: 1 },
        results: [
          { skill_id: "sast-analysis", title: "Recovered analysis", phase: "analysis", investigation_id: "analysis-1", status: "completed", outcome_kind: "assessment_report", confidence: "high", summary: "Retry recovered results" },
        ],
      });
      throw new Error(`Unexpected ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><SastAuditResults targetId="source-1" onOpenXray={vi.fn()} /></QueryClientProvider>);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load prepared SAST audits: Parent service unavailable");
    expect(screen.queryByText("No SAST prepared audit has been dispatched for this source target.")).toBeNull();
    expect(parentRequests).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Retry recovered results")).toBeTruthy();
    expect(screen.getByRole("table", { name: "SAST prepared skill results" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Recovered analysis" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(parentRequests).toBe(2);
  });

  it("shows an aggregate alert and retries the same aggregate query", async () => {
    let aggregateRequests = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === "/vr/investigations") return json([{ id: "sast-parent", kind: "sast_audit" }]);
      if (path.endsWith("/sast-audit-aggregate")) {
        aggregateRequests += 1;
        if (aggregateRequests === 1) throw new Error("Aggregate service unavailable");
        return json({
          parent_status: "completed",
          status_counts: { completed: 1 },
          results: [{ skill_id: "sast-analysis", title: "Recovered aggregate", phase: "analysis", investigation_id: "analysis-1", status: "completed" }],
        });
      }
      throw new Error(`Unexpected ${path}`);
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><SastAuditResults targetId="source-1" onOpenXray={vi.fn()} /></QueryClientProvider>);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The SAST audit aggregate could not be loaded.");
    expect(alert.textContent).toContain("Aggregate service unavailable");
    expect(screen.queryByRole("table", { name: "SAST prepared skill results" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Recovered aggregate")).toBeTruthy();
    expect(screen.getByRole("table", { name: "SAST prepared skill results" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(aggregateRequests).toBe(2);
  });

  it.each([
    ["missing envelope", null],
    ["non-array results", { parent_status: "completed", status_counts: {}, results: {} }],
    ["negative status counts", { parent_status: "completed", status_counts: { running: -1 }, results: [] }],
    ["malformed result row", { parent_status: "completed", status_counts: {}, results: [{ title: "Missing identifiers" }] }],
    ["malformed related location", {
      parent_status: "completed",
      status_counts: {},
      results: [{ skill_id: "skill-1", title: "Analysis", phase: "analysis", investigation_id: "inv-1", status: "completed" }],
      diagnostics: [{
        id: "diag-1", skill_id: "skill-1", investigation_id: "inv-1", outcome_id: "outcome-1",
        path: "src/example.ts", severity: "error", code: "E1", message: "Problem", related_locations: [{}],
      }],
    }],
  ])("rejects a %s instead of presenting empty results", async (_label, aggregate) => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === "/vr/investigations") return json([{ id: "sast-parent", kind: "sast_audit" }]);
      if (path.endsWith("/sast-audit-aggregate")) return json(aggregate);
      throw new Error(`Unexpected ${path}`);
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><SastAuditResults targetId="source-1" onOpenXray={vi.fn()} /></QueryClientProvider>);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Malformed SAST audit aggregate:");
    expect(screen.queryByText("No SAST skill results")).toBeNull();
    expect(screen.queryByRole("table", { name: "SAST prepared skill results" })).toBeNull();
  });

  it("renders a successful zero-result aggregate as an empty state, not an empty table", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === "/vr/investigations") return json([{ id: "sast-parent", kind: "sast_audit" }]);
      if (path.endsWith("/sast-audit-aggregate")) return json({ parent_status: "completed", status_counts: {}, results: [] });
      throw new Error(`Unexpected ${path}`);
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><SastAuditResults targetId="source-1" onOpenXray={vi.fn()} /></QueryClientProvider>);

    expect(await screen.findByText("No SAST skill results")).toBeTruthy();
    expect(screen.getByText("The prepared audit returned no skill investigation results.")).toBeTruthy();
    expect(screen.getByText("0 skills · 0 detectors")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open code workbench (0 problems)" })).toBeTruthy();
    expect(screen.queryByRole("table", { name: "SAST prepared skill results" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    { label: "Phase", ascending: ["skill-a", "skill-b", "skill-z", "skill-m"], descending: ["skill-m", "skill-z", "skill-a", "skill-b"] },
    { label: "Skill", ascending: ["skill-a", "skill-b", "skill-m", "skill-z"], descending: ["skill-z", "skill-m", "skill-b", "skill-a"] },
    { label: "State", ascending: ["skill-a", "skill-b", "skill-m", "skill-z"], descending: ["skill-z", "skill-m", "skill-a", "skill-b"] },
    { label: "Outcome", ascending: ["skill-a", "skill-b", "skill-m", "skill-z"], descending: ["skill-b", "skill-a", "skill-m", "skill-z"] },
    { label: "Evidence summary", ascending: ["skill-a", "skill-b", "skill-m", "skill-z"], descending: ["skill-b", "skill-a", "skill-m", "skill-z"] },
  ])("sorts $label ascending, descending, and cleared without refetching", async ({ label, ascending, descending }) => {
    const fetchMock = renderSortableResults();
    await screen.findByRole("button", { name: "Zulu" });
    const table = screen.getByRole("table", { name: "SAST prepared skill results" });
    const sortButton = screen.getByRole("button", { name: `Sort by ${label}` });
    const header = sortButton.closest("th");
    const requestCount = fetchMock.mock.calls.length;

    fireEvent.click(sortButton);
    expect(visibleRowValues("data-skill-id")).toEqual(ascending);
    expect(header?.getAttribute("aria-sort")).toBe("ascending");

    fireEvent.click(sortButton);
    expect(visibleRowValues("data-skill-id")).toEqual(descending);
    expect(header?.getAttribute("aria-sort")).toBe("descending");
    if (label === "Outcome" || label === "Evidence summary") {
      expect(visibleRowValues("data-skill-id").slice(-2)).toEqual(["skill-m", "skill-z"]);
    }

    fireEvent.click(sortButton);
    expect(visibleRowValues("data-skill-id")).toEqual(["skill-z", "skill-a", "skill-b", "skill-m"]);
    expect(header?.getAttribute("aria-sort")).toBe("none");
    expect(Array.from(table.querySelectorAll("th"), (cell) => cell.getAttribute("aria-sort"))).toEqual(["none", "none", "none", "none", "none"]);
    expect(fetchMock).toHaveBeenCalledTimes(requestCount);
  });

  it("uses investigation ID and source position as deterministic tie fallbacks", async () => {
    renderSortableResults([
      { skill_id: "shared", title: "Same B", phase: "detection", investigation_id: "inv-b", status: "completed", outcome_kind: null, summary: null },
      { skill_id: "shared", title: "Same A1", phase: "detection", investigation_id: "inv-a", status: "completed", outcome_kind: null, summary: null },
      { skill_id: "shared", title: "Same A2", phase: "detection", investigation_id: "inv-a", status: "completed", outcome_kind: null, summary: null },
    ]);
    await screen.findByRole("button", { name: "Same B" });
    expect(visibleSkillTitles()).toEqual(["Same B", "Same A1", "Same A2"]);
    const sortButton = screen.getByRole("button", { name: "Sort by Phase" });

    fireEvent.click(sortButton);
    expect(visibleSkillTitles()).toEqual(["Same A1", "Same A2", "Same B"]);
    fireEvent.click(sortButton);
    expect(visibleSkillTitles()).toEqual(["Same A1", "Same A2", "Same B"]);
    fireEvent.click(sortButton);
    expect(visibleSkillTitles()).toEqual(["Same B", "Same A1", "Same A2"]);
  });
});
