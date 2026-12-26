// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

let client: QueryClient;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  cleanup();
  client.clear();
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
  it("focuses Close, isolates the background, traps Tab, and restores focus on Escape", async () => {
    const user = userEvent.setup();
    renderPage();
    const invoker = screen.getByRole("button", { name: "preview applicable" });
    const background = screen.getByTestId("vr-patterns-background");
    const priorInert = screen.getByTestId("vr-patterns-prior-inert");
    invoker.focus();
    fireEvent.click(invoker);

    const dialog = await screen.findByRole("dialog", { name: "applicable patterns preview" });
    const close = screen.getByRole("button", { name: "close" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(close));
    expect(background.closest("[inert], [data-base-ui-inert]")).not.toBeNull();
    expect(priorInert.closest("[inert]")).not.toBeNull();

    const controls = Array.from(dialog.querySelectorAll<HTMLElement>("input, select, button"));
    const tabbables = controls.filter((control) => control.tabIndex >= 0 && !control.hasAttribute("disabled"));
    const last = tabbables[tabbables.length - 1];
    await user.tab({ shift: true });
    await waitFor(() => expect(document.activeElement).toBe(last));
    await user.tab();
    await waitFor(() => expect(document.activeElement).toBe(close));

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "applicable patterns preview" })).toBeNull());
    expect(background.closest("[inert], [data-base-ui-inert]")).toBeNull();
    expect(priorInert.closest("[inert]")).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(invoker));
  });
});
