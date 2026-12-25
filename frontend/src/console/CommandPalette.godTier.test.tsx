// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import CommandPalette from "./CommandPalette";
import { GOD_TIER_ADMIN_ITEMS } from "./nav";

const access = vi.hoisted(() => ({ godTier: false }));

vi.mock("../api/admin", () => ({
  useIsGodTierAdmin: () => access.godTier,
}));

const originalScrollIntoView = Element.prototype.scrollIntoView;

beforeAll(() => {
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    writable: true,
    value: vi.fn(),
  });
});

afterAll(() => {
  if (originalScrollIntoView) {
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: originalScrollIntoView,
    });
  } else {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

afterEach(() => {
  cleanup();
  access.godTier = false;
});

describe("CommandPalette platform-admin navigation", () => {
  it("hides every platform-wide admin destination and reveals the same entries when authorized", async () => {
    const onNavigate = vi.fn();
    const { rerender } = render(<CommandPalette onNavigate={onNavigate} openRequest={1} />);
    const dialog = await screen.findByRole("dialog", { name: "command palette" });

    for (const item of GOD_TIER_ADMIN_ITEMS) {
      expect(within(dialog).queryByText(item, { exact: true })).toBeNull();
    }
    expect(within(dialog).getByText("users", { exact: true })).toBeTruthy();

    access.godTier = true;
    rerender(<CommandPalette onNavigate={onNavigate} openRequest={1} />);

    await vi.waitFor(() => {
      for (const item of GOD_TIER_ADMIN_ITEMS) {
        expect(within(dialog).getByText(item, { exact: true })).toBeTruthy();
      }
    });
  });
});
