import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

import type { VRProjectSummary } from "../../api/intake";
import type { ModulePageProps } from "../contract";
import NdayProjectForm from "./NdayProjectForm";
import VRProjectsPage from "./VRProjectsPage";

const projectOne: VRProjectSummary = {
  id: "project-1",
  name: "Project One",
  cve_id: "CVE-2026-0001",
  status: "completed",
  workspace_id: "workspace-1",
  target_id: "target-vulnerable",
  patched_target_id: "target-patched",
  finding_count: 2,
  latest_disclosure_status: "reported",
  disclosure_submission_count: 1,
  analysis_system_id: 1,
  poc_system_id: null,
  created_at: "2026-12-01T10:00:00Z",
};

const projectTwo: VRProjectSummary = {
  ...projectOne,
  id: "project-2",
  name: "Project Two",
  status: "analyzing",
  finding_count: 0,
  latest_disclosure_status: null,
  disclosure_submission_count: 0,
};

function projectList(items: VRProjectSummary[], total = items.length, offset = 0, limit = 20) {
  return { data: items, meta: { total, offset, limit } };
}

function stubApi(handler: (url: URL, init?: RequestInit) => Response | undefined) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw);
    const response = handler(url, init);
    if (!response) return Response.json({ detail: "not found" }, { status: 404 });
    return response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function pageProps(overrides: Partial<ModulePageProps> = {}): ModulePageProps {
  return {
    windowId: "vr-projects-test",
    title: "vr · projects",
    isFocused: true,
    onBack: vi.fn(),
    onMinimize: vi.fn(),
    onToggleFullscreen: vi.fn(),
    onFocus: vi.fn(),
    section: null,
    onNavigate: vi.fn(),
    ...overrides,
  };
}

function renderWithQuery(ui: ReactElement, queryClient = new QueryClient()) {
  return {
    queryClient,
    ...render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>),
  };
}

function stubProjectDetail(fetchState?: { deleted: boolean }) {
  return stubApi((url, init) => {
    if (url.pathname === "/vr/projects") {
      const offset = Number(url.searchParams.get("offset") ?? "0");
      return Response.json(fetchState?.deleted ? projectList([], 0, offset) : projectList([projectOne], 1, offset));
    }
    if (url.pathname === "/vr/projects/project-1" && init?.method === "DELETE") {
      if (fetchState) fetchState.deleted = true;
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/vr/projects/project-1") return Response.json({ data: projectOne });
    if (url.pathname === "/vr/targets/target-vulnerable") {
      return Response.json({ data: { id: "target-vulnerable", display_name: "Vulnerable build", kind: "native_binary", status: "active", analysis_state: "ready" } });
    }
    if (url.pathname === "/vr/targets/target-patched") {
      return Response.json({ data: { id: "target-patched", display_name: "Patched build", kind: "native_binary", status: "active", analysis_state: "ready" } });
    }
    if (url.pathname === "/vr/projects/project-1/findings") {
      return Response.json({
        data: [{
          id: "finding-1",
          project_id: "project-1",
          crash_type: "overflow_heap",
          root_cause: "The parser trusts an unchecked length field.",
          vulnerable_function: "parse_packet",
          disclosure_status: "reported",
          assigned_cve_id: "CVE-2026-0001",
          cvss_score: 9.8,
          cwe_id: "CWE-122",
          evidence_count: 3,
          workflow_state: "confirmed",
        }],
        meta: { total: 1, offset: 0, limit: 20 },
      });
    }
    return undefined;
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("VRProjectsPage", () => {
  it("renders project status, findings, and disclosure summaries and pages through the server list", async () => {
    const user = userEvent.setup();
    const onOpenPage = vi.fn();
    const fetchMock = stubApi((url) => {
      if (url.pathname !== "/vr/projects") return undefined;
      const offset = Number(url.searchParams.get("offset") ?? "0");
      return Response.json(offset === 0 ? projectList([projectOne], 21, 0) : projectList([projectTwo], 21, 20));
    });
    renderWithQuery(<VRProjectsPage {...pageProps({ onOpenPage })} />);

    const firstIdentity = await screen.findByText("Project One");
    const firstRow = firstIdentity.closest("tr");
    expect(firstRow).not.toBeNull();
    expect(within(firstRow as HTMLTableRowElement).getByText("completed")).toBeTruthy();
    expect(within(firstRow as HTMLTableRowElement).getByText("2")).toBeTruthy();
    expect(within(firstRow as HTMLTableRowElement).getByText("reported")).toBeTruthy();
    expect(screen.getByText(/of 21 records/).textContent).toContain("of 21 records");

    await user.click(screen.getByRole("link", { name: "Next" }));
    expect(await screen.findByText("Project Two")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("offset=20"))).toBe(true);

    await user.click(screen.getByRole("button", { name: "New N-day project" }));
    expect(onOpenPage).toHaveBeenCalledWith("vr", "new-project", "new n-day project");
  });

  it("loads project details with vulnerable and patched targets and their findings", async () => {
    stubProjectDetail();
    renderWithQuery(<VRProjectsPage {...pageProps({ investigationId: "project-1" })} />);

    expect(await screen.findByRole("heading", { name: "Project One" })).toBeTruthy();
    expect(await screen.findByText("Vulnerable build")).toBeTruthy();
    expect(screen.getByText("Patched build")).toBeTruthy();
    expect(screen.getByText("The parser trusts an unchecked length field.")).toBeTruthy();
    expect(screen.getByText("parse_packet")).toBeTruthy();
    expect(screen.getByText("3 references")).toBeTruthy();
  });

  it("requires confirmation before deleting a project and returns to the refreshed list", async () => {
    const user = userEvent.setup();
    const state = { deleted: false };
    const fetchMock = stubProjectDetail(state);
    renderWithQuery(<VRProjectsPage {...pageProps({ investigationId: "project-1" })} />);

    await user.click(await screen.findByRole("button", { name: "Delete project" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Delete Project One?" });
    expect(within(dialog).getByText(/permanently deletes the project and all of its findings/i)).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);

    await user.click(within(dialog).getByRole("button", { name: "Delete project" }));
    expect(await screen.findByText("No N-day projects yet")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).includes("/vr/projects/project-1") && init?.method === "DELETE")).toBe(true);
    expect(screen.queryByRole("heading", { name: "Project One" })).toBeNull();
  });

  it("shows a named retryable error for missing pagination metadata instead of an empty list", async () => {
    const user = userEvent.setup();
    let attempts = 0;
    stubApi((url) => {
      if (url.pathname !== "/vr/projects") return undefined;
      attempts += 1;
      return attempts === 1
        ? Response.json({ data: [] })
        : Response.json(projectList([projectOne]));
    });
    renderWithQuery(<VRProjectsPage {...pageProps()} />);

    expect(await screen.findByText("Could not load projects")).toBeTruthy();
    expect(screen.getByText(/Invalid VR project list meta response/)).toBeTruthy();
    expect(screen.queryByText("No N-day projects yet")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Retry projects" }));
    expect(await screen.findByText("Project One")).toBeTruthy();
  });
});

describe("NdayProjectForm completion", () => {
  it("creates a project, invalidates the real project query hierarchy, and opens its detail", async () => {
    const user = userEvent.setup();
    const onOpenPage = vi.fn();
    const queryClient = new QueryClient();
    const listKey = ["vr", "projects", "list", 0, 20] as const;
    queryClient.setQueryData(listKey, projectList([]));
    const fetchMock = stubApi((url, init) => {
      if (url.pathname === "/vr/workspaces") return Response.json({ data: [{ id: "workspace-1", name: "Research workspace" }] });
      if (url.pathname === "/vr/cves") return Response.json({ data: [] });
      if (url.pathname === "/systems") {
        return Response.json({ items: [{ id: 1, name: "Analysis workstation", host: "analysis.local" }], total: 1, page: 1, page_size: 200, pages: 1 });
      }
      if (url.pathname === "/vr/projects" && init?.method === "POST") return Response.json({ data: projectOne }, { status: 201 });
      return undefined;
    });
    renderWithQuery(<NdayProjectForm {...pageProps({ title: "vr · new n-day project", onOpenPage })} />, queryClient);

    await user.type(screen.getByLabelText("Project name"), "Project One");
    await user.click(screen.getByRole("button", { name: "next" }));
    await user.click(screen.getByRole("button", { name: "next" }));
    await user.click(screen.getByRole("button", { name: "Existing binary" }));
    await user.type(screen.getByLabelText("Binary ID"), "binary-1");
    await user.click(screen.getByRole("button", { name: "next" }));
    await user.click(screen.getByRole("button", { name: "next" }));
    const start = screen.getByRole("button", { name: /start reproduction/i }) as HTMLButtonElement;
    await waitFor(() => expect(start.disabled).toBe(false));
    await user.click(start);

    expect(await screen.findByText("VR_INVESTIGATE_HUB started")).toBeTruthy();
    const createCall = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(createCall).toBeDefined();
    expect(JSON.parse(String(createCall?.[1]?.body))).toMatchObject({
      name: "Project One",
      workspace_id: "workspace-1",
      analysis_system_id: 1,
      target: { input_source: "upload", binary_id: "binary-1" },
    });
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true);

    await user.click(screen.getByRole("button", { name: "Open project" }));
    expect(onOpenPage).toHaveBeenCalledWith("vr", "projects", "Project One", "project-1");
  });
});
