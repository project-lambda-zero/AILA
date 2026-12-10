// @vitest-environment jsdom

import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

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
