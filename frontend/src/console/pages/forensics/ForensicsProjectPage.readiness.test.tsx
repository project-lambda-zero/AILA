import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ForensicsProjectPage from "./ForensicsProjectPage";

interface Call {
  method: string;
  path: string;
}

const READINESS = {
  ready: true,
  system_id: 7,
  system_name: "lab-01",
  analyzer_os: "linux",
  tools: [
    {
      tool_name: "volatility3",
      required: true,
      status: "installed",
      version: "2.7.0",
      message: "ready",
      install_method: "pip",
    },
  ],
  message: "all required tools present",
  already_queued: false,
  existing_task_id: null,
};

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

// Network boundary only: the readiness POST queues `task-1`, the task reports
// `status`, and a completed task's result is the readiness payload. Every other
// read gets an empty envelope so the tabs render without real data.
function backend(calls: Call[], task: { status: string; error: string | null }) {
  return vi.fn(async (input: string | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://test.local").pathname;
    const method = init?.method ?? "GET";
    calls.push({ method, path });

    if (method === "POST" && path.endsWith("/readiness-check")) return jsonResponse({ data: { task_id: "task-1", status: "queued" } });
    if (path === "/tasks/task-1/result") return jsonResponse({ data: READINESS });
    if (path === "/tasks/task-1") return jsonResponse({ task_id: "task-1", status: task.status, error: task.error });
    return jsonResponse({ data: [] });
  });
}

function renderPage(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ForensicsProjectPage
        windowId="w-project"
        title="project"
        onBack={() => {}}
        onMinimize={() => {}}
        section={null}
        onNavigate={() => {}}
        investigationId="project-1"
      />
    </QueryClientProvider>,
  );
}

describe("ForensicsProjectPage readiness check", () => {
  const calls: Call[] = [];

  beforeEach(() => {
    calls.length = 0;
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("queues the check, waits for the worker, and reports completion", async () => {
    vi.stubGlobal("fetch", backend(calls, { status: "done", error: null }));
    renderPage();

    fireEvent.click(screen.getByText("readiness check"));

    expect(await screen.findByText("readiness check completed successfully.")).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST").map((c) => c.path)).toEqual(["/forensics/projects/project-1/readiness-check"]);
    expect(calls.some((c) => c.path === "/tasks/task-1/result")).toBe(true);
  });

  it("names and contains the readiness dialog and restores its blurred async trigger", async () => {
    vi.stubGlobal("fetch", backend(calls, { status: "done", error: null }));
    renderPage();

    const opener = screen.getByRole("button", { name: "readiness check" });
    const background = screen.getByRole("main");
    background.inert = true;
    opener.focus();
    fireEvent.click(opener);
    opener.blur();
    expect(document.activeElement).toBe(document.body);
    expect(screen.queryByRole("dialog", { name: "machine readiness" })).toBeNull();

    const dialog = await screen.findByRole("dialog", { name: "machine readiness" });
    const close = screen.getByRole("button", { name: "close readiness results" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(close);
    expect(opener.closest("[inert]")).not.toBeNull();
    expect(close.classList.contains("forensics-modal-close")).toBe(true);
    expect(close.style.outline).not.toBe("none");

    const tableRegion = screen.getByRole("region", { name: "Readiness tool checks" });
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(tableRegion);
    fireEvent.keyDown(tableRegion, { key: "Tab" });
    expect(document.activeElement).toBe(close);

    fireEvent.keyDown(tableRegion, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "machine readiness" })).toBeNull();
    expect(opener.closest("[inert]")).toBeNull();
    expect(background.inert).toBe(true);
    expect(document.activeElement).toBe(opener);
  });

  it("keeps readiness data visible with operational and metadata typography floors", async () => {
    vi.stubGlobal("fetch", backend(calls, { status: "done", error: null }));
    renderPage();

    fireEvent.click(screen.getByRole("button", { name: "readiness check" }));

    const table = await screen.findByRole("table");
    expect(screen.getByText("lab-01 (#7)")).toBeTruthy();
    expect(screen.getByText("volatility3")).toBeTruthy();
    expect(screen.getByText("2.7.0")).toBeTruthy();
    expect(table.classList.contains("cds--data-table")).toBe(true);
    const tableRegion = screen.getByRole("region", { name: "Readiness tool checks" });
    expect(table.closest(".data-table-scroll")).toBe(tableRegion);
    expect(tableRegion.classList.contains("forensics-readiness-table")).toBe(true);
    expect(screen.getByText("Tool").closest("thead")).not.toBeNull();
    expect(screen.getByText("tool checks (1)").classList.contains("forensics-readiness-tools-caption")).toBe(true);
    expect(screen.getByText("machine readiness").classList.contains("forensics-modal-title")).toBe(true);
    expect(screen.getByText("system").closest("dl")?.classList.contains("forensics-readiness-details")).toBe(true);
    expect(screen.getByText("installed").classList.contains("tone-ok")).toBe(true);
    expect(screen.getByText("installed").querySelector(".status-icon")?.textContent).toBe("✓");
  });

  it("reports the worker failure in the error tone without fetching a result", async () => {
    vi.stubGlobal("fetch", backend(calls, { status: "failed", error: "worker crashed" }));
    renderPage();

    fireEvent.click(screen.getByText("readiness check"));

    const message = await screen.findByText(/readiness-check failed: worker task task-1 failed: worker crashed/);
    const notice = message.parentElement;
    expect(notice?.classList.contains("forensics-tone-err")).toBe(true);
    expect(notice?.getAttribute("role")).toBe("alert");
    expect(notice?.className).not.toContain("forensics-tone-warn");
    expect(calls.some((c) => c.path.endsWith("/result"))).toBe(false);
  });
});
