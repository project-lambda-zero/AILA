// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import WidgetHost from "./WidgetHost";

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

describe("WidgetHost minimized chip controls", () => {
  it("uses operational typography and control-token targets for restore and close", () => {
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
