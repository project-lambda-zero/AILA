// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EntriesPanel } from "./EntriesPanel";

const queryState = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

const queries = vi.hoisted(() => ({ current: [] as Array<{ limit?: number; offset?: number }> }));

vi.mock("../../../api/knowledge", () => ({
  useKnowledgeEntries: (query: { limit?: number; offset?: number }) => {
    queries.current.push(query);
    return queryState.current;
  },
}));

const entry = {
  id: "entry-1",
  namespace: "vr.operator_note.case",
  content: "A useful operator note",
  source_type: "operator",
  model_id: "model-1",
  created_at: "2026-12-03T00:00:00Z",
  entry_metadata: null,
};

beforeEach(() => {
  queries.current = [];
  queryState.current = {
    data: { items: [entry], total: 1 },
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  };
});

afterEach(cleanup);

describe("EntriesPanel accessible table", () => {
  it("supports native row focus, keyboard activation, and selected semantics", () => {
    render(<EntriesPanel />);
    const region = screen.getByRole("region", { name: "Knowledge entries" });
    const row = screen.getByText("vr.operator_note.case").closest("tr");
    expect(region.tabIndex).toBe(0);
    expect(within(region).getByRole("table", { name: "Knowledge entries" })).toBeTruthy();
    expect(row?.getAttribute("role")).not.toBe("button");
    expect(row?.tabIndex).toBe(0);
    expect(row?.getAttribute("aria-selected")).toBe("false");
    if (!row) throw new Error("knowledge entry row not rendered");

    fireEvent.keyDown(row, { key: "Enter" });
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("entry detail")).toBeTruthy();
    fireEvent.keyDown(row, { key: " " });
    expect(row.getAttribute("aria-selected")).toBe("false");
    expect(screen.queryByText("entry detail")).toBeNull();
  });

  it.each([
    { name: "Enter", key: "{Enter}" },
    { name: "Space", key: " " },
    { name: "pointer", key: null },
  ])("returns focus to the originating row after closing detail with $name", async ({ key }) => {
    const user = userEvent.setup();
    render(<EntriesPanel />);
    const row = screen.getByText("vr.operator_note.case").closest("tr");
    if (!row) throw new Error("knowledge entry row not rendered");

    row.focus();
    await user.keyboard("{Enter}");
    const close = screen.getByRole("button", { name: "close detail" });
    const focusSpy = vi.spyOn(row, "focus");
    if (key === null) {
      await user.click(close);
    } else {
      close.focus();
      await user.keyboard(key);
    }

    expect(screen.queryByText("entry detail")).toBeNull();
    expect(row).toHaveAttribute("aria-selected", "false");
    expect(row).toHaveFocus();
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("focuses the first available row when pagination removes the originating row", async () => {
    queryState.current = {
      data: { items: [entry], total: 50 },
      isPending: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };
    const user = userEvent.setup();
    const view = render(<EntriesPanel />);
    const originalRow = screen.getByText("vr.operator_note.case").closest("tr");
    if (!originalRow) throw new Error("knowledge entry row not rendered");
    originalRow.focus();
    await user.keyboard("{Enter}");

    await user.click(screen.getByRole("button", { name: "Go to next page" }));
    const nextEntry = { ...entry, id: "entry-2", namespace: "vr.operator_note.next" };
    queryState.current = {
      data: { items: [nextEntry], total: 50 },
      isPending: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };
    view.rerender(<EntriesPanel />);
    await user.click(screen.getByRole("button", { name: "close detail" }));

    const nextRow = screen.getByText("vr.operator_note.next").closest("tr");
    expect(nextRow).toHaveFocus();
  });

  it("focuses the named entries region when no row remains for detail focus", async () => {
    const user = userEvent.setup();
    const view = render(<EntriesPanel />);
    const row = screen.getByText("vr.operator_note.case").closest("tr");
    if (!row) throw new Error("knowledge entry row not rendered");
    row.focus();
    await user.keyboard("{Enter}");

    queryState.current = {
      data: { items: [], total: 0 },
      isPending: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };
    view.rerender(<EntriesPanel />);
    await user.click(screen.getByRole("button", { name: "close detail" }));

    expect(screen.getByRole("region", { name: "Knowledge entries" })).toHaveFocus();
  });

  it("keeps pending, error, and empty results distinct and retries errors", () => {
    queryState.current = { data: undefined, isPending: true, isError: false, error: null, refetch: vi.fn() };
    const view = render(<EntriesPanel />);
    expect(screen.getByText("Loading entries…")).toBeTruthy();
    expect(screen.queryByText("No entries match these filters.")).toBeNull();

    const refetch = vi.fn();
    queryState.current = { data: undefined, isPending: false, isError: true, error: new Error("offline"), refetch };
    view.rerender(<EntriesPanel />);
    expect(screen.getByText("Could not load knowledge entries")).toBeTruthy();
    expect(screen.getByText(/offline/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledOnce();

    queryState.current = { data: { items: [], total: 0 }, isPending: false, isError: false, error: null, refetch };
    view.rerender(<EntriesPanel />);
    expect(screen.getByText("No entries match these filters.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("requests the next server page and guards the first-page previous link", () => {
    queryState.current = {
      data: { items: [entry], total: 120 },
      isPending: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };
    render(<EntriesPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Go to previous page" }));
    expect(queries.current.at(-1)?.offset).toBe(0);

    fireEvent.click(screen.getByRole("button", { name: "Go to next page" }));
    expect(queries.current.at(-1)?.offset).toBe(25);
    expect(screen.getByRole("button", { name: "Page 2" }).getAttribute("aria-current")).toBe("page");
  });
});
