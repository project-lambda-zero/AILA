// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LeftRailProps } from "./contract";
import LeftRail from "./LeftRail";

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

const sharedCss = readFileSync("src/styles/globals.css", "utf8");
let railStyle: HTMLStyleElement;

beforeEach(() => {
  railStyle = document.createElement("style");
  railStyle.textContent = sharedCss;
  document.head.append(railStyle);
});

afterEach(() => {
  cleanup();
  railStyle.remove();
});

describe("LeftRail active registry page", () => {
  it("marks the matching module page visually and programmatically", () => {
    render(<LeftRail {...railProps({ activeRegistryKey: "vr:targets" })} />);

    const active = screen.getByRole("button", { name: "targets" });
    expect(active.classList.contains("is-active")).toBe(true);
    expect(active.getAttribute("aria-current")).toBe("page");

    const inactive = screen.getByRole("button", { name: "workspaces" });
    expect(inactive.classList.contains("is-active")).toBe(false);
    expect(inactive.getAttribute("aria-current")).toBeNull();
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

describe("LeftRail collapsed admin lists", () => {
  it("uses the real cascade to remove every collapsed item list from the category flow", () => {
    render(<AdminRailHarness />);
    const adminList = document.getElementById("rail-admin-pages") as HTMLElement;
    expect(adminList.hidden).toBe(true);
    expect(window.getComputedStyle(adminList).display).toBe("none");

    const adminToggle = screen.getByRole("button", { name: "admin settings" });
    fireEvent.click(adminToggle);
    expect(adminList.hidden).toBe(false);
    expect(window.getComputedStyle(adminList).display).toBe("flex");

    const footer = adminList.parentElement as HTMLElement;
    const userSettings = screen.getByRole("button", { name: "user settings" });
    expect(window.getComputedStyle(footer).flexShrink).toBe("1");
    expect(window.getComputedStyle(adminList).minHeight).toBe("0px");
    expect(window.getComputedStyle(adminList).maxHeight).toBe("170px");
    expect(window.getComputedStyle(adminList).overflow).toBe("auto");
    expect(userSettings.previousElementSibling).toBe(adminList);
    expect(adminList.contains(userSettings)).toBe(false);
    expect(window.getComputedStyle(adminToggle).flexShrink).toBe("0");
    expect(window.getComputedStyle(userSettings).flexShrink).toBe("0");

    const platformToggle = screen.getByRole("button", { name: "platform" });
    const platformList = platformToggle.nextElementSibling as HTMLElement;
    const laterToggle = screen.getByRole("button", { name: "cost & reporting" });
    const laterList = laterToggle.nextElementSibling as HTMLElement;
    const auditToggle = screen.getByRole("button", { name: "audit" });
    const auditList = auditToggle.nextElementSibling as HTMLElement;
    for (const collapsed of [platformList, laterList, auditList]) {
      expect(collapsed.hidden).toBe(true);
      expect(window.getComputedStyle(collapsed).display).toBe("none");
    }

    fireEvent.click(platformToggle);
    expect(platformList.hidden).toBe(false);
    expect(window.getComputedStyle(platformList).display).toBe("flex");
    expect(window.getComputedStyle(platformList).flexShrink).toBe("0");
    expect(screen.getByRole("button", { name: "systems" })).toBeTruthy();
    expect(laterToggle.previousElementSibling).toBe(platformList);
    expect(platformList.contains(laterToggle)).toBe(false);
    expect(window.getComputedStyle(laterToggle).display).toBe("flex");
    for (const collapsed of [laterList, auditList]) {
      expect(collapsed.hidden).toBe(true);
      expect(window.getComputedStyle(collapsed).display).toBe("none");
    }

    fireEvent.click(platformToggle);
    expect(platformList.hidden).toBe(true);
    expect(window.getComputedStyle(platformList).display).toBe("none");
  });
});
