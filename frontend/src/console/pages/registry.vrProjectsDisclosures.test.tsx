// @vitest-environment jsdom
/** VR projects and disclosure registry entries render their real routes while
 * disclosures retain the configured list, create/edit/delete actions, and the
 * dedicated disclosure detail body. */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { VRDisclosureSubmission } from "../../api/vrDisclosures";
import type { ModulePageProps } from "../contract";
import { MODULES } from "../nav";
import { PAGE_REGISTRY } from "./registry";

vi.mock("./VRProjectsPage", () => ({
  default: ({ windowId, title, section }: ModulePageProps) => (
    <div data-testid="vr-projects-page" data-window-id={windowId} data-title={title} data-section={section ?? ""} />
  ),
}));

vi.mock("./VRDisclosureDetail", () => ({
  VRDisclosureDetail: ({ row }: { row: Record<string, unknown> }) => (
    <div>disclosure detail {String(row.id)}</div>
  ),
}));

const noop = (): void => undefined;

const DISCLOSURE: VRDisclosureSubmission = {
  id: "disclosure-1",
  finding_id: "finding-1",
  track_id: "vendor-track",
  workspace_id: "workspace-1",
  kind: "vendor_direct",
  status: "drafted",
  poc_tier: "working_poc",
  severity_rating: "high",
  embargo_until: null,
  embargo_days_used: null,
  vendor_reference: null,
  bounty_awarded_usd: 0,
  rendered_submission_path: null,
  notes: "",
  validation_errors: [],
  track_info: {
    track_id: "vendor-track",
    kind: "vendor_direct",
    display_name: "Vendor track",
    program_url: null,
    required_artifacts: [],
    accepted_poc_tiers: ["working_poc"],
    embargo_default_days: 90,
    severity_schema: "CVSS",
    notes: "",
  },
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  sections: {},
  regenerated_from_finding_at: null,
};

function pageProps(overrides: Partial<ModulePageProps> = {}): ModulePageProps {
  return {
    windowId: "vr-page-test",
    title: "vr page",
    isFocused: true,
    onBack: noop,
    onMinimize: noop,
    onToggleFullscreen: noop,
    onFocus: noop,
    section: null,
    onNavigate: noop,
    ...overrides,
  };
}

function renderRoute(key: "vr:projects" | "vr:disclosures" | "vr:investigations", overrides: Partial<ModulePageProps> = {}) {
  const entry = PAGE_REGISTRY[key];
  if (!entry) throw new Error(`${key} is not registered`);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      {entry.render(pageProps(overrides))}
    </QueryClientProvider>,
  );
  return { entry, queryClient };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("VR projects page", () => {
  it("is the page immediately after targets without removing any existing VR page", () => {
    const vr = MODULES.find((module) => module.id === "vr");

    expect(vr?.pages.map((page) => page.id)).toEqual([
      "workspaces",
      "targets",
      "projects",
      "investigations",
      "cves",
      "findings",
      "patterns",
      "disclosures",
      "fuzz-campaigns",
      "fuzz-proposals",
    ]);
  });

  it("renders the lazy projects page and forwards ModulePageProps", async () => {
    const { entry } = renderRoute("vr:projects", {
      windowId: "projects-window",
      title: "projects window title",
      section: "findings",
    });

    expect(entry.title).toBe("vr \u00b7 projects");
    const page = await screen.findByTestId("vr-projects-page");
    expect(page.getAttribute("data-window-id")).toBe("projects-window");
    expect(page.getAttribute("data-title")).toBe("projects window title");
    expect(page.getAttribute("data-section")).toBe("findings");
  });
});

describe("VR disclosures page", () => {
  it("renders the configured list and keeps its existing actions around the disclosure detail", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(raw);
      if (url.pathname !== "/vr/disclosures") throw new Error(`Unexpected request: ${url.pathname}`);
      return Response.json({
        data: [DISCLOSURE],
        error: null,
        meta: { total: 1, offset: 0, limit: 50 },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { entry } = renderRoute("vr:disclosures");

    expect(entry.title).toBe("vr \u00b7 disclosures");
    expect(await screen.findByText("finding-1", undefined, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText("Vendor track")).toBeTruthy();
    expect(screen.getByRole("button", { name: "+ new" })).toBeTruthy();

    const row = screen.getByText("finding-1").closest("tr");
    if (!row) throw new Error("disclosure row is not rendered");
    await user.click(row);

    expect(await screen.findByText("disclosure detail disclosure-1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "edit" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "delete" })).toBeTruthy();
  });
});

describe("VR investigations page", () => {
  it("opens the existing target-first intake from + new", async () => {
    const user = userEvent.setup();
    const onOpenIntake = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      data: [],
      error: null,
      meta: { total: 0, offset: 0, limit: 50 },
    })));
    renderRoute("vr:investigations", { onOpenIntake });

    await user.click(await screen.findByRole("button", { name: "+ new" }));
    expect(onOpenIntake).toHaveBeenCalledWith({ moduleId: "vr" });
  });
});
