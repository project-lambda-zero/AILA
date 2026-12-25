import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

const PROJECT = {
  id: "project-1",
  name: "Lab project",
  description: "",
  system_id: 7,
  system_name: "lab-01",
  evidence_directory: "/evidence/project-1",
  analyzer_os: "linux",
  project_kind: "disk_evidence",
  status: "ready",
  failure_reason: null,
  evidence_count: 0,
  artifact_count: 0,
  lead_count: 0,
  investigation_count: 0,
  created_at: null,
  updated_at: null,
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

    if (method === "GET" && path === "/forensics/projects/project-1") return jsonResponse({ data: PROJECT });
    if (method === "POST" && path.endsWith("/readiness-check")) return jsonResponse({ data: { task_id: "task-1", status: "queued" } });
    if (path === "/tasks/task-1/result") return jsonResponse({ data: READINESS });
    if (path === "/tasks/task-1") return jsonResponse({ data: { task_id: "task-1", status: task.status, error: task.error }, error: null, meta: {} });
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

async function waitForReadinessCheck(): Promise<void> {
  const button = screen.getByRole("button", { name: "readiness check" }) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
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

    await waitForReadinessCheck();
    fireEvent.click(screen.getByText("readiness check"));

    expect(await screen.findByText("readiness check completed successfully.")).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST").map((c) => c.path)).toEqual(["/forensics/projects/project-1/readiness-check"]);
    expect(calls.some((c) => c.path === "/tasks/task-1/result")).toBe(true);
  });

  it("names and contains the readiness dialog and restores its blurred async trigger", async () => {
    vi.stubGlobal("fetch", backend(calls, { status: "done", error: null }));
    const user = userEvent.setup();
    renderPage();

    await waitForReadinessCheck();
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
    await waitFor(() => expect(document.activeElement).toBe(close));
    expect(opener.closest("[data-base-ui-inert]")).not.toBeNull();
    expect(close.getAttribute("aria-label")).toBe("close readiness results");

    const tableRegion = screen.getByRole("region", { name: "Readiness tool checks" });
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(tableRegion);
    await user.tab();
    await waitFor(() => expect(document.activeElement).toBe(close));

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "machine readiness" })).toBeNull();
    expect(opener.closest("[data-base-ui-inert]")).toBeNull();
    expect(background.inert).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("keeps readiness data visible with operational and metadata typography floors", async () => {
    vi.stubGlobal("fetch", backend(calls, { status: "done", error: null }));
    renderPage();

    await waitForReadinessCheck();
    fireEvent.click(screen.getByRole("button", { name: "readiness check" }));

    const table = await screen.findByRole("table");
    expect(screen.getByText("lab-01 (#7)")).toBeTruthy();
    expect(screen.getByText("volatility3")).toBeTruthy();
    expect(screen.getByText("2.7.0")).toBeTruthy();
    expect(table.getAttribute("aria-label")).toBe("Readiness tool checks");
    const tableRegion = screen.getByRole("region", { name: "Readiness tool checks" });
    expect(tableRegion.contains(table)).toBe(true);
    expect(tableRegion.tabIndex).toBe(0);
    expect(screen.getByRole("columnheader", { name: "Tool" }).closest("thead")).not.toBeNull();
    expect(screen.getByText("tool checks (1)")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "machine readiness" })).toBeTruthy();
    expect(screen.getByText("system", { selector: "dt" }).closest("dl")).not.toBeNull();
    expect(screen.getByText("installed")).toBeTruthy();
  });

  it("reports the worker failure in the error tone without fetching a result", async () => {
    vi.stubGlobal("fetch", backend(calls, { status: "failed", error: "worker crashed" }));
    renderPage();

    await waitForReadinessCheck();
    fireEvent.click(screen.getByText("readiness check"));

    const message = await screen.findByText(/readiness-check failed: worker task task-1 failed: worker crashed/);
    const notice = screen.getByRole("alert");
    expect(notice.textContent).toContain(message.textContent);
    expect(notice.getAttribute("role")).toBe("alert");
    expect(calls.some((c) => c.path.endsWith("/result"))).toBe(false);
  });

  it("keeps all 15 sections reachable with intentional overflow controls", async () => {
    vi.stubGlobal("fetch", backend(calls, { status: "done", error: null }));
    renderPage();
    await waitForReadinessCheck();

    const tabList = screen.getByRole("tablist", { name: "Project sections" });
    expect(within(tabList).getAllByRole("tab")).toHaveLength(15);
    let scrollLeft = 0;
    Object.defineProperties(tabList, {
      clientWidth: { configurable: true, value: 600 },
      scrollWidth: { configurable: true, value: 1443 },
      scrollLeft: {
        configurable: true,
        get: () => scrollLeft,
        set: (value: number) => { scrollLeft = value; },
      },
      scrollBy: {
        configurable: true,
        value: ({ left }: { left: number }) => {
          scrollLeft = Math.max(0, Math.min(843, scrollLeft + left));
          fireEvent.scroll(tabList);
        },
      },
    });
    fireEvent.scroll(tabList);

    const previous = screen.getByRole("button", { name: "Scroll project sections left" }) as HTMLButtonElement;
    const next = screen.getByRole("button", { name: "Scroll project sections right" }) as HTMLButtonElement;
    expect(previous.disabled).toBe(true);
    expect(previous.title).toBe("Already at the first project section");
    expect(next.disabled).toBe(false);
    fireEvent.click(next);
    expect(previous.disabled).toBe(false);
    expect(tabList.parentElement?.getAttribute("data-can-scroll-left")).toBe("true");
  });

  it("explains why Raw Directory projects cannot run disk-only full analysis", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const path = new URL(String(input), "http://test.local").pathname;
      if (path === "/forensics/projects/project-1") return jsonResponse({ data: { ...PROJECT, project_kind: "raw_directory" } });
      return jsonResponse({ data: [] });
    }));
    renderPage();

    await waitFor(() => expect((screen.getByRole("button", { name: "+ new investigation" }) as HTMLButtonElement).disabled).toBe(false));
    const fullAnalysis = screen.getByRole("button", { name: "full analysis (disk_evidence only)" }) as HTMLButtonElement;
    expect(fullAnalysis.disabled).toBe(true);
    expect(fullAnalysis.title).toContain("Raw Directory projects use investigations");
    expect(screen.getByText("Full analysis needs Disk Evidence; Raw Directory cases use investigations.")).toBeTruthy();
  });

  it("keeps a phantom project inert and renders a structured error instead of API JSON", async () => {
    let projectCalls = 0;
    const fetchMock = vi.fn(async (input: string | URL) => {
      const path = new URL(String(input), "http://test.local").pathname;
      if (path === "/forensics/projects/project-1") {
        projectCalls += 1;
        if (projectCalls === 1) {
          return new Response(JSON.stringify({ detail: [{ loc: ["path", "project_id"], msg: "not found" }] }), {
            status: 404,
            headers: { "content-type": "application/json" },
          });
        }
        return jsonResponse({ data: PROJECT });
      }
      return jsonResponse({ data: [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPage();

    const error = await screen.findByRole("alert");
    expect(error.textContent).toContain("could not load project: Request failed (HTTP 404).");
    expect(document.body.textContent).not.toContain('"detail"');
    expect(document.body.textContent).not.toContain('"project_id"');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    for (const label of [
      "readiness check",
      "full analysis (disk_evidence only)",
      "+ new investigation",
      "download writeups.md",
      "download directives.md",
    ]) {
      const control = screen.getByRole("button", { name: label }) as HTMLButtonElement;
      expect(control.disabled).toBe(true);
      expect(control.title).not.toBe("");
      fireEvent.click(control);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Retry project" }));
    await waitForReadinessCheck();
    for (const label of ["readiness check", "+ new investigation", "download writeups.md", "download directives.md"]) {
      expect((screen.getByRole("button", { name: label }) as HTMLButtonElement).disabled).toBe(false);
    }
  });
});
