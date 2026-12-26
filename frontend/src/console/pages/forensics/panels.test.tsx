import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DataTable, DictPanel, KV, StatusBadge, SubTable, renderValue } from "./panels";

const REACT_INTERNALS = ["$$typeof", "_owner", "_store"];

afterEach(cleanup);

describe("renderValue", () => {
  it("returns a React element as-is instead of rendering its internals", () => {
    const badge = <StatusBadge value="failed" />;

    expect(renderValue(badge)).toBe(badge);
  });

  it("renders a React element's visible output, not its internal fields", () => {
    const { container } = render(<>{renderValue(<StatusBadge value="failed" />)}</>);

    expect(screen.getByText("failed")).toBeTruthy();
    for (const marker of REACT_INTERNALS) {
      expect(container.textContent).not.toContain(marker);
    }
  });

  it("keeps plain objects on the structured path", () => {
    const owner = { owner: "ops", retries: 2 };
    const rendered = renderValue(owner);

    expect(rendered).not.toBe(owner);
    render(<>{rendered}</>);
    expect(screen.getByText("ops")).toBeTruthy();
  });

  it("renders missing values as Not recorded", () => {
    const { rerender } = render(<>{renderValue(null)}</>);
    expect(screen.getByText("Not recorded")).toBeTruthy();

    rerender(<>{renderValue(undefined)}</>);
    expect(screen.getByText("Not recorded")).toBeTruthy();

    rerender(<>{renderValue("")}</>);
    expect(screen.getByText("Not recorded")).toBeTruthy();
  });

  it("renders booleans, numbers, and strings as text", () => {
    const { rerender, container } = render(<>{renderValue(false)}</>);
    expect(container.textContent).toBe("false");

    rerender(<>{renderValue(0)}</>);
    expect(container.textContent).toBe("0");

    rerender(<>{renderValue("plain")}</>);
    expect(container.textContent).toBe("plain");
  });
});

describe("StatusBadge", () => {
  it("renders live and failed states through the shared status badge boundary", () => {
    const { rerender } = render(<StatusBadge value="running" />);
    expect(screen.getByText("running")).toBeTruthy();

    rerender(<StatusBadge value="analyzing" />);
    expect(screen.getByText("analyzing")).toBeTruthy();

    rerender(<StatusBadge value="failed" />);
    expect(screen.getByText("failed")).toBeTruthy();
  });
});

describe("KV", () => {
  it("renders a status badge entry alongside structured and scalar entries", () => {
    const { container } = render(
      <KV
        entries={[
          ["status", <StatusBadge value="failed" key="s" />],
          ["owner", { name: "ops", retries: 2 }],
          ["count", 3],
          ["flag", true],
          ["note", "hello"],
          ["missing", null],
        ]}
      />,
    );

    expect(screen.getByText("failed")).toBeTruthy();
    expect(screen.getByText("Name")).toBeTruthy();
    expect(screen.getByText("ops")).toBeTruthy();
    expect(screen.getByText("hello")).toBeTruthy();
    expect(screen.getByText("Not recorded")).toBeTruthy();
    for (const marker of REACT_INTERNALS) {
      expect(container.textContent).not.toContain(marker);
    }
  });
});

describe("DictPanel", () => {
  it("preserves key summaries and exposes nested records through an accessible disclosure", () => {
    render(<DictPanel data={{ owner: "ops", nested: { retries: 2 } }} />);

    const trigger = screen.getByRole("button", { name: /2 keys/ });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.textContent).toContain("owner, nested");
    expect(screen.queryByText("ops")).toBeNull();

    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("ops")).toBeTruthy();
    expect(screen.getByText("Retries")).toBeTruthy();
  });
});

describe("operational tables", () => {
  it("uses semantic table roles and contained focusable scrolling for nested records", () => {
    render(<SubTable rows={[{ host: "ws-01", port: 445 }, { host: "ws-02", port: null }]} />);

    const table = screen.getByRole("table", { name: "Nested records" });
    const region = screen.getByRole("region", { name: "Nested record table" });
    expect(region.contains(table)).toBe(true);
    expect(region.tabIndex).toBe(0);
    expect(screen.getByRole("columnheader", { name: "Host" }).getAttribute("scope")).toBe("col");
    expect(screen.getByRole("columnheader", { name: "Port" })).toBeTruthy();
    expect(screen.getByText("ws-01")).toBeTruthy();
    expect(screen.getByText("Not recorded")).toBeTruthy();
  });

  it("renders scalar members of mixed arrays in an explicit value column", () => {
    const { container } = render(<SubTable rows={[{ host: "ws-01", port: 445 }, "raw scalar", { host: "ws-02", port: null }]} />);

    expect(screen.getByRole("columnheader", { name: "Value" })).toBeTruthy();
    const bodyRows = container.querySelectorAll<HTMLTableRowElement>("tbody tr");
    expect(bodyRows).toHaveLength(3);
    expect(bodyRows[1].cells[0].textContent).toBe("raw scalar");
    expect(bodyRows[1].cells[1].textContent).toBe("Not recorded");
    expect(bodyRows[1].cells[2].textContent).toBe("Not recorded");
  });

  it("announces omitted nested rows and columns with exact counts", () => {
    const rows = Array.from({ length: 251 }, (_, index) => ({
      id: index,
      second: index,
      third: index,
      fourth: index,
      fifth: index,
      sixth: index,
      seventh: index,
      eighth: index,
      ninth: index,
      tenth: index,
    }));
    render(<SubTable rows={rows} />);

    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("Nested records truncated");
    expect(notice.textContent).toContain("Showing 250 of 251 rows; 1 row omitted.");
    expect(notice.textContent).toContain("Showing 8 of 10 columns; 2 columns omitted.");
    expect(screen.getAllByRole("row")).toHaveLength(251);
    expect(screen.getAllByRole("columnheader")).toHaveLength(8);
  });

  it("supports focus, selection, and keyboard activation through shared grid semantics", () => {
    const rows = [
      { id: "host-a", name: "Alpha" },
      { id: "host-b", name: "Bravo" },
    ];
    const onSelect = vi.fn();
    const { container } = render(
      <DataTable
        rows={rows}
        columns={[{ field: "name", label: "Host" }]}
        selectedId="host-a"
        onSelect={onSelect}
        idOf={(row) => row.id}
      />,
    );
    const first = container.querySelector<HTMLTableRowElement>('tr[data-row-id="host-a"]');
    const second = container.querySelector<HTMLTableRowElement>('tr[data-row-id="host-b"]');
    if (!first || !second) throw new Error("Expected identifiable data rows");

    expect(screen.getByRole("grid", { name: "Loaded record table" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Loaded record table" }).tabIndex).toBe(0);
    expect(first.getAttribute("aria-selected")).toBe("true");
    expect(second.getAttribute("aria-selected")).toBe("false");
    expect(first.tabIndex).toBe(0);

    first.focus();
    fireEvent.keyDown(first, { key: "Enter" });
    fireEvent.keyDown(first, { key: " " });
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onSelect).toHaveBeenNthCalledWith(1, rows[0]);
    expect(onSelect).toHaveBeenNthCalledWith(2, rows[0]);

    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: "ArrowUp" });
    expect(document.activeElement).toBe(first);
  });

  it("sorts loaded rows with named controls, stable ties, missing-last order, and numeric alignment", () => {
    const rows = [
      { id: "b", name: "Beta", score: 10 as number | null },
      { id: "a", name: "Alpha", score: 2 as number | null },
      { id: "d", name: "Delta", score: 10 as number | null },
      { id: "c", name: "Charlie", score: null as number | null },
    ];
    const { container } = render(
      <DataTable
        rows={rows}
        columns={[
          { field: "name", label: "Name" },
          { field: "score", label: "Score", numeric: true },
        ]}
        idOf={(row) => row.id}
      />,
    );
    const order = (): (string | undefined)[] => Array.from(container.querySelectorAll("tbody tr")).map((row) => row.getAttribute("data-row-id") ?? undefined);
    const scoreButton = screen.getByRole("button", { name: "Sort by Score" });
    const scoreHeader = scoreButton.closest("th");
    const nameHeader = screen.getByRole("button", { name: "Sort by Name" }).closest("th");

    expect(order()).toEqual(["b", "a", "d", "c"]);
    expect(screen.getByText("Not recorded")).toBeTruthy();
    expect(container.textContent).not.toContain("\u2014");
    expect(scoreHeader?.getAttribute("aria-sort")).toBe("none");
    expect(nameHeader?.getAttribute("aria-sort")).toBe("none");
    expect(container.querySelector("td[data-numeric='true']")).not.toBeNull();

    fireEvent.click(scoreButton);
    expect(order()).toEqual(["a", "b", "d", "c"]);
    expect(scoreHeader?.getAttribute("aria-sort")).toBe("ascending");
    expect(nameHeader?.getAttribute("aria-sort")).toBe("none");

    fireEvent.click(scoreButton);
    expect(order()).toEqual(["b", "d", "a", "c"]);
    expect(scoreHeader?.getAttribute("aria-sort")).toBe("descending");

    fireEvent.click(scoreButton);
    expect(order()).toEqual(["b", "a", "d", "c"]);
    expect(scoreHeader?.getAttribute("aria-sort")).toBe("none");
  });

  it("sorts by domain values while preserving their structured rendering", () => {
    const rows = [
      { id: "high", reasons: ["confirmed", "reachable"] },
      { id: "low", reasons: ["candidate"] },
    ];
    const { container } = render(
      <DataTable
        rows={rows}
        columns={[{
          field: "reasons",
          label: "Reasons",
          sortValue: (row) => row.reasons.join(", "),
          render: (row) => row.reasons.join(", "),
        }]}
        idOf={(row) => row.id}
      />,
    );
    const order = (): string[] => Array.from(container.querySelectorAll("tbody tr"), (row) => row.getAttribute("data-row-id") ?? "");

    fireEvent.click(screen.getByRole("button", { name: "Sort by Reasons" }));
    expect(order()).toEqual(["low", "high"]);
    expect(screen.getByText("confirmed, reachable")).toBeTruthy();
  });
});
