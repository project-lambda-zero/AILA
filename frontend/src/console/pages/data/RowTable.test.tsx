import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RowTable } from "./RowTable";
import type { DataRow, PageListConfig } from "./types";
import { useDataRows } from "./useDataRows";

const columns: PageListConfig["columns"] = [
  { field: "name", label: "Name", essential: true },
  { field: "score", label: "Score", numeric: true },
];

const sortingConfig: PageListConfig = {
  title: "Findings",
  endpoint: "/findings",
  columns,
  defaultSort: { field: "score", direction: "ascending" },
};

function sortedNames(): string[] {
  return screen.getAllByRole("rowheader").map((cell) => cell.textContent ?? "");
}

function HookDrivenTable() {
  const data = useDataRows(sortingConfig, "ux-row-table-sorting");
  const [sel, setSel] = useState<DataRow | null>(null);
  return (
    <RowTable
      rows={data.rows}
      columns={data.columns}
      numericFields={data.numericFields}
      idField="id"
      caption="Findings"
      preferenceKey="ux-row-table-sorting"
      sort={data.sort}
      onSort={data.toggleSort}
      orderNeedsRefresh={data.orderNeedsRefresh}
      onReapplySort={data.reapplySort}
      sel={sel}
      setSel={setSel}
      selected={new Set<string>()}
      toggleRow={() => undefined}
      toggleAll={() => undefined}
      bulkEnabled={false}
    />
  );
}

function InspectionTable() {
  const [sel, setSel] = useState<DataRow | null>(null);
  const row = { id: "a", name: "Alpha", score: 10 };
  return (
    <RowTable
      rows={[row]}
      columns={columns}
      numericFields={new Set(["score"])}
      idField="id"
      caption="Findings"
      preferenceKey="ux-row-table-inspection"
      sort={{ field: "name", direction: "ascending" }}
      onSort={() => undefined}
      orderNeedsRefresh={false}
      onReapplySort={() => undefined}
      sel={sel}
      setSel={setSel}
      selected={new Set<string>()}
      toggleRow={() => undefined}
      toggleAll={() => undefined}
      bulkEnabled={false}
    />
  );
}

afterEach(() => {
  try {
    window.localStorage.removeItem("aila:datapage:ux-row-table-sorting:hidden-columns");
    window.localStorage.removeItem("aila:datapage:ux-row-table-inspection:hidden-columns");
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("RowTable", () => {
  it("sorts from the keyboard with aria-sort, stable ID ties, and nulls last in both directions", async () => {
    const serverRows = [
      { id: "missing", name: "Missing", score: null },
      { id: "tie-b", name: "Same B", score: 10 },
      { id: "empty", name: "Empty", score: "" },
      { id: "low", name: "Low", score: 2 },
      { id: "tie-a", name: "Same A", score: 10 },
    ];
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ items: serverRows }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <HookDrivenTable />
      </QueryClientProvider>,
    );

    await screen.findByRole("rowheader", { name: "Low" });
    expect(sortedNames()).toEqual(["Low", "Same A", "Same B", "Empty", "Missing"]);
    expect(screen.getByRole("columnheader", { name: /Score/ })).toHaveAttribute("aria-sort", "ascending");
    expect(screen.getByRole("columnheader", { name: /Name/ })).toHaveAttribute("aria-sort", "none");

    const sortButton = screen.getByRole("button", { name: "Sort by Score, descending" });
    sortButton.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(sortedNames()).toEqual(["Same A", "Same B", "Low", "Empty", "Missing"]));
    expect(screen.getByRole("columnheader", { name: /Score/ })).toHaveAttribute("aria-sort", "descending");

    await user.keyboard(" ");
    await waitFor(() => expect(sortedNames()).toEqual(["Low", "Same A", "Same B", "Empty", "Missing"]));
    expect(screen.getByRole("columnheader", { name: /Score/ })).toHaveAttribute("aria-sort", "ascending");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("pairs the columns popover edge with restrained semantic elevation", async () => {
    const user = userEvent.setup();
    render(<InspectionTable />);

    await user.click(screen.getByText("Columns"));
    const heading = screen.getByText("Visible columns");
    expect(heading.parentElement).toHaveStyle({ boxShadow: "var(--shadow-panel)" });
  });

  it("inspects and dismisses a record with Enter and Space without losing focus", async () => {
    const user = userEvent.setup();
    render(<InspectionTable />);
    const rowHeader = screen.getByRole("rowheader", { name: "Alpha" });
    const inspect = screen.getByRole("button", { name: "Inspect Alpha" });
    expect(rowHeader).toHaveAttribute("scope", "row");
    expect(screen.getByRole("region", { name: /^Findings table, instance / })).toHaveAttribute("tabindex", "0");
    expect(inspect).toHaveAttribute("aria-expanded", "false");

    inspect.focus();
    await user.keyboard("{Enter}");
    const hide = screen.getByRole("button", { name: "Hide Alpha" });
    expect(hide).toHaveAttribute("aria-expanded", "true");
    expect(hide).toHaveFocus();

    await user.keyboard(" ");
    const restored = screen.getByRole("button", { name: "Inspect Alpha" });
    expect(restored).toHaveAttribute("aria-expanded", "false");
    expect(restored).toHaveFocus();
  });
});
