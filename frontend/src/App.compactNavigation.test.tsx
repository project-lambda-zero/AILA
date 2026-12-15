// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "./App";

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
vi.mock("./console/workstreams/WorkstreamChat", () => ({ default: () => <div>chat fixture</div> }));
vi.mock("./console/pages/registry", () => ({
  resolvePage: (key: string) => key === "platform:docs" ? { render: () => <div>docs fixture</div> } : null,
}));
vi.mock("./console/widgets/WidgetHost", () => ({ default: () => null }));
vi.mock("./console/IntakeWizard", () => ({ default: () => <div>intake fixture</div> }));
vi.mock("./console/LeftRail", () => ({
  default: ({ onOpenSettings }: { onOpenSettings: () => void }) => (
    <>
      <button type="button">rail first</button>
      <button type="button" onClick={onOpenSettings}>user settings</button>
      <button type="button">rail last</button>
    </>
  ),
}));
vi.mock("./console/Login", () => ({ default: () => <div>login fixture</div> }));
vi.mock("./console/NotificationsCenter", () => ({ default: () => null }));
vi.mock("./console/SettingsOverlay", () => ({
  default: ({
    onClose,
    invokerRef,
  }: {
    onClose: () => void;
    invokerRef?: { current: HTMLElement | null };
  }) => {
    const closeRef = useRef<HTMLButtonElement>(null);
    useEffect(() => {
      const invoker = invokerRef?.current;
      closeRef.current?.focus({ preventScroll: true });
      return () => invoker?.focus({ preventScroll: true });
    }, [invokerRef]);
    return (
      <div role="dialog" aria-label="User settings">
        <button ref={closeRef} type="button" onClick={onClose}>Close settings</button>
      </div>
    );
  },
}));
vi.mock("./console/toast", () => ({ ToastViewport: () => null }));
vi.mock("./console/wizards", () => ({ resolveWizard: () => null }));

beforeEach(() => {
  localStorage.clear();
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
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("compact primary navigation", () => {
  it("keeps workstream controls and every named destination reachable at a 390px viewport", () => {
    render(<App />);
    const nav = screen.getByRole("navigation", { name: "Primary navigation" });
    const docsButton = within(nav).getByRole("button", { name: "docs" });

    expect(screen.getByRole("button", { name: "New workstream" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "vr" })).toBeTruthy();
    fireEvent.click(docsButton);
    expect(screen.getByText("docs fixture")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open navigation" })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "docs" })).toBeTruthy();
  });

  it("opens the modal rail at 900px and retains the desktop rail at 901px", () => {
    vi.stubGlobal("innerWidth", 900);
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    const compactRail = screen.getByRole("dialog", { name: "Console navigation" });
    expect(compactRail.getAttribute("aria-modal")).toBe("true");

    cleanup();
    vi.stubGlobal("innerWidth", 901);
    render(<App />);
    const desktopRail = document.getElementById("console-navigation") as HTMLElement;
    expect(desktopRail.getAttribute("role")).toBeNull();
    expect(desktopRail.getAttribute("aria-modal")).toBeNull();
    expect(desktopRail.getAttribute("aria-hidden")).toBe("true");
    expect(desktopRail.inert).toBe(true);
    expect(screen.queryByRole("button", { name: "rail first" })).toBeNull();
    expect(screen.queryByRole("separator", { name: "Resize navigation" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    expect(desktopRail.getAttribute("aria-hidden")).toBe("false");
    expect(desktopRail.inert).toBe(false);
    expect(screen.getByRole("button", { name: "rail first" })).toBeTruthy();
    expect(screen.getByRole("separator", { name: "Resize navigation" })).toBeTruthy();
  });

  it("restores compact Settings to the visible menu instead of the hidden rail invoker", async () => {
    render(<App />);
    const menu = screen.getByRole("button", { name: "Open navigation" });
    fireEvent.click(menu);
    const opener = screen.getByRole("button", { name: "user settings" });
    opener.focus();
    fireEvent.click(opener);

    const dialog = await screen.findByRole("dialog", { name: "User settings" });
    const close = within(dialog).getByRole("button", { name: "Close settings" });
    await waitFor(() => expect(document.activeElement).toBe(close));
    expect(document.getElementById("console-navigation")?.getAttribute("aria-hidden")).toBe("true");
    expect((document.getElementById("console-navigation") as HTMLElement).inert).toBe(true);

    fireEvent.click(close);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "User settings" })).toBeNull());
    expect(document.activeElement).toBe(menu);
  });
});

describe("command palette accessibility", () => {
  it("exposes keyboard and pointer selection while retaining input focus", async () => {
    render(<App />);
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
    expect(input.getAttribute("aria-activedescendant")).toBe(options[2].id);
    fireEvent.click(options[2]);
    expect(screen.queryByRole("dialog", { name: "command palette" })).toBeNull();
  });

  it("clears through Carbon Search and closes on Escape even with a query", async () => {
    render(<App />);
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
    expect(screen.queryByRole("dialog", { name: "command palette" })).toBeNull();
  });

  it("uses a whitespace-free active descendant for an admin label with spaces", async () => {
    render(<App />);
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
    render(
      <>
        <button type="button">outside action</button>
        <button type="button">previously inert</button>
        <App />
      </>,
    );
    const outside = screen.getByRole("button", { name: "outside action" }) as HTMLButtonElement;
    const previouslyInert = screen.getByRole("button", { name: "previously inert" }) as HTMLButtonElement;
    previouslyInert.inert = true;
    const menu = screen.getByRole("button", { name: "Open navigation" });
    fireEvent.click(menu);

    const drawer = screen.getByRole("dialog", { name: "Console navigation" });
    const first = screen.getByRole("button", { name: "rail first" });
    const last = screen.getByRole("button", { name: "rail last" });
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect((document.querySelector(".shell-topbar") as HTMLElement).inert).toBe(true);
    expect((document.querySelector(".shell-statusbar") as HTMLElement).inert).toBe(true);
    expect((screen.getByLabelText("Console workspace") as HTMLElement).inert).toBe(true);
    expect(outside.inert).toBe(true);
    expect(previouslyInert.inert).toBe(true);
    expect(drawer.getAttribute("aria-modal")).toBe("true");

    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "Escape" });

    expect(screen.queryByRole("dialog", { name: "Console navigation" })).toBeNull();
    expect(outside.inert).toBe(false);
    expect(previouslyInert.inert).toBe(true);
    expect((document.querySelector(".shell-topbar") as HTMLElement).inert).toBe(false);
    expect((document.querySelector(".shell-statusbar") as HTMLElement).inert).toBe(false);
    expect((screen.getByLabelText("Console workspace") as HTMLElement).inert).toBe(false);
    expect(document.activeElement).toBe(menu);
  });

  it("retains a deliberate non-inert backdrop close and restores the menu invoker", async () => {
    const { container } = render(<App />);
    const menu = screen.getByRole("button", { name: "Open navigation" });
    fireEvent.click(menu);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "rail first" })));
    const backdrop = container.querySelector(".shell-rail-backdrop") as HTMLButtonElement;
    expect(backdrop.inert).toBe(false);

    fireEvent.click(backdrop);
    expect(screen.queryByRole("dialog", { name: "Console navigation" })).toBeNull();
    expect(document.activeElement).toBe(menu);
  });

  it("lets a nested command dialog own Escape and Tab without closing the drawer", async () => {
    render(<App />);
    await act(async () => { await Promise.resolve(); });
    const menu = screen.getByRole("button", { name: "Open navigation" });
    fireEvent.click(menu);
    const first = screen.getByRole("button", { name: "rail first" });
    await waitFor(() => expect(document.activeElement).toBe(first));

    fireEvent.keyDown(first, { key: "k", ctrlKey: true });
    const palette = await screen.findByRole("dialog", { name: "command palette" });
    const input = within(palette).getByRole("combobox", { name: "filter commands" });
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(document.getElementById("console-navigation")).not.toBeNull();
    expect((document.querySelector(".shell-main") as HTMLElement).inert).toBe(true);

    fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
    expect(palette.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "command palette" })).toBeNull());
    expect(document.getElementById("console-navigation")).not.toBeNull();
    expect((document.querySelector(".shell-main") as HTMLElement).inert).toBe(false);
    expect((document.querySelector(".shell-topbar") as HTMLElement).inert).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(first));

    fireEvent.keyDown(first, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Console navigation" })).toBeNull();
    expect(document.activeElement).toBe(menu);
  });
});
