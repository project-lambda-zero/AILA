// @vitest-environment jsdom

import { readFileSync } from "node:fs";

import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LeftRailProps } from "./contract";
import LeftRail from "./LeftRail";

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

function railProps(overrides: Partial<LeftRailProps> = {}): LeftRailProps {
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
    expect(active.classList.contains("is-active")).toBe(true);
    expect(active.getAttribute("aria-current")).toBe("page");

    const inactive = screen.getByRole("button", { name: "workspaces" });
    expect(inactive.classList.contains("is-active")).toBe(false);
    expect(inactive.getAttribute("aria-current")).toBeNull();

    fireEvent.click(active);
    expect(props.onOpenPage).toHaveBeenCalledWith("vr", "targets", "targets");
  });

  it("marks the matching admin page after its category is expanded", () => {
    render(<LeftRail {...railProps({ activeRegistryKey: "admin:systems", adminOpen: true })} />);

    fireEvent.click(screen.getByRole("button", { name: "platform" }));
    const active = screen.getByRole("button", { name: "systems" });
    expect(active.classList.contains("is-active")).toBe(true);
    expect(active.getAttribute("aria-current")).toBe("page");

    const inactive = screen.getByRole("button", { name: "dashboard" });
    expect(inactive.classList.contains("is-active")).toBe(false);
    expect(inactive.getAttribute("aria-current")).toBeNull();
  });
});

describe("LeftRail administration menus", () => {
  it("keeps Carbon expansion state synchronized and resets categories when admin closes", () => {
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

  it("opens an admin page without collapsing either Carbon menu", () => {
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
            style={{ color: "var(--text-primary)", backgroundColor: "var(--surface-card)", fontFamily: "var(--font-sans)" }}
          />
          <span data-testid="mono-token" style={{ fontFamily: "var(--font-mono)" }} />
          <span data-testid="micro-token" style={{ fontSize: "var(--micro-label-font-size)" }} />
          <div className="workstream-chat" data-testid="chat-surface">
            <button type="button" className="workstream-chat__xray">Open X-Ray</button>
            <span className="workstream-chat__ai-badge">AI</span>
            <span className="workstream-chat__operation-progress">64%</span>
          </div>
          <form className="workstream-tabs__rename">
            <input aria-label="Workstream name" />
          </form>
          <div className="chat-console">
            <span className="operation-field__hint">JSON value</span>
          </div>
        </>,
      );

      const textToken = window.getComputedStyle(screen.getByTestId("text-token"));
      expect(textToken.color).toBe("rgb(16, 48, 58)");
      const chatStyle = window.getComputedStyle(screen.getByTestId("chat-surface"));
      expect(chatStyle.color).toBe(textToken.color);
      expect(chatStyle.fontFamily).toBe(textToken.fontFamily);
      expect(window.getComputedStyle(screen.getByRole("button", { name: "Open X-Ray" })).backgroundColor)
        .toBe(textToken.backgroundColor);
      expect(window.getComputedStyle(screen.getByRole("textbox", { name: "Workstream name" })).backgroundColor)
        .toBe(textToken.backgroundColor);
      expect(window.getComputedStyle(screen.getByText("64%")).fontFamily)
        .toBe(window.getComputedStyle(screen.getByTestId("mono-token")).fontFamily);

      const microSize = window.getComputedStyle(screen.getByTestId("micro-token")).fontSize;
      expect(microSize).toBe("12px");
      expect(window.getComputedStyle(screen.getByText("AI")).fontSize).toBe(microSize);
      expect(window.getComputedStyle(screen.getByText("JSON value")).fontSize).toBe(microSize);
    } finally {
      style.remove();
      if (previousTheme === null) document.documentElement.removeAttribute("data-theme");
      else document.documentElement.setAttribute("data-theme", previousTheme);
    }
  });
});
