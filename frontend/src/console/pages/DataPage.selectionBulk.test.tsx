// @vitest-environment jsdom
/** Stable-ID refresh and truthful bulk-action regressions for DataPage. Only
 * the HTTP transport is faked; the real row gates, query cache, and selection
 * controls run unmodified. Synthetic data only. */

import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import DataPage from "./DataPage";
import type { DataRow, PageAction, PageConfig } from "./data/types";

const archive: PageAction = {
  label: "Archive",
  method: "POST",
  endpoint: "/records/{id}/archive",
  whenStatus: ["ready"],
};

const config: PageConfig = {
  title: "Records",
  endpoint: "/records",
  columns: [
    { field: "name", label: "Name" },
    { field: "status", label: "Status", kind: "status" },
  ],
  actions: [archive],
  bulkActions: [archive],
};

let activeConfig: PageConfig = config;

let listRows: DataRow[] = [];
let requested: URL[] = [];
let actionPaths: string[] = [];
let failedActionIds: Set<string>;

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function fakeFetch(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(input);
  requested.push(url);
  if (url.pathname === "/records") {
    if (activeConfig.pagination) {
      const offset = Number(url.searchParams.get("offset") ?? "0");
      const limit = Number(url.searchParams.get("limit") ?? "50");
      return jsonResponse({
        data: listRows.slice(offset, offset + limit),
        meta: { total: listRows.length, offset, limit },
      }, 200);
    }
    return jsonResponse({ data: listRows }, 200);
  }
  if (url.pathname === "/records/reprobe" && init?.method === "POST") {
    return jsonResponse({ detail: "reprobe unavailable" }, 500);
  }
  const deleteMatch = /^\/records\/([^/]+)$/.exec(url.pathname);
  if (deleteMatch && init?.method === "DELETE") {
    return jsonResponse({ detail: "delete unavailable" }, 500);
  }
  const match = /^\/records\/([^/]+)\/archive$/.exec(url.pathname);
  if (match && init?.method === "POST") {
    actionPaths.push(url.pathname);
    return jsonResponse({ detail: failedActionIds.has(match[1]) ? "action failed" : "ok" }, failedActionIds.has(match[1]) ? 500 : 200);
  }
  return jsonResponse({ detail: "not found" }, 404);
}

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  listRows = [];
  activeConfig = config;
  requested = [];
  actionPaths = [];
  failedActionIds = new Set();
  vi.stubGlobal("fetch", fakeFetch);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  queryClient.clear();
  container.remove();
  vi.unstubAllGlobals();
});

const noop = (): void => undefined;

async function renderPage(): Promise<void> {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <DataPage
          config={activeConfig}
          configKey="test:records"
          windowId="test-records"
          title="test · records"
          onBack={noop}
          onMinimize={noop}
        />
      </QueryClientProvider>,
    );
  });
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (check()) return;
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click();
  });
}

function row(id: string): HTMLTableRowElement {
  const element = container.querySelector(`[data-row-id="${id}"]`);
  if (!(element instanceof HTMLTableRowElement)) throw new Error(`row ${id} is not rendered`);
  return element;
}

function detail(): HTMLElement {
  const element = container.querySelector(".data-detail-panel");
  if (!(element instanceof HTMLElement)) throw new Error("detail is not rendered");
  return element;
}

function bulkBar(): HTMLElement {
  const element = container.querySelector(".bulk-bar");
  if (!(element instanceof HTMLElement)) throw new Error("bulk bar is not rendered");
  return element;
}

function bulkActionButton(): HTMLButtonElement {
  const button = Array.from(bulkBar().querySelectorAll("button")).find((candidate) => candidate.textContent === "Archive");
  if (!button) throw new Error("bulk Archive button is not rendered");
  return button;
}

function selectAllCheckbox(): HTMLInputElement {
  const accessibleName = "Select all rows on this page";
  const label = Array.from(container.querySelectorAll("label")).find(
    (candidate) => candidate.textContent?.trim() === accessibleName,
  );
  const checkbox = label?.htmlFor ? container.ownerDocument.getElementById(label.htmlFor) : null;
  if (!(checkbox instanceof HTMLInputElement) || !container.contains(checkbox)) {
    throw new Error(`page select-all checkbox labeled "${accessibleName}" is not rendered`);
  }
  return checkbox;
}

function pagerButton(label: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find((candidate) => candidate.getAttribute("aria-label") === label);
  if (!button) throw new Error(`${label} button is not rendered`);
  return button;
}

async function refreshList(): Promise<void> {
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: ["datapage"] });
  });
}

describe("DataPage stable selection and bulk truthfulness", () => {
  it("resolves the refreshed row object and its action gates by stable ID", async () => {
    listRows = [
      { id: "row-1", name: "Alpha before", status: "ready" },
      { id: "row-2", name: "Beta", status: "ready" },
    ];
    await renderPage();
    await until(() => container.querySelectorAll("tbody tr").length === 2, "initial rows");
    await click(row("row-1"));
    await until(() => container.querySelector(".data-detail-panel")?.textContent?.includes("Alpha before") ?? false, "initial detail");
    expect(detail().textContent).toContain("Archive");

    listRows = [
      { id: "row-1", name: "Alpha after", status: "archived" },
      { id: "row-2", name: "Beta refreshed", status: "ready" },
    ];
    await refreshList();
    await until(() => container.querySelector(".data-detail-panel")?.textContent?.includes("Alpha after") ?? false, "refreshed detail");

    expect(detail().textContent).not.toContain("Alpha before");
    expect(detail().textContent).not.toContain("Archive");
    expect(row("row-1").getAttribute("aria-selected")).toBe("true");
  });

  it("shows explicit preview counts for an all-eligible selection before execution", async () => {
    listRows = [
      { id: "row-1", name: "Alpha", status: "ready" },
      { id: "row-2", name: "Beta", status: "ready" },
    ];
    await renderPage();
    await until(() => container.querySelectorAll("tbody tr").length === 2, "all-eligible rows");

    await click(selectAllCheckbox());

    expect(bulkBar().textContent).toContain("2 selected");
    expect(bulkBar().textContent).toContain("Archive: 2 eligible, 0 ineligible, 0 skipped");
    expect(actionPaths).toEqual([]);
  });

  it("submits only eligible loaded IDs and retains failed and skipped selections", async () => {
    listRows = [
      { id: "row-1", name: "Succeeds", status: "ready" },
      { id: "row-2", name: "Fails", status: "ready" },
      { id: "row-3", name: "Ineligible", status: "done" },
      { id: "row-4", name: "Soon absent", status: "ready" },
    ];
    failedActionIds = new Set(["row-2"]);
    await renderPage();
    await until(() => container.querySelectorAll("tbody tr").length === 4, "initial rows");
    for (const id of ["row-1", "row-2", "row-3", "row-4"]) {
      const checkbox = row(id).querySelector("input[type='checkbox']");
      if (!(checkbox instanceof HTMLInputElement)) throw new Error(`checkbox for ${id} is not rendered`);
      await click(checkbox);
    }

    listRows = [listRows[0], listRows[1], listRows[2]].map((rowValue) => ({ ...rowValue }));
    await refreshList();
    await until(() => container.querySelector("[data-row-id='row-4']") === null, "absent row refresh");
    expect(bulkBar().textContent).toContain("Archive: 2 eligible, 1 ineligible, 1 skipped");

    await click(bulkActionButton());
    await until(() => bulkBar().textContent?.includes("1 succeeded, 1 failed, 2 skipped") ?? false, "bulk result");

    expect(actionPaths).toEqual(["/records/row-1/archive", "/records/row-2/archive"]);
    expect(bulkBar().textContent).toContain("3 selected");
    expect(row("row-1").querySelector("input[type='checkbox']")).toHaveProperty("checked", false);
    expect(row("row-2").querySelector("input[type='checkbox']")).toHaveProperty("checked", true);
    expect(row("row-3").querySelector("input[type='checkbox']")).toHaveProperty("checked", true);
    expect(requested.some((url) => url.pathname.includes("row-3") || url.pathname.includes("row-4"))).toBe(false);
  });

  it("merges and removes only current-page IDs while preserving off-page selections", async () => {
    activeConfig = { ...config, pagination: true, paginationParams: "offset" };
    listRows = Array.from({ length: 100 }, (_, index) => ({
      id: `row-${index + 1}`,
      name: `Record ${index + 1}`,
      status: "ready",
    }));
    await renderPage();
    await until(() => container.querySelectorAll("tbody tr").length === 50, "first server page");

    await click(selectAllCheckbox());
    expect(bulkBar().textContent).toContain("50 selected");
    await click(pagerButton("Next"));
    await until(() => container.querySelector("[data-row-id='row-51']") !== null, "second server page");

    // Fifty off-page IDs already exist. Selecting page two must add its IDs,
    // not replace the selection with only the visible slice.
    await click(selectAllCheckbox());
    expect(bulkBar().textContent).toContain("100 selected");
    expect(bulkBar().textContent).toContain("Archive: 50 eligible, 0 ineligible, 50 skipped");
    expect(row("row-51").querySelector("input[type='checkbox']")).toHaveProperty("checked", true);

    await click(pagerButton("Previous"));
    await until(() => container.querySelector("[data-row-id='row-1']") !== null, "first page restored");
    expect(selectAllCheckbox().checked).toBe(true);

    // Deselecting page one removes exactly its fifty IDs. Page two remains
    // selected and is reported as unavailable/skipped rather than eligible.
    await click(selectAllCheckbox());
    expect(selectAllCheckbox().checked).toBe(false);
    expect(bulkBar().textContent).toContain("50 selected");
    expect(bulkBar().textContent).toContain("Archive: 0 eligible, 0 ineligible, 50 skipped");
    await click(bulkActionButton());
    await until(() => bulkBar().textContent?.includes("0 succeeded, 0 failed, 50 skipped") ?? false, "off-page bulk accounting");
    expect(actionPaths).toEqual([]);

    await click(pagerButton("Next"));
    await until(() => container.querySelector("[data-row-id='row-51']") !== null, "second page selections");
    expect(selectAllCheckbox().checked).toBe(true);
    expect(row("row-100").querySelector("input[type='checkbox']")).toHaveProperty("checked", true);
  });

  it("renders the configured description and total with pagination below the table", async () => {
    activeConfig = {
      ...config,
      pagination: true,
      paginationParams: "offset",
      blurb: "Operational records with their latest live status.",
    };
    listRows = Array.from({ length: 51 }, (_, index) => ({
      id: `row-${index + 1}`,
      name: `Record ${index + 1}`,
      status: "ready",
    }));
    await renderPage();
    await until(() => container.querySelectorAll("tbody tr[data-row-id]").length === 50, "description table");

    const table = container.querySelector(".data-carbon-row-table");
    const pagination = container.querySelector(".dp-data-pagination");
    expect(table).not.toBeNull();
    expect(pagination).not.toBeNull();
    expect(table && pagination ? table.compareDocumentPosition(pagination) & Node.DOCUMENT_POSITION_FOLLOWING : 0).not.toBe(0);
    expect(container.textContent).toContain("Operational records with their latest live status.");
    expect(container.querySelector(".data-panel-title .data-panel-count")?.textContent).toBe("51 records");
    expect(pagination?.textContent).toContain("1–50 of 51 records");
    expect(container.querySelector(".data-filter-bar .data-pagination")).toBeNull();
  });

  it("announces a page-action failure without requiring a selected row", async () => {
    activeConfig = {
      ...config,
      pageActions: [{ label: "Reprobe", method: "POST", endpoint: "/records/reprobe" }],
    };
    listRows = [{ id: "row-1", name: "Alpha", status: "ready" }];
    await renderPage();
    await until(() => container.querySelectorAll("tbody tr").length === 1, "page-action row");

    const reprobe = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Reprobe");
    if (!reprobe) throw new Error("Reprobe page action is not rendered");
    await click(reprobe);
    await until(() => container.querySelector(".data-mutation-error")?.textContent?.includes("reprobe unavailable") ?? false, "page-action error");

    expect(container.querySelector(".data-detail-panel")).toBeNull();
    expect(container.querySelector(".data-mutation-error")?.getAttribute("role")).toBe("alert");
    expect(container.querySelector(".data-mutation-error")?.textContent).toContain("Action failed");
    expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
  });

  it("announces a generic delete failure and preserves the selected detail", async () => {
    activeConfig = { ...config, delete: "/records/{id}" };
    listRows = [{ id: "row-1", name: "Alpha", status: "ready" }];
    vi.stubGlobal("confirm", vi.fn(() => true));
    await renderPage();
    await until(() => container.querySelectorAll("tbody tr").length === 1, "delete row");
    await click(row("row-1"));
    await until(() => container.querySelector(".data-detail-panel") !== null, "delete detail");

    const deleteButton = Array.from(detail().querySelectorAll("button")).find((button) => button.textContent === "delete");
    if (!deleteButton) throw new Error("delete button is not rendered");
    await click(deleteButton);
    await until(() => container.querySelector(".data-mutation-error")?.textContent?.includes("delete unavailable") ?? false, "delete error");

    expect(container.querySelector(".data-mutation-error")?.getAttribute("role")).toBe("alert");
    expect(container.querySelector(".data-mutation-error")?.textContent).toContain("Delete failed");
    expect(detail().textContent).toContain("Alpha");
    expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
  });
});
