// @vitest-environment jsdom

import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ADMIN_CATS, GOD_TIER_ADMIN_ITEMS, MODULES } from "./nav";
import {
  NAVIGATION_WIDTH_DEFAULT,
  NAVIGATION_WIDTH_MAX,
  NAVIGATION_WIDTH_MIN,
  useNavigationGeometry,
} from "./useNavigationGeometry";

function GeometryFixture({ userId, compact = false }: { userId: string; compact?: boolean }) {
  const geometry = useNavigationGeometry({ userId, compact });
  return (
    <>
      <button type="button" onClick={geometry.toggleDrawer}>toggle navigation</button>
      <aside
        aria-label="Navigation fixture"
        className={geometry.railClassName}
        style={geometry.railStyle}
        data-modal={geometry.isModal}
      >
        <output data-testid="navigation-width">{geometry.width}</output>
        {geometry.isOpen && !compact ? <div data-testid="navigation-resizer" {...geometry.resizeHandleProps} /> : null}
      </aside>
    </>
  );
}

function openFixture() {
  fireEvent.click(screen.getByRole("button", { name: "toggle navigation" }));
  return screen.getByRole("separator", { name: "Resize navigation" });
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("navigation geometry defaults and persistence", () => {
  it("starts minimized on desktop with the default width and accessible resize bounds", () => {
    const { result } = renderHook(() => useNavigationGeometry({ userId: "alice", compact: false }));

    expect(result.current.minimized).toBe(true);
    expect(result.current.isOpen).toBe(false);
    expect(result.current.isModal).toBe(false);
    expect(result.current.width).toBe(NAVIGATION_WIDTH_DEFAULT);
    expect(result.current.railClassName).toContain("shell-rail");
    expect(result.current.railClassName).toContain("navigation-drawer");
    expect(result.current.railClassName).not.toContain("is-open");
    expect(result.current.railStyle["--navigation-drawer-width"]).toBe("320px");
    expect(result.current.resizeHandleProps["aria-valuemin"]).toBe(NAVIGATION_WIDTH_MIN);
    expect(result.current.resizeHandleProps["aria-valuemax"]).toBe(NAVIGATION_WIDTH_MAX);
  });

  it("persists minimized state and width per user across remounts and identity switches", () => {
    const view = render(<GeometryFixture userId="alice" />);
    const separator = openFixture();
    fireEvent.keyDown(separator, { key: "End" });
    expect(separator.getAttribute("aria-valuenow")).toBe("480");

    view.rerender(<GeometryFixture userId="bob" />);
    expect(screen.queryByRole("separator")).toBeNull();
    expect(screen.getByTestId("navigation-width").textContent).toBe("320");

    fireEvent.click(screen.getByRole("button", { name: "toggle navigation" }));
    const bobSeparator = screen.getByRole("separator", { name: "Resize navigation" });
    fireEvent.keyDown(bobSeparator, { key: "Home" });

    view.rerender(<GeometryFixture userId="alice" />);
    expect(screen.getByRole("separator", { name: "Resize navigation" }).getAttribute("aria-valuenow")).toBe("480");
    view.unmount();

    const restored = render(<GeometryFixture userId="alice" />);
    expect(screen.getByRole("separator", { name: "Resize navigation" }).getAttribute("aria-valuenow")).toBe("480");
    restored.rerender(<GeometryFixture userId="bob" />);
    expect(screen.getByRole("separator", { name: "Resize navigation" }).getAttribute("aria-valuenow")).toBe("240");
  });

  it("ignores malformed persisted values and restores safe defaults", () => {
    window.localStorage.setItem("aila.navigation.geometry.v1.alice", JSON.stringify({ width: -500, minimized: "no" }));
    const { result } = renderHook(() => useNavigationGeometry({ userId: "alice", compact: false }));
    expect(result.current.width).toBe(NAVIGATION_WIDTH_MIN);
    expect(result.current.minimized).toBe(true);

    window.localStorage.setItem("aila.navigation.geometry.v1.bob", "not-json");
    const invalid = renderHook(() => useNavigationGeometry({ userId: "bob", compact: false }));
    expect(invalid.result.current.width).toBe(NAVIGATION_WIDTH_DEFAULT);
    expect(invalid.result.current.minimized).toBe(true);
  });

  it("keeps compact navigation as an initially closed ephemeral modal", () => {
    const view = render(<GeometryFixture userId="alice" />);
    openFixture();
    expect(screen.getByRole("separator")).toBeTruthy();

    view.rerender(<GeometryFixture userId="alice" compact />);
    expect(screen.queryByRole("separator")).toBeNull();
    expect(screen.getByRole("complementary", { name: "Navigation fixture" }).getAttribute("data-modal")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "toggle navigation" }));
    expect(screen.getByRole("complementary", { name: "Navigation fixture" }).getAttribute("data-modal")).toBe("true");
    expect(screen.queryByRole("separator")).toBeNull();

    view.rerender(<GeometryFixture userId="alice" />);
    expect(screen.getByRole("separator", { name: "Resize navigation" }).getAttribute("aria-valuenow")).toBe("320");
    expect(screen.getByRole("complementary", { name: "Navigation fixture" }).getAttribute("data-modal")).toBe("false");
  });
});

describe("navigation resizing", () => {
  it("drag-resizes between bounds and stops tracking after pointer release", () => {
    render(<GeometryFixture userId="alice" />);
    const separator = openFixture();

    fireEvent.pointerDown(separator, { button: 0, isPrimary: true, pointerId: 7, clientX: 320 });
    fireEvent.pointerMove(separator, { pointerId: 7, clientX: 360 });
    expect(separator.getAttribute("aria-valuenow")).toBe("360");

    fireEvent.pointerMove(separator, { pointerId: 7, clientX: -1000 });
    expect(separator.getAttribute("aria-valuenow")).toBe(String(NAVIGATION_WIDTH_MIN));
    fireEvent.pointerUp(separator, { pointerId: 7 });
    fireEvent.pointerMove(separator, { pointerId: 7, clientX: 1000 });
    expect(separator.getAttribute("aria-valuenow")).toBe(String(NAVIGATION_WIDTH_MIN));

    fireEvent.pointerDown(separator, { button: 0, isPrimary: true, pointerId: 8, clientX: 240 });
    fireEvent.pointerMove(separator, { pointerId: 8, clientX: 2000 });
    expect(separator.getAttribute("aria-valuenow")).toBe(String(NAVIGATION_WIDTH_MAX));
    fireEvent.pointerCancel(separator, { pointerId: 8 });
  });

  it("supports Arrow, Home, and End resizing with equivalent bounds", () => {
    render(<GeometryFixture userId="alice" />);
    const separator = openFixture();

    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(separator.getAttribute("aria-valuenow")).toBe("336");
    fireEvent.keyDown(separator, { key: "ArrowLeft" });
    expect(separator.getAttribute("aria-valuenow")).toBe("320");
    fireEvent.keyDown(separator, { key: "Home" });
    expect(separator.getAttribute("aria-valuenow")).toBe(String(NAVIGATION_WIDTH_MIN));
    fireEvent.keyDown(separator, { key: "ArrowLeft" });
    expect(separator.getAttribute("aria-valuenow")).toBe(String(NAVIGATION_WIDTH_MIN));
    fireEvent.keyDown(separator, { key: "End" });
    expect(separator.getAttribute("aria-valuenow")).toBe(String(NAVIGATION_WIDTH_MAX));
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(separator.getAttribute("aria-valuenow")).toBe(String(NAVIGATION_WIDTH_MAX));
  });
});

describe("complete current navigation", () => {
  it("preserves every module page, admin entry, and role-gated item without generic buckets", () => {
    expect(MODULES).toEqual([
      {
        id: "vr",
        label: "vulnerability research",
        noun: "investigations",
        pages: ["workspaces", "targets", "investigations", "cves", "findings", "patterns", "disclosures", "fuzz campaigns"].map((label) => ({ id: label.replace(/\s+/g, "-"), label, href: null })),
      },
      {
        id: "vulnerability",
        label: "vulnerability mgmt",
        noun: "advisories",
        pages: [
          { id: "launch-scan", label: "launch scan", href: "Vulnerability.dc.html#scan" },
          { id: "findings", label: "findings", href: "Vulnerability.dc.html#findings" },
          { id: "cves", label: "cves", href: "Vulnerability.dc.html#cves" },
          { id: "reports", label: "reports", href: null },
          { id: "network-radar", label: "network radar", href: "Vulnerability.dc.html#radar" },
          { id: "network-topology", label: "network topology", href: "Vulnerability.dc.html#topology" },
          { id: "data-visualization", label: "data visualization", href: "Vulnerability.dc.html#viz" },
        ],
      },
      { id: "forensics", label: "dfir", noun: "cases", pages: [{ id: "projects", label: "projects", href: null }] },
      {
        id: "pentest",
        label: "Agent Endpoint Tests",
        noun: "endpoint tests",
        pages: [
          { id: "assessments", label: "Agent Endpoint Tests", href: null },
          { id: "campaigns", label: "campaigns", href: null },
          { id: "live-settings", label: "live settings", href: null },
        ],
      },
      {
        id: "malware",
        label: "malware analysis",
        noun: "investigations",
        pages: [
          ...["workspaces", "targets", "projects", "investigations"].map((label) => ({ id: label, label, href: null, group: "analyze" })),
          { id: "observations", label: "observations", href: null, group: "evidence" },
          ...["findings", "patterns", "families", "playbooks"].map((label) => ({ id: label, label, href: null, group: "knowledge" })),
          { id: "health", label: "health", href: null, group: "module admin" },
        ],
      },
    ]);
    expect(ADMIN_CATS).toEqual([
      { cat: "access", items: ["users", "teams", "teams cross-view", "cross-team heatmap", "api keys", "oidc providers"] },
      { cat: "operations", items: ["ops war room", "lifecycle", "eval benchmarks", "eval suites", "reconcile", "task queue", "queue depth", "dead letter", "health", "automation", "automation actions", "workflows", "scheduled reports", "mcp instances", "mcp servers", "mcp call log", "eval calibrators", "calibration proposals"] },
      { cat: "platform", items: ["dashboard", "global search", "systems", "sessions", "specialist agents", "persona routing", "prompts", "prompt aliases", "platform corpus", "knowledge", "sandbox", "widget layout", "onboarding"] },
      { cat: "cost & reporting", items: ["cost"] },
      { cat: "data & config", items: ["config", "tools", "finding states"] },
      { cat: "audit", items: ["audit logs", "audit seals", "llm log"] },
    ]);
    expect(GOD_TIER_ADMIN_ITEMS).toEqual(["ops war room", "task queue", "queue depth", "dead letter", "reconcile", "cross-team heatmap"]);

    const labels = [...MODULES.flatMap((module) => module.pages.map((page) => page.label)), ...ADMIN_CATS.flatMap((group) => group.items)];
    expect(labels.some((label) => /^(library|wizards)$/i.test(label))).toBe(false);
  });
});
