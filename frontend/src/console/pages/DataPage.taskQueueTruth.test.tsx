// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { RenderResult } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DataPage from "./DataPage";
import { PAGE_CONFIGS } from "./configs";
import type { DataRow } from "./data/types";

const clients: QueryClient[] = [];

function task(id: string, overrides: Partial<DataRow> = {}): DataRow {
  return {
    task_id: id,
    track: "default",
    status: "done",
    fn_path: "aila.tests.task",
    created_at: "2026-12-16T10:00:00Z",
    started_at: "2026-12-16T10:00:01Z",
    completed_at: "2026-12-16T10:00:02Z",
    has_result: false,
    has_artifact: false,
    ...overrides,
  };
}

function renderPage(): RenderResult {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <DataPage
        config={PAGE_CONFIGS["admin:task-queue"]}
        configKey="admin:task-queue"
        windowId="task-queue"
        title="task queue"
        onBack={() => undefined}
        onMinimize={() => undefined}
      />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("task queue pagination truth", () => {
  it("uses offset/limit and renders the real envelope meta.total on every page", async () => {
    const rows = Array.from({ length: 225 }, (_, index) => task(`task-${String(index + 1).padStart(4, "0")}`));
    const requests: URL[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      requests.push(url);
      if (url.pathname !== "/tasks") return Response.json({ detail: "not found" }, { status: 404 });
      const offset = Number(url.searchParams.get("offset"));
      const limit = Number(url.searchParams.get("limit"));
      return Response.json({
        data: rows.slice(offset, offset + limit),
        error: null,
        meta: { total: rows.length, offset, limit },
      });
    }));
    const view = renderPage();

    await waitFor(() => expect(view.container.querySelectorAll("tbody tr[data-row-id]")).toHaveLength(50));
    expect(requests[0].searchParams.get("offset")).toBe("0");
    expect(requests[0].searchParams.get("limit")).toBe("50");
    expect(requests[0].searchParams.has("page")).toBe(false);
    expect(requests[0].searchParams.has("page_size")).toBe(false);
    expect(screen.getAllByText("225 records").length).toBeGreaterThan(0);
    expect(screen.queryByText("200 records")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    await screen.findByText("task-0051");
    const last = requests[requests.length - 1];
    expect(last?.searchParams.get("offset")).toBe("50");
    expect(last?.searchParams.get("limit")).toBe("50");
    expect(last?.searchParams.has("page")).toBe(false);
    expect(last?.searchParams.has("page_size")).toBe(false);
    expect(screen.getAllByText("225 records").length).toBeGreaterThan(0);
  });
});

describe("task result and artifact action gates", () => {
  it("exposes each action only when its server-provided availability flag is true", async () => {
    const rows = [
      task("task-result", { has_result: true }),
      task("task-artifact", { has_artifact: true }),
      task("task-empty"),
    ];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname === "/tasks") {
        return Response.json({ data: rows, error: null, meta: { total: rows.length, offset: 0, limit: 50 } });
      }
      if (url.pathname === "/tasks/task-result/result") {
        return Response.json({ data: { verdict: "confirmed" }, error: null, meta: {} });
      }
      return Response.json({ detail: "not found" }, { status: 404 });
    }));
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const view = renderPage();

    await screen.findByText("task-result");
    fireEvent.click(view.container.querySelector("[data-row-id='task-result']") as Element);
    fireEvent.click(await screen.findByRole("button", { name: "view result" }));
    expect(screen.queryByRole("button", { name: "download artifact" })).toBeNull();
    expect(await screen.findByText("confirmed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "done" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to list" }));

    fireEvent.click(view.container.querySelector("[data-row-id='task-artifact']") as Element);
    expect(await screen.findByRole("button", { name: "download artifact" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "view result" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "download artifact" }));
    expect(open).toHaveBeenCalledWith(expect.stringContaining("/tasks/task-artifact/artifact"), "_blank", "noopener");
    fireEvent.click(screen.getByRole("button", { name: "Back to list" }));

    fireEvent.click(view.container.querySelector("[data-row-id='task-empty']") as Element);
    await screen.findByText("ID task-empty");
    expect(screen.queryByRole("button", { name: "view result" })).toBeNull();
    expect(screen.queryByRole("button", { name: "download artifact" })).toBeNull();
  });
});
