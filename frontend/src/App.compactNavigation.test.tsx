// @vitest-environment jsdom

import { readFileSync } from "node:fs";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import App from "./App";
import { clearTeamScope, configureApi, setTeamScope, syncTeamScopeIdentity } from "./api/client";
import { clearToasts, dismissToast, toast } from "./console/toast";
import type { ModulePageProps } from "./console/contract";
import { ConsoleWindow } from "./console/window";

const queryClients: QueryClient[] = [];

function renderApp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClients.push(client);
  return render(<QueryClientProvider client={client}><App /></QueryClientProvider>);
}

vi.mock("./api/auth", () => {
  const state = {
    status: "authed",
    user: { id: "user-1", username: "operator", role: "admin", team_id: "team-1" },
  };
  return { useAuth: Object.assign(<T,>(selector: (current: typeof state) => T): T => selector(state), { subscribe: () => () => {} }) };
});
vi.mock("./api/admin", () => ({ useTeamScope: () => ({ query: { isPending: false, isError: false }, teams: [{ id: "team-1", name: "Team One" }], teamId: "team-1", isPlatformAdmin: false, canSwitchTeam: false, ready: true, generation: 0 }), useIsAdmin: () => true, useIsGodTierAdmin: () => false }));
vi.mock("./api/onboarding", () => ({ usePlatformSchema: () => ({ data: { onboardingCompleted: true } }) }));
vi.mock("./api/cost", () => ({
  useCostRoi: () => ({ data: { run_count: 0, roi_percentage: 0, llm_cost_usd: 0 } }),
}));
vi.mock("./api/liveEvents", () => ({
  LiveEventsProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("./console/workstreams/WorkstreamChat", () => ({ default: () => <div>chat fixture</div> }));
vi.mock("./console/widgets/WidgetHost", () => ({ default: () => null }));
vi.mock("./console/pages/registry", () => ({
  resolvePage: (key: string) => {
    if (key === "platform:docs") return { title: "docs", render: () => <div>docs fixture</div> };
    if (key === "admin:global-search") return {
      title: "global search",
      render: ({ windowId, title, isFullscreen, onBack, onMinimize, onToggleFullscreen }: ModulePageProps) => (
        <ConsoleWindow
          id={windowId}
          title={title}
          kind="page"
          isFocused
          isFullscreen={isFullscreen}
          onClose={onBack}
          onMinimize={onMinimize}
          onToggleFullscreen={onToggleFullscreen}
        >
          <div>admin global search fixture</div>
        </ConsoleWindow>
      ),
    };
    return null;
  },
}));
vi.mock("./console/IntakeWizard", () => ({ default: () => <div>intake fixture</div> }));
vi.mock("./console/LeftRail", () => ({
  default: ({
    onOpenSettings,
    onSelectModule,
    onOpenPage,
  }: {
    onOpenSettings: () => void;
    onSelectModule: (moduleId: string) => void;
    onOpenPage: (moduleKey: string, section: string, label: string) => void;
  }) => (
    <>
      <button type="button">rail first</button>
      <button type="button" onClick={() => onSelectModule("malware")}>select malware module</button>
      <button type="button" onClick={() => onOpenPage("admin", "global-search", "global search")}>admin global search</button>
      <button type="button" onClick={onOpenSettings}>user settings</button>
      <button type="button">rail last</button>
    </>
  ),
}));
vi.mock("./console/Login", () => ({ default: () => <div>login fixture</div> }));
vi.mock("./console/NotificationsCenter", () => ({ default: () => null }));
vi.mock("./console/SettingsOverlay", () => ({
  default: ({ onClose, invokerRef }: { onClose: () => void; invokerRef: React.RefObject<HTMLButtonElement | null> }) => {
    const closeRef = useRef<HTMLButtonElement>(null);
    useEffect(() => {
      closeRef.current?.focus();
      return () => invokerRef.current?.focus();
    }, [invokerRef]);
    return (
      <div role="dialog" aria-label="User settings">
        <button ref={closeRef} type="button" onClick={onClose}>Close settings</button>
      </div>
    );
  },
}));
vi.mock("./console/wizards", () => ({ resolveWizard: () => null }));

const shellCss = [
  "src/styles/globals.css",
  "src/styles/workstream-shell.css",
  "src/console/navigationGeometry.css",
].map((path) => readFileSync(path, "utf8")).join("\n");
let shellStyle: HTMLStyleElement;

beforeEach(() => {
  shellStyle = document.createElement("style");
  shellStyle.textContent = shellCss;
  document.head.append(shellStyle);
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: { total: 0, items: [] } }), {
    headers: { "content-type": "application/json" },
  })));
  window.history.replaceState(null, "", "/");
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("matchMedia", vi.fn((media: string) => ({
    media,
    matches: media === "(max-width: 900px)" && window.innerWidth <= 900,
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
  shellStyle.remove();
  for (const client of queryClients.splice(0)) client.clear();
  clearToasts();
  clearTeamScope();
  syncTeamScopeIdentity(null);
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("compact primary navigation", () => {
  it("clears composed shell toasts only through the effective-transition owner", () => {
    configureApi({
      getToken: () => null,
      renewSession: async () => null,
      onTeamScopeTransition: clearToasts,
    });
    syncTeamScopeIdentity({ id: "user-1", role: "admin", team_id: "team-1" });
    setTeamScope("team-1");
    renderApp();
    let dismissedId = 0;
    act(() => {
      toast.info("same-team-visible");
      dismissedId = toast.success("same-team-history");
    });
    act(() => dismissToast(dismissedId));

    act(() => setTeamScope("team-1"));
    expect(screen.getByText("same-team-visible")).toBeTruthy();
    expect(screen.getByText("same-team-history")).toBeTruthy();

    act(() => setTeamScope("team-2"));
    expect(screen.queryByText("same-team-visible")).toBeNull();
    expect(screen.queryByText("same-team-history")).toBeNull();
    expect(screen.queryByRole("region", { name: "Operator notifications" })).toBeNull();
  });

  it("keeps tabs and search in the compact bar and docs/page controls in the drawer", async () => {
    renderApp();
    expect(document.querySelectorAll(".shell-topbar")).toHaveLength(1);
    expect(document.querySelector(".shell-workstream-bar")).toBeNull();
    expect(screen.getByRole("tab", { name: "New · vulnerability research" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    fireEvent.click(screen.getByRole("button", { name: "docs" }));
    expect(screen.getByText("docs fixture")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    fireEvent.click(screen.getByRole("button", { name: "Enter fullscreen" }));
    expect(screen.getByRole("button", { name: "Exit fullscreen" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Exit fullscreen" }));
    expect(screen.getByRole("button", { name: "Enter fullscreen" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss navigation" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Console navigation" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByRole("dialog", { name: "command palette" })).toBeTruthy();
  });

  it("keeps scope and search independently operable at 800px", async () => {
    vi.stubGlobal("innerWidth", 800);
    renderApp();

    fireEvent.click(screen.getByRole("button", { name: /^Effective scope:/ }));
    const settings = await screen.findByRole("dialog", { name: "User settings" });
    fireEvent.click(within(settings).getByRole("button", { name: "Close settings" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "User settings" })).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByRole("dialog", { name: "command palette" })).toBeTruthy();
  });

  it("opens the modal rail at 900px and retains the desktop rail at 901px", () => {
    vi.stubGlobal("innerWidth", 900);
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    const compactRail = screen.getByRole("dialog", { name: "Console navigation" });
    expect(compactRail.getAttribute("aria-modal")).toBe("true");

    cleanup();
    vi.stubGlobal("innerWidth", 901);
    renderApp();
    const desktopRail = document.getElementById("console-navigation") as HTMLElement;
    expect(desktopRail.getAttribute("role")).toBeNull();
    expect(desktopRail.getAttribute("aria-modal")).toBeNull();
    expect(desktopRail.getAttribute("aria-hidden")).toBe("false");
    expect(desktopRail.inert).toBe(false);
    expect(screen.getByRole("button", { name: "rail first" })).toBeTruthy();
  });

  it("restores compact Settings to the visible menu instead of the hidden rail invoker", async () => {
    renderApp();
    const menu = screen.getByRole("button", { name: "Open navigation" });
    fireEvent.click(menu);
    const opener = screen.getByRole("button", { name: "user settings" });
    opener.focus();
    fireEvent.click(opener);

    const dialog = await screen.findByRole("dialog", { name: "User settings" });
    const close = within(dialog).getByRole("button", { name: "Close settings" });
    await waitFor(() => expect(document.activeElement).toBe(close));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Console navigation" })).toBeNull());

    fireEvent.click(close);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "User settings" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(menu));
  });
});

describe("navigation selection lifecycle", () => {
  it("keeps the expanded desktop rail open after module and admin page selection", () => {
    vi.stubGlobal("innerWidth", 901);
    renderApp();
    const rail = document.getElementById("console-navigation") as HTMLElement;

    fireEvent.click(screen.getByRole("button", { name: "select malware module" }));
    expect(rail.getAttribute("aria-hidden")).toBe("false");
    expect(rail.inert).toBe(false);
    expect(screen.getByRole("button", { name: "Close navigation" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "admin global search" }));
    expect(screen.getByText("admin global search fixture")).toBeTruthy();
    expect(rail.getAttribute("aria-hidden")).toBe("false");
    expect(rail.inert).toBe(false);
    expect(screen.getByRole("button", { name: "select malware module" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Close navigation" }));
    expect(rail.getAttribute("aria-hidden")).toBe("true");
    expect(rail.inert).toBe(true);
    expect(screen.getByRole("button", { name: "Open navigation" })).toBeTruthy();
  });

  it("closes the compact drawer after module selection and restores menu focus", async () => {
    renderApp();
    const menu = screen.getByRole("button", { name: "Open navigation" });
    fireEvent.click(menu);
    fireEvent.click(screen.getByRole("button", { name: "select malware module" }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Console navigation" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(menu));
    expect(screen.getByRole("tab", { name: "New · malware analysis" })).toBeTruthy();
  });
});

describe("desktop window geometry", () => {
  it("places page windows after the actual rail width without horizontal offscreen insets", () => {
    vi.stubGlobal("innerWidth", 1440);
    renderApp();
    fireEvent.click(screen.getByRole("button", { name: "admin global search" }));

    const main = document.querySelector(".shell-main") as HTMLElement;
    const rail = document.getElementById("console-navigation") as HTMLElement;
    const pageWindow = screen.getByRole("dialog", { name: "admin · global search" });
    const mainStyle = window.getComputedStyle(main);
    expect(mainStyle.left).toBe("0px");
    expect(mainStyle.right).toBe("0px");
    expect(window.getComputedStyle(rail).position).toBe("relative");
    expect(rail.style.getPropertyValue("--navigation-drawer-width")).toBe("320px");
    expect(pageWindow.style.position).toBe("absolute");
    expect(pageWindow.style.inset).toBe("0px");

    fireEvent.keyDown(screen.getByRole("separator", { name: "Resize navigation" }), { key: "End" });
    expect(rail.style.getPropertyValue("--navigation-drawer-width")).toBe("480px");

    fireEvent.click(within(rail).getByRole("button", { name: "Enter fullscreen" }));
    expect(pageWindow.style.position).toBe("fixed");
    expect(pageWindow.style.inset).toBe("0px");
    fireEvent.click(within(pageWindow).getByRole("button", { name: "Exit fullscreen" }));
    expect(pageWindow.style.position).toBe("absolute");

    fireEvent.click(screen.getByRole("button", { name: "Close navigation" }));
    const minimizedRail = document.querySelector(".shell-rail-minimized") as HTMLElement;
    expect(window.getComputedStyle(rail).position).toBe("absolute");
    expect(window.getComputedStyle(minimizedRail).position).toBe("relative");
    expect(window.getComputedStyle(minimizedRail).flexBasis).toBe("70px");
    expect(pageWindow.style.position).toBe("absolute");
    expect(pageWindow.style.inset).toBe("0px");
  });
});

describe("shell keyboard and page semantics", () => {
  it("starts keyboard navigation with a workspace skip link and one shell main", async () => {
    vi.stubGlobal("innerWidth", 1440);
    const user = userEvent.setup();
    renderApp();

    const skip = screen.getByRole("link", { name: "Skip to workspace" });
    await user.tab();
    expect(document.activeElement).toBe(skip);
    expect(skip.getAttribute("href")).toBe("#console-workspace");
    const workspace = document.getElementById("console-workspace");
    expect(workspace?.tabIndex).toBe(-1);
    expect(screen.getAllByRole("main")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "admin global search" }));
    expect(screen.getByRole("dialog", { name: "admin · global search" })).toBeTruthy();
    expect(screen.getAllByRole("main")).toHaveLength(1);
  });
});

describe("command palette accessibility", () => {
  it("exposes keyboard and pointer selection while retaining input focus", async () => {
    const user = userEvent.setup();
    renderApp();
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });

    const palette = await screen.findByRole("dialog", { name: "command palette" });
    const input = within(palette).getByRole("combobox", { name: "filter commands" });
    const list = within(palette).getByRole("listbox", { name: "commands" });
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.getAttribute("aria-autocomplete")).toBe("list");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(input.getAttribute("aria-controls")).toBe(list.id);

    const options = within(list).getAllByRole("option");
    expect(options.length).toBeGreaterThan(2);
    const optionIds = options.map((option) => option.id);
    expect(new Set(optionIds).size).toBe(optionIds.length);
    for (const id of optionIds) expect(id).not.toMatch(/\s/);
    expect(options[0].id).not.toBe("");
    expect(options[0].getAttribute("aria-selected")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0].id);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(document.activeElement).toBe(input);
    expect(options[0].getAttribute("aria-selected")).toBe("false");
    expect(options[1].getAttribute("aria-selected")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[1].id);

    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(options[0].getAttribute("aria-selected")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0].id);

    fireEvent.mouseEnter(options[2]);
    expect(document.activeElement).toBe(input);
    expect(options[2].getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(input.getAttribute("aria-activedescendant")).toBe(options[2].id));
    await user.click(options[2]);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "command palette" })).toBeNull());
  });

  it("clears the command filter and closes on Escape even with a query", async () => {
    renderApp();
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });

    const palette = await screen.findByRole("dialog", { name: "command palette" });
    const input = within(palette).getByRole("combobox", { name: "filter commands" }) as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(input));

    fireEvent.change(input, { target: { value: "global search" } });
    fireEvent.click(within(palette).getByRole("button", { name: "Clear command filter" }));
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: "systems" } });
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "command palette" })).toBeNull());
  });

  it("uses a whitespace-free active descendant for an admin label with spaces", async () => {
    renderApp();
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });

    const palette = await screen.findByRole("dialog", { name: "command palette" });
    const input = within(palette).getByRole("combobox", { name: "filter commands" });
    const list = within(palette).getByRole("listbox", { name: "commands" });
    await waitFor(() => expect(document.activeElement).toBe(input));

    fireEvent.change(input, { target: { value: "Global search" } });
    const adminOption = within(list).getByRole("option", { name: /^global search\s*admin · platform$/ });
    expect(adminOption.getAttribute("aria-selected")).toBe("false");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(document.activeElement).toBe(input);
    const activeId = input.getAttribute("aria-activedescendant");
    expect(activeId).not.toBeNull();
    expect(activeId).not.toMatch(/\s/);
    expect(activeId).toBe(adminOption.id);
    expect(adminOption.getAttribute("aria-selected")).toBe("true");
  });
});

describe("compact navigation drawer isolation", () => {
  it("inerts every outer branch, restores prior states, and contains keyboard focus", async () => {
    const user = userEvent.setup();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClients.push(client);
    render(
      <QueryClientProvider client={client}>
        <>
          <button type="button">outside action</button>
          <button type="button">previously inert</button>
          <App />
        </>
      </QueryClientProvider>,
    );
    const outside = screen.getByRole("button", { name: "outside action" }) as HTMLButtonElement;
    const previouslyInert = screen.getByRole("button", { name: "previously inert" }) as HTMLButtonElement;
    previouslyInert.inert = true;
    const menu = screen.getByRole("button", { name: "Open navigation" });
    fireEvent.click(menu);

    const drawer = screen.getByRole("dialog", { name: "Console navigation" });
    const first = screen.getByRole("button", { name: "docs" });
    const last = screen.getByRole("button", { name: "rail last" });
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(menu.closest("[inert]")).not.toBeNull();
    expect(screen.getByLabelText("Console workspace").closest("[inert]")).not.toBeNull();
    expect(outside.closest("[inert]")).not.toBeNull();
    expect(previouslyInert.inert).toBe(true);
    expect(drawer.getAttribute("aria-modal")).toBe("true");

    await user.tab({ shift: true });
    await waitFor(() => expect(document.activeElement).toBe(last));
    await user.tab();
    await waitFor(() => expect(document.activeElement).toBe(first));
    fireEvent.keyDown(first, { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Console navigation" })).toBeNull());
    expect(outside.closest("[inert]")).toBeNull();
    expect(previouslyInert.inert).toBe(true);
    expect(menu.closest("[inert]")).toBeNull();
    expect(screen.getByLabelText("Console workspace").closest("[inert]")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(menu));
  });

  it("retains an explicit close control and restores the menu invoker", async () => {
    renderApp();
    const menu = screen.getByRole("button", { name: "Open navigation" });
    fireEvent.click(menu);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "docs" })));

    fireEvent.click(screen.getByRole("button", { name: "Dismiss navigation" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Console navigation" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(menu));
  });

  it("lets a nested command dialog own Escape and Tab without closing the drawer", async () => {
    renderApp();
    await act(async () => { await Promise.resolve(); });
    const menu = screen.getByRole("button", { name: "Open navigation" });
    fireEvent.click(menu);
    const first = screen.getByRole("button", { name: "docs" });
    await waitFor(() => expect(document.activeElement).toBe(first));

    fireEvent.keyDown(first, { key: "k", ctrlKey: true });
    const palette = await screen.findByRole("dialog", { name: "command palette" });
    const input = within(palette).getByRole("combobox", { name: "filter commands" });
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(document.getElementById("console-navigation")).not.toBeNull();
    expect(menu.closest("[inert]")).not.toBeNull();

    fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
    expect(palette.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "command palette" })).toBeNull());
    expect(document.getElementById("console-navigation")).not.toBeNull();
    expect(menu.closest("[inert]")).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(first));

    fireEvent.keyDown(first, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Console navigation" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(menu));
  });
});
