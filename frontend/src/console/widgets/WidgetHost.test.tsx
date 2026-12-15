// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import WidgetHost, { computeRects, type WidgetViewport } from "./WidgetHost";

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
      render: () => <div>clock body</div>,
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

afterEach(() => cleanup());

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
  it("uses operational typography and control-token targets for restore and close", () => {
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

    const restore = screen.getByRole("button", { name: "restore clock" }) as HTMLButtonElement;
    const close = screen.getByRole("button", { name: "close clock" }) as HTMLButtonElement;
    expect(restore.parentElement?.parentElement?.style.top).toBe(
      "calc(var(--aila-chrome-height, 48px) + var(--space-2))",
    );
    for (const button of [restore, close]) {
      expect(Number.parseFloat(button.style.fontSize)).toBeGreaterThanOrEqual(13);
      expect(button.style.minHeight).toBe("var(--control-h)");
      expect(button.style.minWidth).toBe("var(--control-h)");
    }

    fireEvent.click(restore);
    expect(screen.queryByRole("button", { name: "restore clock" })).toBeNull();
    expect(screen.getByText("clock body")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "minimize fixture" }));
    fireEvent.click(screen.getByRole("button", { name: "close clock" }));
    expect(screen.queryByRole("button", { name: "close clock" })).toBeNull();
    expect(screen.queryByText("clock body")).toBeNull();
  });
});
