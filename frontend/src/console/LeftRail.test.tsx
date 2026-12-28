// @vitest-environment jsdom

import { readFileSync } from "node:fs";

import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LeftRailComponentProps } from "./LeftRail";
import LeftRail from "./LeftRail";
import { createWorkstream } from "./workstreams/model";

const PRESENTATION_CSS = [
  "src/styles/globals.css",
  "src/styles/workstream-shell.css",
  "src/console/workstreams/WorkstreamChat.css",
  "src/console/workstreams/WorkstreamTabs.css",
  "src/console/ChatConsole.css",
].map((path) => readFileSync(path, "utf8")).join("\n");

vi.mock("../api/auth", () => ({
  useAuth: (selector: (state: { user: { role: string; team_id: null } }) => unknown) =>
    selector({ user: { role: "admin", team_id: null } }),
}));

vi.mock("../api/hooks", () => ({
  useInvestigations: () => ({ data: [], isLoading: false, isError: false }),
}));

vi.mock("../api/malwareHooks", () => ({
  useMalwareInvestigations: () => ({ data: [], isLoading: false, isError: false }),
}));

vi.mock("../api/forensicsRail", () => ({
  useForensicsProjects: () => ({ data: [], isLoading: false, isError: false }),
}));

function railProps(overrides: Partial<LeftRailComponentProps> = {}): LeftRailComponentProps {
  return {
    moduleId: "vr",
    activeRegistryKey: null,
    onSelectModule: vi.fn(),
    bound: null,
    onBind: vi.fn(),
    pagesOpen: true,
    onTogglePages: vi.fn(),
    adminOpen: false,
    onToggleAdmin: vi.fn(),
    onOpenIntake: vi.fn(),
    onOpenSettings: vi.fn(),
    onOpenPage: vi.fn(),
    workstreams: [],
    activeWorkstreamId: null,
    onRestorePage: vi.fn(),
    ...overrides,
  };
}

function AdminRailHarness() {
  const [adminOpen, setAdminOpen] = useState(false);
  return (
    <LeftRail
      {...railProps({
        adminOpen,
        onToggleAdmin: () => setAdminOpen((current) => !current),
      })}
    />
  );
}

afterEach(() => {
  cleanup();
});

describe("LeftRail active registry page", () => {
  it("marks the matching module page and opens it through the existing callback", () => {
    const props = railProps({ activeRegistryKey: "vr:targets" });
    render(<LeftRail {...props} />);

    const active = screen.getByRole("button", { name: "targets" });
    expect(active.getAttribute("aria-current")).toBe("page");

    const inactive = screen.getByRole("button", { name: "workspaces" });
    expect(inactive.getAttribute("aria-current")).toBeNull();

    fireEvent.click(active);
    expect(props.onOpenPage).toHaveBeenCalledWith("vr", "targets", "targets");
  });

  it("keeps the active module, page, and admin category visible when accordions start closed", () => {
    const pageView = render(<LeftRail {...railProps({ activeRegistryKey: "vr:targets", pagesOpen: false })} />);

    expect(screen.getByRole("button", { name: "pages" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "targets" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: "vulnerability research" }).getAttribute("aria-current")).toBe("page");

    pageView.unmount();
    render(<LeftRail {...railProps({ activeRegistryKey: "admin:systems", adminOpen: false })} />);
    expect(screen.getByRole("button", { name: "admin settings" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "platform" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "systems" }).getAttribute("aria-current")).toBe("page");
  });
});

describe("LeftRail live pages", () => {
  it("lists retained pages with their context and restores the owning workstream", async () => {
    const user = userEvent.setup();
    const retained = {
      ...createWorkstream("ws-vr", "vr", "Heap review", "2026-12-25T10:00:00.000Z"),
      page: {
        id: "ws-vr:page",
        title: "vr · targets",
        moduleId: "vr",
        registryKey: "vr:targets",
        section: "targets",
        investigationId: null,
        windowKind: "page" as const,
        fullscreen: false,
      },
    };
    const other = createWorkstream("ws-malware", "malware", "Sample triage", "2026-12-25T10:01:00.000Z");
    const props = railProps({ workstreams: [retained, other], activeWorkstreamId: other.id });
    render(<LeftRail {...props} />);

    const disclosure = screen.getByRole("button", { name: "Open pages" });
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    disclosure.focus();
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("list", { name: "Open pages" })).toBeNull();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("list", { name: "Open pages" })).toBeTruthy();

    const openPage = screen.getByRole("button", { name: "vulnerability research / Heap review / vr · targets" });
    expect(openPage.getAttribute("aria-current")).toBeNull();
    expect(screen.getByRole("list", { name: "Open pages" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "workspaces" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "targets" })).toBeTruthy();

    fireEvent.click(openPage);
    expect(props.onRestorePage).toHaveBeenCalledWith("ws-vr");
    expect(props.onOpenPage).not.toHaveBeenCalled();
  });

  it("keeps the focused retained page in a top-level switcher and scrolls it into view", () => {
    const scrollIntoView = vi.fn();
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scrollIntoView });
    try {
      const current = {
        ...createWorkstream("ws-vr", "vr", "Heap review", "2026-12-25T10:00:00.000Z"),
        activeSurface: "page" as const,
        page: {
          id: "ws-vr:page",
          title: "vr · targets",
          moduleId: "vr",
          registryKey: "vr:targets",
          section: "targets",
          investigationId: null,
          windowKind: "page" as const,
          fullscreen: false,
        },
      };
      render(<LeftRail {...railProps({ workstreams: [current], activeWorkstreamId: current.id, activeRegistryKey: "vr:targets" })} />);

      const openPage = screen.getByRole("button", { name: "vulnerability research / Heap review / vr · targets" });
      expect(openPage.getAttribute("aria-current")).toBe("page");
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });

      const switcher = screen.getByRole("region", { name: "Open pages switcher" });
      const catalog = screen.getByRole("region", { name: "Module pages" });
      expect(within(switcher).getByRole("list", { name: "Open pages" })).toBeTruthy();
      expect(within(catalog).queryByRole("list", { name: "Open pages" })).toBeNull();
      expect(within(catalog).getByRole("button", { name: "targets" })).toBeTruthy();
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  });
});

describe("LeftRail administration menus", () => {
  it("keeps accordion expansion synchronized and resets categories when admin closes", () => {
    render(<AdminRailHarness />);
    const adminToggle = screen.getByRole("button", { name: "admin settings" });
    expect(adminToggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "platform" })).toBeNull();

    fireEvent.click(adminToggle);
    expect(adminToggle.getAttribute("aria-expanded")).toBe("true");
    const platformToggle = screen.getByRole("button", { name: "platform" });
    expect(platformToggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "systems" })).toBeNull();

    fireEvent.click(platformToggle);
    expect(platformToggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "systems" })).toBeTruthy();
    expect(adminToggle.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(adminToggle);
    expect(adminToggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "platform" })).toBeNull();

    fireEvent.click(adminToggle);
    const reopenedPlatform = screen.getByRole("button", { name: "platform" });
    expect(reopenedPlatform.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "systems" })).toBeNull();
    expect(screen.getByRole("button", { name: "user settings" })).toBeTruthy();
  });

  it("opens an admin page without collapsing either accordion", () => {
    const props = railProps({ adminOpen: true });
    render(<LeftRail {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "platform" }));
    fireEvent.click(screen.getByRole("button", { name: "systems" }));

    expect(props.onOpenPage).toHaveBeenCalledWith("admin", "systems", "systems");
    expect(screen.getByRole("button", { name: "admin settings" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "platform" }).getAttribute("aria-expanded")).toBe("true");
  });
});

describe("LeftRail canonical module labels", () => {
  it("renders MODULES labels while preserving stable route ids", () => {
    const props = railProps();
    render(<LeftRail {...props} />);

    const vr = screen.getByRole("button", { name: "vulnerability research" });
    const pentest = screen.getByRole("button", { name: "Agent Endpoint Tests" });
    expect(screen.queryByRole("button", { name: "vr" })).toBeNull();
    expect(screen.queryByRole("button", { name: "pentest" })).toBeNull();

    fireEvent.click(vr);
    expect(props.onSelectModule).toHaveBeenCalledWith("vr");
    fireEvent.click(pentest);
    expect(props.onSelectModule).toHaveBeenCalledWith("pentest");
  });
});

describe("shell presentation token cascade", () => {
  it("uses theme colors, shared fonts, and 12px micro labels", () => {
    const style = document.createElement("style");
    style.textContent = PRESENTATION_CSS;
    document.head.append(style);
    const previousTheme = document.documentElement.getAttribute("data-theme");
    document.documentElement.setAttribute("data-theme", "frutiger-aero");

    try {
      render(
        <>
          <span
            data-testid="text-token"
            style={{ color: "var(--foreground)", backgroundColor: "var(--card)", fontFamily: "var(--font-sans)" }}
          />
          <span data-testid="mono-token" style={{ fontFamily: "var(--font-mono)" }} />
          <span data-testid="micro-token" style={{ fontSize: "var(--micro-label-font-size)" }} />
          <div className="workstream-chat" data-testid="chat-surface">
            <span className="workstream-chat__payload">hypothesis_update</span>
            <span className="workstream-chat__operation-progress">64%</span>
          </div>
          <div className="chat-console">
            <span className="workstream-chat__operation-stages">Discovery complete</span>
          </div>
        </>,
      );

      const textToken = window.getComputedStyle(screen.getByTestId("text-token"));
      expect(textToken.color).toBe("rgb(16, 48, 58)");
      const chatStyle = window.getComputedStyle(screen.getByTestId("chat-surface"));
      expect(chatStyle.color).toBe(textToken.color);
      expect(chatStyle.fontFamily).toBe(textToken.fontFamily);
      expect(window.getComputedStyle(screen.getByText("64%")).fontFamily)
        .toBe(window.getComputedStyle(screen.getByTestId("mono-token")).fontFamily);

      const microSize = window.getComputedStyle(screen.getByTestId("micro-token")).fontSize;
      expect(microSize).toBe("12px");
      expect(window.getComputedStyle(screen.getByText("hypothesis_update")).fontSize).toBe(microSize);
      expect(window.getComputedStyle(screen.getByText("Discovery complete")).fontSize).toBe(microSize);
    } finally {
      style.remove();
      if (previousTheme === null) document.documentElement.removeAttribute("data-theme");
      else document.documentElement.setAttribute("data-theme", previousTheme);
    }
  });
});

describe("LeftRail settings accessibility", () => {
  it("renders a currentColor icon and opens settings", () => {
    const props = railProps();
    render(<LeftRail {...props} />);

    const button = screen.getByRole("button", { name: "user settings" });
    const icon = button.querySelector("svg.rail-settings-icon");
    expect(icon).toHaveAttribute("stroke", "currentColor");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon?.querySelector("circle")).toHaveAttribute("r", "3");
    expect(icon?.querySelector("path")).toBeInTheDocument();

    fireEvent.click(button);
    expect(props.onOpenSettings).toHaveBeenCalledTimes(1);
  });
});
