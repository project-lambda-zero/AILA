// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { QueryState, Table } from "./kit";

afterEach(cleanup);

interface Row {
  id: string;
  name: string;
  count: number;
}

const rows: Row[] = [{ id: "run-1", name: "Alpha", count: 2 }];
const columns = [
  { label: "name", cell: (row: Row) => row.name },
  { label: "calls", cell: (row: Row) => row.count, numeric: true },
] as const;

describe("admin Carbon table", () => {
  it("activates rows from the keyboard without giving tr button semantics", () => {
    const onRowClick = vi.fn();
    const view = render(
      <Table rows={rows} columns={columns} rowKey={(row) => row.id} onRowClick={onRowClick} selectedKey={null} caption="Evaluation runs" />,
    );
    const region = screen.getByRole("region", { name: "Evaluation runs" });
    const row = screen.getByText("Alpha").closest("tr");
    expect(region.tabIndex).toBe(0);
    expect(region.querySelector("table")?.classList.contains("cds--data-table")).toBe(true);
    expect(row?.getAttribute("role")).not.toBe("button");
    expect(row?.tabIndex).toBe(0);
    expect(row?.getAttribute("aria-selected")).toBe("false");

    if (!row) throw new Error("admin row not rendered");
    fireEvent.keyDown(row, { key: "Enter" });
    fireEvent.keyDown(row, { key: " " });
    expect(onRowClick).toHaveBeenCalledTimes(2);
    expect(onRowClick).toHaveBeenLastCalledWith(rows[0]);

    view.rerender(
      <Table rows={rows} columns={columns} rowKey={(row) => row.id} onRowClick={onRowClick} selectedKey="run-1" caption="Evaluation runs" />,
    );
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(row.classList.contains("cds--data-table--selected")).toBe(true);
  });

  it("aligns declared numeric columns right and uses sentence-case headers", () => {
    render(<Table rows={rows} columns={columns} rowKey={(row) => row.id} />);
    const header = screen.getByRole("columnheader", { name: "Calls" });
    const cell = screen.getByText("2").closest("td");
    expect(header.style.textAlign).toBe("right");
    expect(cell?.style.textAlign).toBe("right");
  });
});

describe("admin Carbon query states", () => {
  it("distinguishes loading, failure, and empty results", () => {
    const view = render(<QueryState loading error={null} empty={false} emptyText="No runs" />);
    expect(screen.getByText("Loading…")).toBeTruthy();
    view.rerender(<QueryState loading={false} error={new Error("offline")} empty={false} emptyText="No runs" />);
    expect(screen.getByText("Request failed")).toBeTruthy();
    expect(screen.getByText(/offline/)).toBeTruthy();
    view.rerender(<QueryState loading={false} error={null} empty emptyText="No runs" />);
    expect(screen.getByText("No runs")).toBeTruthy();
  });
});
