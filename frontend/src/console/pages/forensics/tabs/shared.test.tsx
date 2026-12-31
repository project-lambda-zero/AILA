import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { DataTable, KV } from "../panels";
import { TableWithDetail, useStableRowSelection } from "./shared";

interface Row {
  id: string;
  name: string;
  value: string | null;
}

const rowId = (row: Row): string => row.id;

function SelectionHarness({ rows, reconcile = true }: { rows: Row[]; reconcile?: boolean }) {
  const { selectedId, selected, toggleRow, close } = useStableRowSelection(rows, rowId, reconcile);
  return (
    <TableWithDetail
      title="records"
      detail={selected}
      detailId={selectedId}
      onClose={close}
      table={
        <DataTable
          rows={rows}
          columns={[{ field: "name", label: "name" }]}
          selectedId={selectedId}
          idOf={rowId}
          onSelect={toggleRow}
        />
      }
      detailRenderer={(row) => <KV entries={[["name", row.name], ["value", row.value]]} />}
    />
  );
}

afterEach(cleanup);

describe("TableWithDetail stable selection", () => {
  it("resolves refreshed values and highlighting by the same record ID", () => {
    const alpha = { id: "a", name: "Alpha", value: "before" };
    const bravo = { id: "b", name: "Bravo", value: "other" };
    const view = render(<SelectionHarness rows={[alpha, bravo]} />);

    fireEvent.click(screen.getByRole("row", { name: "Alpha" }));
    expect(screen.getByText("ID a")).toBeTruthy();
    expect(screen.getByText("before")).toBeTruthy();
    expect(screen.queryByText("detail", { exact: true })).toBeNull();

    view.rerender(
      <SelectionHarness
        rows={[
          { ...bravo },
          { id: "a", name: "Alpha refreshed", value: null },
        ]}
      />,
    );

    expect(screen.getAllByText("Alpha refreshed")).toHaveLength(3);
    expect(screen.queryByText("before")).toBeNull();
    expect(screen.getByText("Not recorded")).toBeTruthy();
    expect(screen.getByRole("row", { name: "Alpha refreshed" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("row", { name: "Bravo" }).getAttribute("aria-selected")).toBe("false");
  });

  it("closes detail when a settled refresh removes the selected ID", () => {
    const view = render(<SelectionHarness rows={[{ id: "a", name: "Alpha", value: "value" }]} />);
    fireEvent.click(screen.getByRole("row", { name: "Alpha" }));
    expect(screen.getByRole("button", { name: "Close detail" })).toBeTruthy();

    view.rerender(<SelectionHarness rows={[]} />);
    expect(screen.queryByRole("button", { name: "Close detail" })).toBeNull();
  });

  it("offers Back to list and restores focus to the originating stable row", () => {
    render(<SelectionHarness rows={[{ id: "a", name: "Alpha", value: "value" }, { id: "b", name: "Bravo", value: "other" }]} />);
    const row = screen.getByRole("row", { name: "Alpha" });
    row.focus();
    fireEvent.click(row);

    const back = screen.getByRole("button", { name: "Back to list" });
    expect(back).toBeTruthy();
    expect(back).toHaveFocus();
    const close = screen.getByRole("button", { name: "Close detail" });
    close.focus();
    fireEvent.click(close);

    expect(screen.queryByRole("button", { name: "Close detail" })).toBeNull();
    expect(document.activeElement).toBe(row);
  });
});
