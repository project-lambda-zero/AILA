import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DataTable, KV, StatusBadge, SubTable, renderValue } from "./panels";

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
  it("uses shared info and error tones for live and failed states", () => {
    const { rerender } = render(<StatusBadge value="running" />);
    expect(screen.getByText("running").classList.contains("tone-info")).toBe(true);

    rerender(<StatusBadge value="analyzing" />);
    expect(screen.getByText("analyzing").classList.contains("tone-info")).toBe(true);

    rerender(<StatusBadge value="failed" />);
    expect(screen.getByText("failed").classList.contains("tone-err")).toBe(true);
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
    expect(screen.getByText("name")).toBeTruthy();
    expect(screen.getByText("ops")).toBeTruthy();
    expect(screen.getByText("hello")).toBeTruthy();
    expect(screen.getByText("Not recorded")).toBeTruthy();
    for (const marker of REACT_INTERNALS) {
      expect(container.textContent).not.toContain(marker);
    }
  });
});

describe("operational tables", () => {
  it("uses the shared table and contained-scroll primitives for nested records", () => {
    const { container } = render(<SubTable rows={[{ host: "ws-01", port: 445 }, { host: "ws-02", port: null }]} />);

    expect(container.querySelector(".data-table-scroll > table.dp-table")).not.toBeNull();
    expect(screen.getByRole("columnheader", { name: "host" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "port" })).toBeTruthy();
    expect(screen.getByText("ws-01")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "port" }).classList.contains("forensics-table-numeric")).toBe(true);
    expect(screen.getByText("445").closest("td")?.classList.contains("forensics-table-numeric")).toBe(true);
    expect(screen.getByText("Not recorded")).toBeTruthy();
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

    expect(screen.getByRole("grid").classList.contains("dp-table")).toBe(true);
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
    expect(container.querySelector("td[data-numeric='true']")?.classList.contains("forensics-table-numeric")).toBe(true);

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
});
