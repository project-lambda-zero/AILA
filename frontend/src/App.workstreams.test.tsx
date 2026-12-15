// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "./App";
import type { ModulePageProps } from "./console/contract";
import type { WorkstreamChatProps } from "./console/workstreams/WorkstreamChat";

const chatProps = vi.hoisted(() => ({
  current: new Map<string, WorkstreamChatProps>(),
}));

vi.mock("./api/auth", () => {
  const state = {
    status: "authed",
    user: { id: "user-1", username: "operator", role: "operator", team_id: "team-1" },
  };
  return { useAuth: <T,>(selector: (current: typeof state) => T): T => selector(state) };
});
vi.mock("./api/cost", () => ({ useCostRoi: () => ({ data: undefined }) }));
vi.mock("./api/onboarding", () => ({ usePlatformSchema: () => ({ data: { onboardingCompleted: true } }) }));
vi.mock("./api/liveEvents", () => ({
  LiveEventsProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("./console/workstreams/WorkstreamChat", () => ({
  default: (props: WorkstreamChatProps) => {
    chatProps.current.set(props.pane.id, props);
    const draft = props.pane.kind === "orchestrator" ? props.workstream.draft : props.pane.draft ?? "";
    return (
      <div
        data-testid={`chat-${props.pane.id}`}
        data-workstream-id={props.workstream.id}
        data-session-id={props.pane.kind === "orchestrator" ? props.workstream.sessionId ?? "" : props.pane.sessionId ?? ""}
      >
        <input
          aria-label={`Draft ${props.pane.id}`}
          value={draft}
          onChange={(event) => props.onDraftChange(props.workstream.id, props.pane.id, event.target.value)}
        />
        <button
          type="button"
          onClick={() => props.onSessionChange(
            props.workstream.id,
            props.pane.id,
            `session-${props.workstream.id}`,
            draft.trim() || undefined,
          )}
        >
          Session {props.pane.id}
        </button>
      </div>
    );
  },
}));
vi.mock("./console/workstreams/WorkstreamTabs", () => ({
  WorkstreamTabs: ({
    workstreams: items,
    activeWorkstreamId,
    onSelect,
    onNew,
    onClose,
  }: {
    workstreams: Array<{ id: string; title: string }>;
    activeWorkstreamId: string | null;
    onSelect: (id: string) => void;
    onNew: () => void;
    onClose: (id: string) => void;
  }) => (
    <nav aria-label="Workstreams">
      {items.map((workstream, index) => (
        <span key={workstream.id} data-active={workstream.id === activeWorkstreamId}>
          <button type="button" onClick={() => onSelect(workstream.id)}>select {workstream.title} {index + 1}</button>
          <button type="button" onClick={() => onClose(workstream.id)}>close {workstream.title} {index + 1}</button>
        </span>
      ))}
      <button type="button" onClick={onNew}>New workstream</button>
    </nav>
  ),
}));
vi.mock("./console/pages/registry", () => ({
  resolvePage: (key: string) => {
    if (!["platform:docs", "vr:targets", "vr:xray", "xray", "malware:xray"].includes(key)) return null;
    return {
      title: key === "platform:docs" ? "docs" : key === "vr:targets" ? "targets" : "x-ray",
      render: (props: ModulePageProps) => (
        <div
          data-testid={`page-${key}`}
          data-window-id={props.windowId}
          data-registry-key={key}
          data-entity-id={props.investigationId ?? ""}
          data-focused={String(Boolean(props.isFocused))}
        >
          <span>{props.title}</span>
          <input aria-label={`Page input ${key}`} defaultValue="" />
          <button type="button" onClick={props.onMinimize}>minimize {key}</button>
          <button type="button" onClick={props.onBack}>close {key}</button>
          <button type="button" onClick={() => props.onNavigate("records")}>records {key}</button>
        </div>
      ),
    };
  },
}));
vi.mock("./console/LeftRail", () => ({
  default: ({
    moduleId,
    bound,
    adminOpen,
    onSelectModule,
    onBind,
    onOpenPage,
    onOpenSettings,
  }: {
    moduleId: string;
    bound: { id: string; title: string } | null;
    adminOpen: boolean;
    onSelectModule: (id: string) => void;
    onBind: (bound: { id: string; title: string } | null) => void;
    onOpenPage: (module: string, page: string, label: string, investigationId?: string | null) => void;
    onOpenSettings: () => void;
  }) => (
    <div data-testid="full-current-rail" data-module-id={moduleId} data-bound-id={bound?.id ?? ""}>
      <button type="button" onClick={() => onSelectModule("vr")}>select vr module</button>
      <button type="button" onClick={() => onSelectModule("malware")}>select malware module</button>
      <button type="button" onClick={() => onOpenPage("platform", "docs", "docs")}>open docs</button>
      <button type="button" onClick={() => onOpenPage("vr", "targets", "targets")}>open targets</button>
      <button type="button" onClick={() => onBind({ id: "inv-1", title: "Investigation one" })}>bind investigation</button>
      <button type="button" onClick={onOpenSettings}>rail user settings</button>
      {adminOpen ? <button type="button" onClick={() => onOpenPage("admin", "sessions", "sessions")}>admin sessions</button> : null}
    </div>
  ),
}));
vi.mock("./console/widgets/WidgetHost", () => ({
  default: ({ moduleId, boundId }: { moduleId: string; boundId: string | null }) => (
    <div data-testid="widget-host" data-module-id={moduleId} data-bound-id={boundId ?? ""} />
  ),
}));
vi.mock("./console/IntakeWizard", () => ({ default: () => <div>intake fixture</div> }));
vi.mock("./console/Login", () => ({ default: () => <div>login fixture</div> }));
vi.mock("./console/NotificationsCenter", () => ({ default: () => null }));
vi.mock("./console/SettingsOverlay", () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <div role="dialog" aria-label="User settings"><button type="button" onClick={onClose}>Close settings</button></div>
  ),
}));
vi.mock("./console/toast", () => ({ ToastViewport: () => null }));
vi.mock("./console/CommandPalette", () => ({ default: () => null }));
vi.mock("./console/wizards", () => ({ resolveWizard: () => null }));

beforeEach(() => {
  localStorage.clear();
  chatProps.current.clear();
  window.history.replaceState(null, "", "/");
  vi.stubGlobal("matchMedia", vi.fn((media: string) => ({
    media,
    matches: false,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

function openDrawer(): void {
  fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
}

function activeWorkstreamId(): string {
  const panes = document.querySelector(".workstream-panes");
  if (!(panes instanceof HTMLElement) || !panes.dataset.workstreamId) throw new Error("Missing active workstream");
  return panes.dataset.workstreamId;
}

function emitLayout(actions: Parameters<WorkstreamChatProps["onLayoutActions"]>[1]): void {
  const workstreamId = activeWorkstreamId();
  const props = chatProps.current.get(`${workstreamId}:orchestrator`);
  if (!props) throw new Error("Missing orchestrator props");
  act(() => props.onLayoutActions(workstreamId, actions));
}

describe("workstream shell integration", () => {
  it("starts minimized with one VR objective and exposes the complete drawer, settings, and resizer", async () => {
    render(<App />);

    const workstreamId = activeWorkstreamId();
    expect(await screen.findByTestId(`chat-${workstreamId}:orchestrator`)).toBeTruthy();
    expect(await screen.findByTestId("widget-host")).toHaveProperty("dataset.moduleId", "vr");
    expect(screen.getByRole("button", { name: "Admin settings" })).toBeTruthy();
    expect(screen.queryByTestId("full-current-rail")).toBeNull();
    expect(screen.queryByRole("separator", { name: "Resize navigation" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Admin settings" }));
    expect(screen.getByTestId("full-current-rail").getAttribute("data-module-id")).toBe("vr");
    expect(screen.getByRole("button", { name: "admin sessions" })).toBeTruthy();
    expect(screen.getByRole("separator", { name: "Resize navigation" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("separator", { name: "Resize navigation" }), { key: "ArrowRight" });
    expect(screen.getByRole("separator", { name: "Resize navigation" }).getAttribute("aria-valuenow")).toBe("336");

    fireEvent.click(screen.getByRole("button", { name: "rail user settings" }));
    expect(await screen.findByRole("dialog", { name: "User settings" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    fireEvent.click(screen.getByRole("button", { name: "User settings" }));
    expect(await screen.findByRole("dialog", { name: "User settings" })).toBeTruthy();
  });

  it("creates, resumes, and closes tabs without sharing bindings, sessions, or drafts", async () => {
    render(<App />);
    const vrId = activeWorkstreamId();
    const vrPane = `${vrId}:orchestrator`;
    fireEvent.change(await screen.findByRole("textbox", { name: `Draft ${vrPane}` }), { target: { value: "VR draft" } });
    fireEvent.click(screen.getByRole("button", { name: `Session ${vrPane}` }));

    openDrawer();
    fireEvent.click(screen.getByRole("button", { name: "select malware module" }));
    const malwareId = activeWorkstreamId();
    expect(malwareId).not.toBe(vrId);
    expect(screen.getByRole("textbox", { name: `Draft ${malwareId}:orchestrator` })).toHaveProperty("value", "");
    fireEvent.change(screen.getByRole("textbox", { name: `Draft ${malwareId}:orchestrator` }), { target: { value: "Malware draft" } });

    fireEvent.click(screen.getByRole("button", { name: "New workstream" }));
    const explicitId = activeWorkstreamId();
    expect(explicitId).not.toBe(malwareId);
    expect(screen.getAllByRole("button", { name: /^select / })).toHaveLength(3);

    openDrawer();
    fireEvent.click(screen.getByRole("button", { name: "select vr module" }));
    expect(activeWorkstreamId()).toBe(vrId);
    expect(screen.getByRole("textbox", { name: `Draft ${vrPane}` })).toHaveProperty("value", "VR draft");
    expect(screen.getByTestId(`chat-${vrPane}`).getAttribute("data-session-id")).toBe(`session-${vrId}`);

    fireEvent.click(screen.getByRole("button", { name: "close VR draft 1" }));
    expect(screen.queryByTestId(`chat-${vrPane}`)).toBeNull();
    expect(activeWorkstreamId()).not.toBe(vrId);
    expect(screen.queryByText(/plan review|risk tier|execution mode/i)).toBeNull();
  });

  it("shares page and pane identity across split, focus, minimize, reload, and X-Ray launch", () => {
    const first = render(<App />);
    openDrawer();
    fireEvent.click(screen.getByRole("button", { name: "open docs" }));
    const docsId = screen.getByTestId("page-platform:docs").getAttribute("data-window-id");
    expect(document.querySelectorAll(".workstream-pane")).toHaveLength(2);

    openDrawer();
    fireEvent.click(screen.getByRole("button", { name: "open targets" }));
    expect(document.querySelectorAll(".workstream-pane")).toHaveLength(3);
    expect(screen.getByTestId("page-vr:targets").getAttribute("data-focused")).toBe("true");

    fireEvent.mouseDown(screen.getByTestId("page-platform:docs"));
    expect(screen.getByTestId("page-platform:docs").getAttribute("data-focused")).toBe("true");
    expect(screen.getByTestId("page-vr:targets")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "minimize platform:docs" }));
    expect(screen.queryByTestId("page-platform:docs")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "restore platform · docs" }));
    expect(screen.getByTestId("page-platform:docs").getAttribute("data-window-id")).toBe(docsId);

    first.unmount();
    render(<App />);
    expect(screen.getByTestId("page-platform:docs").getAttribute("data-window-id")).toBe(docsId);
    expect(screen.getByTestId("page-vr:targets")).toBeTruthy();

    openDrawer();
    fireEvent.click(screen.getByRole("button", { name: "bind investigation" }));
    expect(screen.getByTestId("page-xray").getAttribute("data-entity-id")).toBe("inv-1");
    openDrawer();
    expect(screen.getByTestId("full-current-rail").getAttribute("data-bound-id")).toBe("inv-1");
  });

  it("fails unsafe directives closed and undoes an entire valid agent batch without approval prompts", () => {
    render(<App />);
    const workstreamId = activeWorkstreamId();
    const orchestratorId = `${workstreamId}:orchestrator`;

    emitLayout([{
      id: "unsupported",
      action: "open",
      pane: { kind: "page", title: "Unsupported", module_id: "vr", registry_key: "vr:not-real" },
    }]);
    expect(screen.queryByTestId("page-vr:not-real")).toBeNull();
    expect(screen.getByText("Layout unchanged")).toBeTruthy();

    fireEvent.change(screen.getByRole("textbox", { name: `Draft ${orchestratorId}` }), { target: { value: "do not destroy" } });
    emitLayout([{ id: "protected", action: "close", pane_id: orchestratorId }]);
    expect(screen.getByTestId(`chat-${orchestratorId}`)).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: `Draft ${orchestratorId}` }), { target: { value: "" } });

    openDrawer();
    fireEvent.click(screen.getByRole("button", { name: "bind investigation" }));
    emitLayout([
      {
        id: "open-docs",
        action: "open",
        pane_id: "agent-docs",
        pane: { kind: "page", title: "Docs", module_id: "platform", registry_key: "platform:docs" },
      },
      {
        id: "split-specialist",
        action: "split",
        pane_id: orchestratorId,
        pane: {
          kind: "specialist",
          title: "Halvar",
          module_id: "vr",
          investigation_id: "inv-1",
          branch_id: "branch-1",
        },
      },
    ]);
    expect(screen.getByTestId("page-platform:docs")).toBeTruthy();
    expect(document.querySelector(".workstream-pane--specialist")).not.toBeNull();
    const specialist = [...chatProps.current.values()].find((props) => props.pane.kind === "specialist");
    if (!specialist) throw new Error("Missing specialist props");
    act(() => specialist.onSessionChange(workstreamId, specialist.pane.id, "specialist-session"));
    expect(screen.getByTestId(`chat-${specialist.pane.id}`).getAttribute("data-session-id")).toBe("specialist-session");
    expect(screen.getByTestId(`chat-${orchestratorId}`).getAttribute("data-session-id")).toBe("");
    expect(screen.getByText("Dante updated the layout")).toBeTruthy();
    expect(screen.queryByText(/approve layout|review plan|risk tier/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.queryByTestId("page-platform:docs")).toBeNull();
    expect(document.querySelector(".workstream-pane--specialist")).toBeNull();

    emitLayout([{ id: "agent-focus", action: "focus", pane_id: orchestratorId }]);
    expect(document.querySelector(`[data-pane-id="${orchestratorId}"]`)?.classList.contains("is-focused")).toBe(true);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByText("Dante updated the layout")).toBeNull();
    expect(screen.getByTestId("page-xray").getAttribute("data-focused")).toBe("true");
  });

  it("lets users pin a pane and rejects agent-directed closure", async () => {
    render(<App />);
    const workstreamId = activeWorkstreamId();
    const orchestratorId = `${workstreamId}:orchestrator`;
    await screen.findByTestId(`chat-${orchestratorId}`);

    fireEvent.click(screen.getByRole("button", { name: "Pin Orchestrator" }));
    emitLayout([{ id: "close-pinned", action: "close", pane_id: orchestratorId }]);

    expect(screen.getByTestId(`chat-${orchestratorId}`)).toBeTruthy();
    expect(screen.getByText("Layout unchanged")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unpin Orchestrator" })).toBeTruthy();
  });

  it("rejects agent closure of an edited page until its fields are pristine", async () => {
    render(<App />);
    const workstreamId = activeWorkstreamId();
    await screen.findByTestId(`chat-${workstreamId}:orchestrator`);
    emitLayout([{
      id: "open-dirty-page",
      action: "open",
      pane_id: "agent-docs",
      pane: { kind: "page", title: "Docs", module_id: "platform", registry_key: "platform:docs" },
    }]);

    const input = await screen.findByRole("textbox", { name: "Page input platform:docs" });
    fireEvent.change(input, { target: { value: "unsaved" } });
    emitLayout([{ id: "close-dirty-page", action: "close", pane_id: "agent-docs" }]);
    expect(screen.getByTestId("page-platform:docs")).toBeTruthy();

    fireEvent.change(input, { target: { value: "" } });
    emitLayout([{ id: "close-clean-page", action: "close", pane_id: "agent-docs" }]);
    expect(screen.queryByTestId("page-platform:docs")).toBeNull();
  });

  it("does not undo a later user focus when the advertised agent transaction is stale", async () => {
    render(<App />);
    const workstreamId = activeWorkstreamId();
    const orchestratorId = `${workstreamId}:orchestrator`;
    const chat = await screen.findByTestId(`chat-${orchestratorId}`);
    emitLayout([{
      id: "open-stale-docs",
      action: "open",
      pane_id: "agent-docs",
      pane: { kind: "page", title: "Docs", module_id: "platform", registry_key: "platform:docs" },
    }]);
    fireEvent.mouseDown(chat);

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));

    expect(screen.getByTestId("page-platform:docs")).toBeTruthy();
    expect(screen.getByTestId(`chat-${orchestratorId}`)).toBeTruthy();
    expect(screen.getByText("Later layout changes must be undone first.")).toBeTruthy();
  });
});
