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

describe("admin table", () => {
  it("exposes row activation as a named button while preserving native table rows", () => {
    const onRowClick = vi.fn();
    const view = render(
      <Table rows={rows} columns={columns} rowKey={(row) => row.id} onRowClick={onRowClick} selectedKey={null} caption="Evaluation runs" />,
    );
    const region = screen.getByRole("region", { name: "Evaluation runs" });
    const row = screen.getByText("Alpha").closest("tr");
    expect(region.tabIndex).toBe(0);
    expect(screen.getByRole("table", { name: "Evaluation runs" })).toBeTruthy();
    expect(row?.getAttribute("role")).toBeNull();
    expect(row?.tabIndex).toBe(-1);
    expect(row?.getAttribute("aria-selected")).toBeNull();

    const action = screen.getByRole("button", { name: "View run-1" });
    expect(action).toHaveTextContent("View");
    fireEvent.click(action);
    fireEvent.click(action);
    expect(onRowClick).toHaveBeenCalledTimes(2);
    expect(onRowClick).toHaveBeenLastCalledWith(rows[0]);

    view.rerender(
      <Table rows={rows} columns={columns} rowKey={(row) => row.id} onRowClick={onRowClick} selectedKey="run-1" caption="Evaluation runs" />,
    );
    expect(action.getAttribute("aria-pressed")).toBe("true");
    expect(row?.getAttribute("data-state")).toBe("selected");
  });

  it("uses sentence-case headers and preserves numeric values", () => {
    render(<Table rows={rows} columns={columns} rowKey={(row) => row.id} />);
    expect(screen.getByRole("columnheader", { name: "Calls" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "2" })).toBeTruthy();
  });
});

describe("admin query states", () => {
  it("distinguishes loading, failure, and empty results", () => {
    const view = render(<QueryState loading error={null} empty={false} emptyText="No runs" />);
    expect(screen.getByText("Loading…")).toBeTruthy();
    view.rerender(<QueryState loading={false} error={new Error("offline")} empty={false} emptyText="No runs" />);
    expect(screen.getByText("Request failed")).toBeTruthy();
    expect(screen.getByText("offline")).toBeTruthy();
    view.rerender(<QueryState loading={false} error={null} empty emptyText="No runs" />);
    expect(screen.getByText("No runs")).toBeTruthy();
  });
});
