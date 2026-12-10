// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { PAGE_CONFIGS } from "./configs";
import { RowTable } from "./data/RowTable";
import type { DataRow, PageColumn } from "./data/types";

afterEach(cleanup);

const noop = (): void => undefined;

function renderConfiguredColumn(column: PageColumn, row: DataRow) {
  return render(
    <RowTable
      rows={[row]}
      columns={[column]}
      numericFields={new Set()}
      idField="id"
      sel={null}
      setSel={noop}
      selected={new Set()}
      toggleRow={noop}
      toggleAll={noop}
      bulkEnabled={false}
    />,
  );
}

describe("numeric page configuration", () => {
  it("renders CVSS through the real findings config as a number, not a severity badge", () => {
    const column: PageColumn | undefined = PAGE_CONFIGS["vr:findings"].columns.find((candidate) => candidate.field === "cvss_score");
    if (!column) throw new Error("Expected the configured CVSS column");

    const { container } = renderConfiguredColumn(column, { id: "finding-1", cvss_score: 9.8 });
    const cell = container.querySelector("td");

    expect(column.numeric).toBe(true);
    expect(column.kind).toBeUndefined();
    expect(cell?.textContent).toBe("9.8");
    expect(cell?.getAttribute("data-numeric")).toBe("true");
    expect(container.querySelector(".status-badge")).toBeNull();
  });

  it("marks the computed linked-finding count as numeric without changing its sort key", () => {
    const column = PAGE_CONFIGS["vr:investigations"].columns.find((candidate) => candidate.field === "linked_finding_ids");
    if (!column) throw new Error("Expected the configured linked-finding column");
    const row = { id: "investigation-1", linked_finding_ids: ["finding-1", "finding-2"] };

    const { container } = renderConfiguredColumn(column, row);

    expect(container.querySelector("td")?.textContent).toBe("2");
    expect(container.querySelector("td")?.getAttribute("data-numeric")).toBe("true");
    expect(column.sortValue?.(row)).toBe(2);
  });
});
