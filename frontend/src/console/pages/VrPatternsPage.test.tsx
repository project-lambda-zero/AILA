// @vitest-environment jsdom

import { readFileSync } from "node:fs";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import VrPatternsPage from "./VrPatternsPage";

vi.mock("./DataPage", () => ({
  default: ({ toolbarExtra }: { toolbarExtra?: ReactNode }) => (
    <main data-testid="vr-patterns-background">{toolbarExtra}</main>
  ),
}));

vi.mock("../../api/mutations", () => ({
  fetchFieldOptions: vi.fn().mockResolvedValue([]),
}));

const sharedCss = readFileSync("src/styles/globals.css", "utf8");
const pageCss = readFileSync("src/console/pages/VrPatternsPage.css", "utf8");
let style: HTMLStyleElement;
let client: QueryClient;

beforeEach(() => {
  style = document.createElement("style");
  style.textContent = sharedCss + pageCss;
  document.head.append(style);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  cleanup();
  client.clear();
  style.remove();
});

function renderPage(): void {
  render(
    <QueryClientProvider client={client}>
      <aside data-testid="vr-patterns-prior-inert" inert>already inert</aside>
      <VrPatternsPage windowId="vr-patterns" title="patterns" onBack={vi.fn()} onMinimize={vi.fn()} />
    </QueryClientProvider>,
  );
}

describe("VrPatternsPage applicable preview", () => {
  it("focuses Close, isolates the background, contains Tab, and restores focus and inert state on Escape", () => {
    renderPage();
    const invoker = screen.getByRole("button", { name: "preview applicable" });
    const background = screen.getByTestId("vr-patterns-background");
    const priorInert = screen.getByTestId("vr-patterns-prior-inert");
    expect(window.getComputedStyle(invoker).minHeight).toBe("32px");
    invoker.focus();
    fireEvent.click(invoker);

    const dialog = screen.getByRole("dialog", { name: "applicable patterns preview" });
    const close = screen.getByRole("button", { name: "close" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(close);
    expect(background.inert).toBe(true);
    expect(priorInert.inert).toBe(true);

    const controls = Array.from(dialog.querySelectorAll<HTMLElement>("input, select, button"));
    for (const control of controls) {
      expect(window.getComputedStyle(control).minHeight).toBe("32px");
    }
    const tabbables = controls.filter((control) => control.tabIndex >= 0 && !control.hasAttribute("disabled"));
    const last = tabbables[tabbables.length - 1];
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(close);

    fireEvent.keyDown(close, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "applicable patterns preview" })).toBeNull();
    expect(background.inert).toBe(false);
    expect(priorInert.inert).toBe(true);
    expect(document.activeElement).toBe(invoker);
  });
});
