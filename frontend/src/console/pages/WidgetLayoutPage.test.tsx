// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

describe("WidgetLayoutPage action controls", () => {
  it("keeps Save disabled and Reset available for a clean draft", async () => {
    render(<WidgetLayoutPage {...windowProps} />);

    const saveButton = await screen.findByRole<HTMLButtonElement>("button", { name: "save" });
    const resetButton = screen.getByRole<HTMLButtonElement>("button", { name: "reset to default" });
    expect(saveButton.disabled).toBe(true);
    expect(resetButton.disabled).toBe(false);
  });

  it("tracks visibility state and enables Save for a dirty draft", async () => {
    render(<WidgetLayoutPage {...windowProps} />);

    const saveButton = await screen.findByRole<HTMLButtonElement>("button", { name: "save" });
    expect(saveButton.disabled).toBe(true);
    const visibilityToggle = await screen.findByRole("checkbox", { name: "show queue depth" });
    expect(visibilityToggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(visibilityToggle);

    expect(visibilityToggle.getAttribute("aria-checked")).toBe("false");
    expect(saveButton.disabled).toBe(false);
    expect(screen.getByText("unsaved changes")).toBeTruthy();
  });

  it("reorders rows and saves the reindexed layout", async () => {
    render(<WidgetLayoutPage {...windowProps} />);

    const moveDown = (await screen.findAllByRole("button", { name: "move down" }))[0]!;
    fireEvent.click(moveDown);
    fireEvent.click(screen.getByRole("button", { name: "save" }));

    expect(save.mutate).toHaveBeenCalledWith(
      {
        version: 1,
        widgets: [
          { id: "clock", kind: "clock", side: "right", order: 0, hidden: true },
          { id: "queue-depth", kind: "queue-depth", side: "left", order: 1 },
        ],
      },
      { onSuccess: expect.any(Function) },
    );
  });

  it("resets the draft only after alert dialog confirmation", async () => {
    render(<WidgetLayoutPage {...windowProps} />);

    const visibilityToggle = await screen.findByRole("checkbox", { name: "show queue depth" });
    expect(visibilityToggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "reset to default" }));

    const confirmation = await screen.findByRole("alertdialog", { name: "Reset widget layout?" });
    expect(visibilityToggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(confirmation).getByRole("button", { name: "reset to default" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog", { name: "Reset widget layout?" })).toBeNull());
    expect(visibilityToggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("button", { name: "save" })).toHaveProperty("disabled", false);
  });
});
