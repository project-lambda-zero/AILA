// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import WidgetHost, { computeRects, type WidgetViewport } from "./WidgetHost";
import type { WidgetLayout } from "./types";

const widgetLayout = vi.hoisted((): WidgetLayout => ({
  version: 1 as const,
  widgets: [{ id: "clock", kind: "clock" as const, side: "right" as const, order: 0 }],
}));

vi.mock("./useWidgetLayout", () => ({
  DEFAULT_LAYOUT: widgetLayout,
  useWidgetLayout: () => ({ data: { ...widgetLayout, widgets: [...widgetLayout.widgets] } }),
}));
vi.mock("./catalog", () => ({
  WIDGET_CATALOG: {
    clock: {
      kind: "clock",
      title: "clock",
      canFullscreen: false,
      defaultSize: { w: 220, h: 112 },
      render: () => <div>clock body<input aria-label="clock editor" /></div>,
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
  widgetLayout.widgets = [{ id: "clock", kind: "clock", side: "right", order: 0 }];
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

  it("reserves a clear pointer band when at least one widget needs the drawer", () => {
    const rects = computeRects(Array.from({ length: 7 }, (_, order) => ({
      id: `clock-${order}`,
      kind: "clock" as const,
      side: "right" as const,
      order,
    })), viewport({ width: 1280, height: 900, contentRight: 1000 }));

    expect(Object.keys(rects)).toHaveLength(6);
    expect(rects["clock-6"]).toBeUndefined();
    for (const rect of Object.values(rects)) {
      // A coarse-pointer trigger occupies the 44px band above the status gap.
      expect(rect.y + rect.h).toBeLessThanOrEqual(900 - 24 - 12 - 44);
    }
  });

  it("omits bottom entries that would cross the shell chrome or another floater", () => {
    const rects = computeRects([
      { id: "lower", kind: "clock", side: "bottom", order: 0 },
      { id: "upper", kind: "clock", side: "bottom", order: 1 },
    ], viewport({ height: 260 }));

    expect(rects.lower?.y).toBe(68);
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

describe("WidgetHost adaptive access and identity", () => {
  it("exposes every omitted widget through the narrow-layout drawer", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 500 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 700 });
    widgetLayout.widgets = [
      { id: "first", kind: "clock", side: "right", order: 0 },
      { id: "second", kind: "clock", side: "bottom", order: 1 },
    ];
    render(<WidgetHost moduleId="vr" boundId={null} adv={false} onOpenPage={vi.fn()} onUnbind={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Open widgets (2)" }));
    const drawer = screen.getByRole("dialog", { name: "Enabled widgets" });
    expect(drawer.textContent).toContain("These widgets do not fit beside the workstream");
    expect(within(drawer).getAllByRole("heading", { name: "clock" })).toHaveLength(2);
    expect(within(drawer).getAllByText("clock body")).toHaveLength(2);
  });

  it("restores the omitted trigger after rapid drawer and viewport lifecycles", async () => {
    const resize = (width: number, height: number) => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
      fireEvent(window, new Event("resize"));
    };
    const dismiss = async () => {
      fireEvent.keyDown(document, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Enabled widgets" })).toBeNull());
    };
    resize(320, 700);
    widgetLayout.widgets = Array.from({ length: 7 }, (_, order) => ({
      id: `clock-${order}`,
      kind: "clock",
      side: "right",
      order,
    }));
    render(<WidgetHost moduleId="vr" boundId={null} adv={false} onOpenPage={vi.fn()} onUnbind={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Open widgets (7)" }));
    expect(screen.getByRole("dialog", { name: "Enabled widgets" })).toBeTruthy();
    await dismiss();
    expect(screen.getByRole("button", { name: "Open widgets (7)" }).inert).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Open widgets (7)" }));
    resize(640, 320);
    await screen.findByRole("button", { name: "Open widgets (6)", hidden: true });
    resize(320, 225);
    await screen.findByRole("button", { name: "Open widgets (7)", hidden: true });
    await dismiss();
    expect(screen.getByRole("button", { name: "Open widgets (7)" }).inert).toBe(false);

    resize(1280, 900);
    const desktopTrigger = await screen.findByRole("button", { name: "Open widgets (1)" });
    await waitFor(() => {
      expect(desktopTrigger.inert).toBe(false);
      expect(desktopTrigger.closest("[inert]")).toBeNull();
    });
  });

  it("retains the same widget DOM and focus when its docking geometry changes", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
    const props = { moduleId: "vr", boundId: null, adv: false, onOpenPage: vi.fn(), onUnbind: vi.fn() };
    const view = render(<WidgetHost {...props} />);
    const editor = screen.getByRole("textbox", { name: "clock editor" });
    editor.focus();

    widgetLayout.widgets = [{ id: "clock", kind: "clock", side: "left", order: 0 }];
    view.rerender(<WidgetHost {...props} />);

    expect(screen.getByRole("textbox", { name: "clock editor" })).toBe(editor);
    expect(document.activeElement).toBe(editor);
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
