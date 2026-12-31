// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RowTable } from "./RowTable";
import type { RowTableProps } from "./RowTable";

const base: RowTableProps = {
  rows: [{ id: "local-first", score: 1 }, { id: "global-first", score: 100 }],
  columns: [{ field: "id", label: "id" }, { field: "score", label: "score", numeric: true }],
  numericFields: new Set(["score"]), idField: "id", sel: null, setSel: vi.fn(),
  selected: new Set(), toggleRow: vi.fn(), toggleAll: vi.fn(), bulkEnabled: false,
};

afterEach(cleanup);

describe("RowTable sort scope", () => {
  it("requests collection sorting without reordering the server page locally", () => {
    const onSort = vi.fn();
    const { container } = render(<RowTable {...base} sort={{ field: "score", direction: "descending" }} onSort={onSort} sortScope="server" />);
    expect(Array.from(container.querySelectorAll("tbody tr")).map((row) => row.getAttribute("data-row-id"))).toEqual(["local-first", "global-first"]);
    fireEvent.click(screen.getByRole("button", { name: "Sort collection by score" }));
    expect(onSort).toHaveBeenCalledWith("score");
  });

  it("displays an unavailable contract instead of sorting only one server page", () => {
    render(<RowTable {...base} sortScope="disabled" />);
    const control = screen.getByRole("button", { name: "Collection sorting unavailable for score" }) as HTMLButtonElement;
    expect(control.disabled).toBe(true);
    expect(control.title).toContain("does not support collection-wide sorting");
  });
});
