// @vitest-environment jsdom
/** Real PAGE_CONFIGS bulk gates: mixed, all-eligible, and off-page selections
 * must never submit a row that the matching single-row action hides. */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import DataPage from "./DataPage";
import { PAGE_CONFIGS } from "./configs";
import type { DataRow, PageAction, PageConfig } from "./data/types";

type RealBulkKey = "vr:patterns" | "malware:playbooks" | "admin:task-queue" | "admin:mcp-instances";

interface RealBulkCase {
  key: RealBulkKey;
  rows: DataRow[];
  eligible: string[];
  ineligible: string;
}

const CASES: RealBulkCase[] = [
  {
    key: "vr:patterns",
    rows: [
      { id: "pattern-active", summary: "Active one", status: "active" },
      { id: "pattern-active-2", summary: "Active two", status: "active" },
      { id: "pattern-draft", summary: "Draft", status: "draft" },
    ],
    eligible: ["pattern-active", "pattern-active-2"],
    ineligible: "pattern-draft",
  },
  {
    key: "malware:playbooks",
    rows: [
      { id: "playbook-active", name: "Active", status: "active" },
      { id: "playbook-draft", name: "Draft", status: "draft" },
      { id: "playbook-archived", name: "Archived", status: "archived" },
    ],
    eligible: ["playbook-active", "playbook-draft"],
    ineligible: "playbook-archived",
  },
  {
    key: "admin:task-queue",
    rows: [
      { task_id: "task-queued", track: "default", status: "queued" },
      { task_id: "task-running", track: "default", status: "running" },
      { task_id: "task-completed", track: "default", status: "completed" },
    ],
    eligible: ["task-queued", "task-running"],
    ineligible: "task-completed",
  },
  {
    key: "admin:mcp-instances",
    rows: [
      { id: "mcp-pending", name: "Pending", approval_state: "pending" },
      { id: "mcp-revoked", name: "Revoked", approval_state: "revoked" },
      { id: "mcp-approved", name: "Approved", approval_state: "approved" },
    ],
    eligible: ["mcp-pending", "mcp-revoked"],
    ineligible: "mcp-approved",
  },
];

const queryClients: QueryClient[] = [];

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

async function renderRealPage(key: RealBulkKey, rows: DataRow[]): Promise<{
  config: PageConfig;
  action: PageAction;
  actionIds: string[];
  container: HTMLElement;
}> {
  const config: PageConfig = PAGE_CONFIGS[key];
  const action = config.bulkActions?.[0];
  if (!action) throw new Error(`${key} has no bulk action`);
  const idField = config.idField ?? "id";
  const actionIds: string[] = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    if (url.pathname === "/malware/workspaces") {
      return json({ data: [{ id: "workspace-1", name: "Workspace" }] });
    }
    if (init?.method === action.method) {
      const target = rows.find((row) =>
        url.pathname === action.endpoint.replace("{id}", encodeURIComponent(String(row[idField] ?? ""))),
      );
      if (target) {
        actionIds.push(String(target[idField]));
        return json({ data: { ok: true } });
      }
    }
    if (url.pathname === config.endpoint) {
      if (config.paginationParams === "offset") {
        const offset = Number(url.searchParams.get("offset") ?? "0");
        const limit = Number(url.searchParams.get("limit") ?? "50");
        return json({
          data: rows.slice(offset, offset + limit),
          meta: { total: rows.length, offset, limit },
        });
      }
      const payload = config.itemsKey
        ? { [config.itemsKey]: rows, total: rows.length }
        : rows;
      return json({ data: payload });
    }
    return json({ detail: "not found" });
  });

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClients.push(queryClient);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <DataPage
        config={config}
        configKey={key}
        windowId={key}
        title={key}
        onBack={() => undefined}
        onMinimize={() => undefined}
      />
    </QueryClientProvider>,
  );
  const expectedRows = config.pagination ? Math.min(50, rows.length) : rows.length;
  await waitFor(() => expect(view.container.querySelectorAll("tbody tr[data-row-id]")).toHaveLength(expectedRows));
  return { config, action, actionIds, container: view.container };
}

function bulkBar(container: HTMLElement): HTMLElement {
  const bar = container.querySelector(".bulk-bar");
  if (!(bar instanceof HTMLElement)) throw new Error("bulk bar is not rendered");
  return bar;
}

function selectAll(): void {
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all rows on this page" }));
}

async function selectRow(id: string): Promise<void> {
  fireEvent.click(await screen.findByRole("checkbox", { name: `Select row ${id}` }));
}

async function confirmBulk(action: PageAction): Promise<void> {
  const dialog = await screen.findByRole("alertdialog", { name: action.label });
  fireEvent.click(within(dialog).getByRole("button", { name: action.label }));
}

afterEach(() => {
  cleanup();
  for (const client of queryClients.splice(0)) client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each(CASES)("$key real bulk gate", (testCase) => {
  it("previews and executes only IDs eligible for the matching single-row operation", async () => {
    const { config, action, actionIds, container } = await renderRealPage(testCase.key, testCase.rows);
    const single = config.actions?.find((candidate) =>
      candidate.method === action.method &&
      candidate.endpoint === action.endpoint &&
      candidate.body?.status === action.body?.status,
    );
    expect(action.whenField).toBe(single?.whenField);
    expect(action.whenStatus).toEqual(single?.whenStatus);

    selectAll();
    expect(bulkBar(container).textContent).toContain(`${action.label}: 2 eligible, 1 skipped across all selected pages`);
    expect(actionIds).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: action.label }));
    expect((await screen.findByRole("alertdialog", { name: action.label })).textContent).toContain(
      `${action.confirm} 2 eligible records across all selected pages will each be processed exactly once. 1 selected records are ineligible and will not be submitted.`,
    );
    await confirmBulk(action);
    await waitFor(() => expect(bulkBar(container).textContent).toContain("2 succeeded, 0 failed, 1 skipped"));
    expect(actionIds).toEqual(testCase.eligible);
    expect(actionIds).not.toContain(testCase.ineligible);
  });
});

describe("real PAGE_CONFIGS bulk selection paths", () => {
  it("executes an all-eligible task selection without weakening its gate", async () => {
    const rows: DataRow[] = [
      { task_id: "task-queued", track: "default", status: "queued" },
      { task_id: "task-waiting", track: "default", status: "waiting" },
    ];
    const { action, actionIds, container } = await renderRealPage("admin:task-queue", rows);
    selectAll();
    expect(bulkBar(container).textContent).toContain("cancel selected: 2 eligible, 0 skipped across all selected pages");

    fireEvent.click(screen.getByRole("button", { name: action.label }));
    await confirmBulk(action);
    await waitFor(() => expect(bulkBar(container).textContent).toContain("2 succeeded, 0 failed, 0 skipped"));
    expect(actionIds).toEqual(["task-queued", "task-waiting"]);
  });

  it("executes every eligible off-page MCP ID and never requests an ineligible approved instance", async () => {
    const rows: DataRow[] = Array.from({ length: 51 }, (_, index) => ({
      id: `mcp-${index + 1}`,
      name: `Instance ${index + 1}`,
      approval_state: index === 0 || index === 50 ? "pending" : "approved",
    }));
    const { action, actionIds, container } = await renderRealPage("admin:mcp-instances", rows);
    await selectRow("mcp-1");
    await selectRow("mcp-2");
    fireEvent.click(screen.getByRole("link", { name: "Next" }));
    await screen.findByRole("checkbox", { name: "Select row mcp-51" });
    await selectRow("mcp-51");
    expect(bulkBar(container).textContent).toContain("approve selected: 2 eligible, 1 skipped across all selected pages");

    fireEvent.click(screen.getByRole("button", { name: action.label }));
    await confirmBulk(action);
    await waitFor(() => expect(bulkBar(container).textContent).toContain("2 succeeded, 0 failed, 1 skipped"));
    expect(actionIds).toEqual(["mcp-1", "mcp-51"]);

    fireEvent.click(screen.getByRole("link", { name: "Previous" }));
    await screen.findByRole("checkbox", { name: "Select row mcp-1" });
    expect(bulkBar(container).textContent).toContain("2 succeeded, 0 failed, 1 skipped");
    fireEvent.click(screen.getByRole("button", { name: action.label }));
    await waitFor(() => expect(bulkBar(container).textContent).toContain("0 succeeded, 0 failed, 1 skipped"));
    expect(actionIds).toEqual(["mcp-1", "mcp-51"]);
    expect(actionIds).not.toContain("mcp-2");
  });
});
