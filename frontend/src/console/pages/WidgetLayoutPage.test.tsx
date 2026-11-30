// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WindowChromeProps } from "../contract";
import type * as WidgetLayoutHooks from "../widgets/useWidgetLayout";
import type { WidgetLayout } from "../widgets/types";
import WidgetLayoutPage from "./WidgetLayoutPage";

const save = vi.hoisted(() => ({
  mutate: vi.fn(),
  isPending: false,
  isError: false,
}));

const populatedLayout: WidgetLayout = {
  version: 1,
  widgets: [
    { id: "queue-depth", kind: "queue-depth", side: "left", order: 0 },
    { id: "clock", kind: "clock", side: "right", order: 1, hidden: true },
  ],
};

vi.mock("../widgets/useWidgetLayout", async (importOriginal) => {
  const actual = await importOriginal<typeof WidgetLayoutHooks>();
  return {
    ...actual,
    useWidgetLayout: () => ({
      data: populatedLayout,
      isLoading: false,
      isError: false,
    }),
    useSaveWidgetLayout: () => save,
  };
});

const windowProps: WindowChromeProps = {
  windowId: "widget-layout",
  title: "widget layout",
  isFocused: true,
  onFocus: vi.fn(),
  onBack: vi.fn(),
  onMinimize: vi.fn(),
  onToggleFullscreen: vi.fn(),
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  save.isPending = false;
  save.isError = false;
});

function expectSharedControlHeight(button: HTMLButtonElement): void {
  expect(button.style.minHeight).toBe("var(--control-h)");
}

describe("WidgetLayoutPage action controls", () => {
  it("gives disabled Save and Reset the shared minimum control height for a clean draft", async () => {
    render(<WidgetLayoutPage {...windowProps} />);

    const saveButton = await screen.findByRole<HTMLButtonElement>("button", { name: "save" });
    const resetButton = screen.getByRole<HTMLButtonElement>("button", { name: "reset to default" });
    expect(saveButton.disabled).toBe(true);
    expectSharedControlHeight(saveButton);
    expectSharedControlHeight(resetButton);
  });

  it("gives enabled Save and Reset the shared minimum control height for a dirty draft", async () => {
    render(<WidgetLayoutPage {...windowProps} />);

    const saveButton = await screen.findByRole<HTMLButtonElement>("button", { name: "save" });
    expect(saveButton.disabled).toBe(true);
    const visibilityToggle = await screen.findByRole("checkbox", { name: "show queue depth" });
    fireEvent.click(visibilityToggle);

    expect(saveButton.disabled).toBe(false);
    expectSharedControlHeight(saveButton);
    expectSharedControlHeight(screen.getByRole<HTMLButtonElement>("button", { name: "reset to default" }));
  });
});
