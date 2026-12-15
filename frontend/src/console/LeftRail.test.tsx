// @vitest-environment jsdom

import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LeftRailProps } from "./contract";
import LeftRail from "./LeftRail";

const railTestState = vi.hoisted(() => ({
  user: { id: "alice", role: "admin", team_id: null as null },
  investigations: [] as Array<{ id: string; title: string; status: string }>,
}));

vi.mock("../api/auth", () => ({
  useAuth: (selector: (state: { user: typeof railTestState.user }) => unknown) =>
    selector({ user: railTestState.user }),
}));

vi.mock("../api/hooks", () => ({
  useInvestigations: () => ({ data: railTestState.investigations, isLoading: false, isError: false }),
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
  localStorage.clear();
  railTestState.user = { id: "alice", role: "admin", team_id: null };
  railTestState.investigations = [];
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

describe("LeftRail pin persistence", () => {
  it("retains live and newly pinned work after the drawer remounts", () => {
    railTestState.investigations = [
      { id: "inv-live", title: "Live investigation", status: "running" },
      { id: "inv-pinned", title: "Pinned investigation", status: "running" },
    ];
    const props = railProps();
    const view = render(<LeftRail {...props} />);

    const pin = screen.getByRole("button", { name: /Toggle pin for Pinned investigation/ });
    fireEvent.click(pin);
    expect(pin.getAttribute("aria-pressed")).toBe("true");
    expect(JSON.parse(localStorage.getItem("aila.navigation.pins.v1.alice") ?? "null")).toEqual(["inv-pinned"]);

    railTestState.investigations = [
      { id: "inv-live", title: "Live investigation", status: "running" },
      { id: "inv-pinned", title: "Pinned investigation", status: "completed" },
    ];
    view.rerender(<LeftRail {...props} />);
    expect(screen.getByRole("button", { name: /Bind and open Pinned investigation/ })).toBeTruthy();

    view.unmount();
    render(<LeftRail {...props} />);
    expect(screen.getByRole("button", { name: /Bind and open Live investigation/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Bind and open Pinned investigation/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Toggle pin for Pinned investigation/ }).getAttribute("aria-pressed")).toBe("true");
  });

  it("loads only the current user's pins across identity changes and remounts", () => {
    localStorage.setItem("aila.navigation.pins.v1.alice", JSON.stringify(["inv-alice"]));
    localStorage.setItem("aila.navigation.pins.v1.bob", JSON.stringify(["inv-bob"]));
    railTestState.investigations = [
      { id: "inv-live", title: "Live investigation", status: "running" },
      { id: "inv-alice", title: "Alice pinned investigation", status: "completed" },
      { id: "inv-bob", title: "Bob pinned investigation", status: "completed" },
    ];
    const props = railProps();
    const view = render(<LeftRail {...props} />);
    expect(screen.getByRole("button", { name: /Bind and open Alice pinned investigation/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Bind and open Bob pinned investigation/ })).toBeNull();

    railTestState.user = { id: "bob", role: "admin", team_id: null };
    view.rerender(<LeftRail {...props} />);
    expect(screen.queryByRole("button", { name: /Bind and open Alice pinned investigation/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Bind and open Bob pinned investigation/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Bind and open Live investigation/ })).toBeTruthy();

    view.unmount();
    railTestState.user = { id: "alice", role: "admin", team_id: null };
    render(<LeftRail {...props} />);
    expect(screen.getByRole("button", { name: /Bind and open Alice pinned investigation/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Bind and open Bob pinned investigation/ })).toBeNull();
  });
});
