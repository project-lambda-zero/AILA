// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import WidgetHost, { computeRects } from "./WidgetHost";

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

describe("WidgetHost floater geometry", () => {
  it("omits stacked entries that do not fit instead of clamping them together", () => {
    const rects = computeRects([
      { id: "first", kind: "clock", side: "right", order: 0 },
      { id: "second", kind: "clock", side: "right", order: 1 },
    ], 1440, 260, 0);

    expect(rects.first).toEqual({ x: 1208, y: 40, w: 220, h: 112 });
    expect(rects.second).toBeUndefined();
  });

  it("omits bottom entries that would cross the menu bar or another floater", () => {
    const rects = computeRects([
      { id: "lower", kind: "clock", side: "bottom", order: 0 },
      { id: "upper", kind: "clock", side: "bottom", order: 1 },
    ], 1440, 260, 0);

    expect(rects.lower?.y).toBe(118);
    expect(rects.upper).toBeUndefined();
  });

  it("reflows right, top, and bottom entries around shared occupied space", () => {
    const rects = computeRects([
      { id: "right", kind: "clock", side: "right", order: 0 },
      { id: "top", kind: "clock", side: "top", order: 1 },
      { id: "bottom", kind: "clock", side: "bottom", order: 2 },
    ], 1440, 500, 0);

    expect(rects.right?.y).toBe(40);
    expect(rects.top?.y).toBe(162);
    expect(rects.bottom?.y).toBe(358);
    for (const rect of Object.values(rects)) {
      expect(rect.x).toBeGreaterThanOrEqual(1142); // chat right edge + gap
    }
    expect(rects.right!.y + rects.right!.h).toBeLessThanOrEqual(rects.top!.y);
    expect(rects.top!.y + rects.top!.h).toBeLessThanOrEqual(rects.bottom!.y);
  });

  it("skips every docking side when the rail leaves no usable gap beside chat", () => {
    const rects = computeRects([
      { id: "left", kind: "clock", side: "left", order: 0 },
      { id: "right", kind: "clock", side: "right", order: 0 },
      { id: "top", kind: "clock", side: "top", order: 0 },
      { id: "bottom", kind: "clock", side: "bottom", order: 0 },
    ], 1280, 900, 216);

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
