// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import App from "./App";
import type { ModulePageProps } from "./console/contract";
import type { WorkstreamChatProps } from "./console/workstreams/WorkstreamChat";

const queryClients: QueryClient[] = [];

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClients.push(client);
  return render(<QueryClientProvider client={client}><App /></QueryClientProvider>);
}

vi.mock("./api/auth", () => {
  const state = { status: "authed", user: { id: "user-1", username: "operator", role: "operator", team_id: "team-1" } };
  return { useAuth: Object.assign(<T,>(selector: (current: typeof state) => T): T => selector(state), { subscribe: () => () => {} }) };
});
vi.mock("./api/admin", () => ({ useTeamScope: () => ({ query: { isPending: false, isError: false }, teams: [{ id: "team-1", name: "Team One" }], teamId: "team-1", isPlatformAdmin: false, canSwitchTeam: false, ready: true, generation: 0 }) }));
vi.mock("./api/onboarding", () => ({ usePlatformSchema: () => ({ data: { onboardingCompleted: true } }) }));
vi.mock("./api/cost", () => ({
  useCostRoi: () => ({ data: { run_count: 0, roi_percentage: 0, llm_cost_usd: 0 } }),
}));
vi.mock("./api/sessions", () => ({
  useSessions: () => ({ data: { total: 0, items: [] }, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock("./api/liveEvents", () => ({ LiveEventsProvider: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("./console/workstreams/WorkstreamChat", () => ({
  default: (props: WorkstreamChatProps) => (
    <div data-testid="focused-chat" data-workstream-id={props.workstream.id} data-session-id={props.workstream.sessionId ?? ""}>
      <input
        aria-label={`Draft ${props.workstream.id}`}
        value={props.workstream.draft}
        onChange={(event) => props.onDraftChange(props.workstream.id, event.target.value)}
      />
    </div>
  ),
}));
vi.mock("./console/pages/registry", () => ({
  resolvePage: (key: string) => {
    if (!["platform:docs", "vr:targets", "xray"].includes(key)) return null;
    return {
      title: key === "platform:docs" ? "docs" : key === "vr:targets" ? "targets" : "x-ray",
      render: (props: ModulePageProps) => (
        <div data-testid={`page-${key}`} data-window-id={props.windowId}>
          <button type="button" onClick={props.onMinimize}>minimize {key}</button>
        </div>
      ),
    };
  },
}));
vi.mock("./console/LeftRail", () => ({
  default: ({ onSelectModule, onOpenPage, workstreams, onRestorePage }: {
    onSelectModule: (id: string) => void;
    onOpenPage: (module: string, page: string, label: string) => void;
    workstreams: Array<{ id: string; title: string; page: unknown }>;
    onRestorePage: (workstreamId: string) => void;
  }) => (
    <div data-testid="full-current-rail">
      <button type="button" onClick={() => onSelectModule("malware")}>select malware module</button>
      <button type="button" onClick={() => onOpenPage("vr", "targets", "targets")}>open targets</button>
      {workstreams.filter((workstream) => workstream.page !== null).map((workstream) => (
        <button key={workstream.id} type="button" onClick={() => onRestorePage(workstream.id)}>
          restore {workstream.title}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("./console/IntakeWizard", () => ({ default: () => null }));
vi.mock("./console/Login", () => ({ default: () => <div>login fixture</div> }));
vi.mock("./console/widgets/WidgetHost", () => ({ default: () => null }));
vi.mock("./console/NotificationsCenter", () => ({ default: () => null }));
vi.mock("./console/SettingsOverlay", () => ({ default: () => null }));
vi.mock("./console/toast", () => ({ ToastViewport: () => null, clearToasts: () => {} }));
vi.mock("./console/CommandPalette", () => ({ default: () => null }));
vi.mock("./console/wizards", () => ({ resolveWizard: () => null }));

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.stubGlobal("matchMedia", vi.fn((media: string) => ({
    media, matches: false, onchange: null,
    addListener: () => undefined, removeListener: () => undefined,
    addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false,
  })));
});
afterEach(() => {
  cleanup();
  for (const client of queryClients.splice(0)) client.clear();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

function activeId(): string {
  const surface = document.querySelector(".workstream-surface");
  if (!(surface instanceof HTMLElement) || !surface.dataset.workstreamId) throw new Error("Missing workstream");
  return surface.dataset.workstreamId;
}

describe("single-surface workstream shell", () => {
  it("starts with one minimal composer, no widgets, and the full resizable drawer", async () => {
    renderApp();
    expect(await screen.findByTestId("focused-chat")).toBeTruthy();
    expect(document.querySelectorAll(".workstream-surface")).toHaveLength(1);
    expect(document.querySelector(".workstream-surface--empty")).not.toBeNull();
    expect(document.querySelector(".workstream-panes")).toBeNull();
    expect(document.querySelector(".shell-workstream-bar")).toBeNull();
    expect(document.querySelector('[data-testid="widget-host"]')).toBeNull();

    expect(screen.getByTestId("full-current-rail")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close navigation" })).toBeTruthy();
    const resize = screen.getByRole("separator", { name: "Resize navigation" });
    fireEvent.keyDown(resize, { key: "ArrowRight" });
    expect(resize.getAttribute("aria-valuenow")).toBe("336");
  });

  it("keeps drafts per tab and creates additional tabs only through New", async () => {
    renderApp();
    const vrId = activeId();
    fireEvent.change(await screen.findByRole("textbox", { name: `Draft ${vrId}` }), { target: { value: "VR draft" } });

    fireEvent.click(screen.getByRole("button", { name: "select malware module" }));
    const malwareId = activeId();
    expect(malwareId).not.toBe(vrId);
    fireEvent.click(screen.getByRole("button", { name: "New workstream" }));
    const secondMalwareId = activeId();
    expect(secondMalwareId).not.toBe(malwareId);
    expect(screen.getAllByRole("tab")).toHaveLength(3);

    fireEvent.click(screen.getByRole("tab", { name: "New · vulnerability research" }));
    expect(activeId()).toBe(vrId);
    expect(screen.getByRole("textbox", { name: `Draft ${vrId}` })).toHaveProperty("value", "VR draft");
    fireEvent.keyDown(screen.getByRole("tab", { name: "New · vulnerability research" }), { key: "Delete" });
    expect(activeId()).not.toBe(vrId);
  });

  it("renames the active durable workstream through double-click and F2", async () => {
    renderApp();
    await screen.findByTestId("focused-chat");
    const activeTab = screen.getByRole("tab", { name: "New · vulnerability research" });
    expect(screen.queryByRole("button", { name: "Rename active workstream" })).toBeNull();

    fireEvent.doubleClick(activeTab);
    fireEvent.change(screen.getByLabelText("Workstream name"), { target: { value: "Renamed objective" } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));

    const renamedTab = screen.getByRole("tab", { name: "Renamed objective" });
    expect(document.querySelector(".workstream-surface")?.getAttribute("aria-label")).toBe("Renamed objective");

    renamedTab.focus();
    fireEvent.keyDown(renamedTab, { key: "F2" });
    fireEvent.change(screen.getByLabelText("Workstream name"), { target: { value: "Keyboard renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(screen.getByRole("tab", { name: "Keyboard renamed" })).toBeTruthy();
    expect(document.querySelector(".workstream-surface")?.getAttribute("aria-label")).toBe("Keyboard renamed");
  });

  it("replaces the focused page instead of stacking panes and retains its identity", async () => {
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "docs" }));
    const docsWorkstreamId = activeId();
    const docsId = screen.getByTestId("page-platform:docs").getAttribute("data-window-id");
    const rail = document.getElementById("console-navigation") as HTMLElement;
    expect(rail.getAttribute("aria-hidden")).toBe("false");
    expect(rail.inert).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "open targets" }));
    expect(screen.queryByTestId("page-platform:docs")).toBeNull();
    expect(screen.getByTestId("page-vr:targets")).toBeTruthy();
    expect(document.querySelectorAll(".workstream-surface")).toHaveLength(1);
    expect(rail.getAttribute("aria-hidden")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "minimize vr:targets" }));
    expect(await screen.findByTestId("focused-chat")).toBeTruthy();
    expect(document.querySelector(".shell-dock")).toBeNull();
    expect(rail.getAttribute("aria-hidden")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "docs" }));
    expect(screen.getByTestId("page-platform:docs").getAttribute("data-window-id")).toBe(docsId);
    expect(docsId).toBe(`${docsWorkstreamId}:page`);
  });

  it("restores a retained page from its owning workstream without replacing its window", async () => {
    renderApp();
    await screen.findByTestId("focused-chat");
    fireEvent.click(screen.getByRole("button", { name: "docs" }));
    const docsWorkstreamId = activeId();
    const originalWindowId = screen.getByTestId("page-platform:docs").getAttribute("data-window-id");

    fireEvent.click(screen.getByRole("button", { name: "select malware module" }));
    expect(activeId()).not.toBe(docsWorkstreamId);
    expect(screen.queryByTestId("page-platform:docs")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "restore New · platform" }));
    expect(activeId()).toBe(docsWorkstreamId);
    expect(screen.getByTestId("page-platform:docs").getAttribute("data-window-id")).toBe(originalWindowId);
    expect(screen.queryByTestId("focused-chat")).toBeNull();
    expect(window.location.search).toContain("page=platform%3Adocs");
  });
});
