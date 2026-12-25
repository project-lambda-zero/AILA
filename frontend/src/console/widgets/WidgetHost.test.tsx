// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import WidgetHost, { computeRects, type WidgetViewport } from "./WidgetHost";

const widgetBehavior = vi.hoisted(() => ({ throwOnRender: false }));

const widgetLayout = vi.hoisted(() => ({
  version: 1 as const,
  widgets: [{ id: "clock", kind: "clock" as const, side: "right" as const, order: 0 }],
}));

vi.mock("./useWidgetLayout", () => ({
  DEFAULT_LAYOUT: widgetLayout,
  useWidgetLayout: () => ({ data: widgetLayout }),
}));
vi.mock("./catalog", () => ({
  WIDGET_CATALOG: {
    clock: {
      kind: "clock",
      title: "clock",
      canFullscreen: false,
      defaultSize: { w: 220, h: 112 },
      render: () => {
        if (widgetBehavior.throwOnRender) throw new TypeError("widget fixture failed");
        return <div>clock body</div>;
      },
    },
  },
}));
vi.mock("../window", () => ({
  ConsoleWindow: ({ children, onMinimize }: { children: ReactNode; onMinimize: () => void }) => (
    <div>
      <button type="button" onClick={onMinimize}>minimize fixture</button>
      {children}
    </div>
  ),
}));

afterEach(() => {
  cleanup();
  widgetBehavior.throwOnRender = false;
  vi.restoreAllMocks();
});

function viewport(overrides: Partial<WidgetViewport> = {}): WidgetViewport {
  return {
    width: 1440,
    height: 500,
    navWidth: 0,
    chromeHeight: 48,
    statusHeight: 24,
    contentLeft: 300,
    contentRight: 1100,
    ...overrides,
  };
}

describe("WidgetHost floater geometry", () => {
  it("omits stacked entries that do not fit instead of clamping them together", () => {
    const rects = computeRects([
      { id: "first", kind: "clock", side: "right", order: 0 },
      { id: "second", kind: "clock", side: "right", order: 1 },
    ], viewport({ height: 260 }));

    expect(rects.first).toEqual({ x: 1208, y: 60, w: 220, h: 112 });
    expect(rects.second).toBeUndefined();
  });

  it("omits bottom entries that would cross the shell chrome or another floater", () => {
    const rects = computeRects([
      { id: "lower", kind: "clock", side: "bottom", order: 0 },
      { id: "upper", kind: "clock", side: "bottom", order: 1 },
    ], viewport({ height: 260 }));

    expect(rects.lower?.y).toBe(112);
    expect(rects.upper).toBeUndefined();
  });

  it("reflows right, top, and bottom entries around shared occupied space", () => {
    const rects = computeRects([
      { id: "right", kind: "clock", side: "right", order: 0 },
      { id: "top", kind: "clock", side: "top", order: 1 },
      { id: "bottom", kind: "clock", side: "bottom", order: 2 },
    ], viewport());

    expect(rects.right?.y).toBe(60);
    expect(rects.top?.y).toBe(182);
    expect(rects.bottom?.y).toBe(352);
    for (const rect of Object.values(rects)) {
      expect(rect.x).toBeGreaterThanOrEqual(1112);
    }
    expect(rects.right!.y + rects.right!.h).toBeLessThanOrEqual(rects.top!.y);
    expect(rects.top!.y + rects.top!.h).toBeLessThanOrEqual(rects.bottom!.y);
  });

  it("uses measured navigation and chrome offsets on both docking sides", () => {
    const rects = computeRects([
      { id: "left", kind: "clock", side: "left", order: 0 },
      { id: "right", kind: "clock", side: "right", order: 0 },
    ], viewport({
      width: 1600,
      height: 700,
      navWidth: 184,
      chromeHeight: 64,
      statusHeight: 0,
      contentLeft: 480,
      contentRight: 1240,
    }));

    expect(rects.left).toEqual({ x: 196, y: 76, w: 220, h: 112 });
    expect(rects.right).toEqual({ x: 1368, y: 76, w: 220, h: 112 });
  });

  it("prefers measured workspace bounds when shell variables are unavailable", () => {
    const rects = computeRects([
      { id: "left", kind: "clock", side: "left", order: 0 },
    ], viewport({
      navWidth: 0,
      workspaceLeft: 232,
      workspaceRight: 1440,
      contentLeft: 600,
      contentRight: 1100,
    }));

    expect(rects.left?.x).toBe(244);
  });

  it("skips docking when the measured surface leaves no usable side gap", () => {
    const rects = computeRects([
      { id: "left", kind: "clock", side: "left", order: 0 },
      { id: "right", kind: "clock", side: "right", order: 0 },
      { id: "top", kind: "clock", side: "top", order: 0 },
      { id: "bottom", kind: "clock", side: "bottom", order: 0 },
    ], viewport({
      width: 1280,
      height: 900,
      navWidth: 240,
      contentLeft: 360,
      contentRight: 1200,
    }));

    expect(rects).toEqual({});
  });
});

describe("WidgetHost minimized chip controls", () => {
  it("restores and closes minimized widgets through accessible controls", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
    render(
      <WidgetHost
        moduleId="vr"
        boundId={null}
        adv={false}
        onOpenPage={vi.fn()}
        onUnbind={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "minimize fixture" }));

    const restore = screen.getByRole("button", { name: "restore clock" });
    const close = screen.getByRole("button", { name: "close clock" });
    expect(restore).toBeTruthy();
    expect(close).toBeTruthy();

    fireEvent.click(restore);
    expect(screen.queryByRole("button", { name: "restore clock" })).toBeNull();
    expect(screen.getByText("clock body")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "minimize fixture" }));
    fireEvent.click(screen.getByRole("button", { name: "close clock" }));
    expect(screen.queryByRole("button", { name: "close clock" })).toBeNull();
    expect(screen.queryByText("clock body")).toBeNull();
  });
});

describe("WidgetHost render containment", () => {
  it("keeps the shell mounted, names the failed widget, and retries it", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    widgetBehavior.throwOnRender = true;
    const { container } = render(
      <WidgetHost
        moduleId="vr"
        boundId={null}
        adv={false}
        onOpenPage={vi.fn()}
        onUnbind={vi.fn()}
      />,
    );

    expect(container.hasChildNodes()).toBe(true);
    expect(screen.getByRole("button", { name: "minimize fixture" })).toBeTruthy();
    expect(screen.getByText("clock widget failed to render")).toBeTruthy();
    expect(screen.queryByText("widget fixture failed")).toBeNull();

    widgetBehavior.throwOnRender = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByText("clock body")).toBeTruthy();
    expect(screen.queryByText("clock widget failed to render")).toBeNull();
  });
});
