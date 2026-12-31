// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PAGE_CONFIGS } from "../configs";
import { expectNoAxeViolations } from "../../../test/axe";

import { RowTable } from "./RowTable";
import type { RowTableProps } from "./RowTable";

const ROWS = [
  { id: "row-b", name: "Bravo", score: 10, seen: "2026-01-01T00:30:00+02:00" },
  { id: "row-a", name: "Alpha", score: 2, seen: "2025-12-31T23:45:00Z" },
  { id: "row-c", name: "Charlie", score: 10, seen: "2026-01-02T00:00:00Z" },
];

const COLUMNS: RowTableProps["columns"] = [
  { field: "name", label: "Name" },
  { field: "score", label: "Score", numeric: true },
  { field: "seen", label: "Seen", kind: "time" },
];

interface ConfiguredSortScenario {
  label: string;
  configKey: keyof typeof PAGE_CONFIGS;
  field: string;
  columnLabel: string;
  rows: RowTableProps["rows"];
  ascending: string[];
  descending: string[];
}

const CONFIGURED_SORT_SCENARIOS: ConfiguredSortScenario[] = [
  {
    label: "automation humanized cron",
    configKey: "admin:automation",
    field: "cron_human",
    columnLabel: "schedule",
    rows: [
      { id: "hourly", cron_expression: "0 * * * *", cron_human: "aaa raw decoy" },
      { id: "missing" },
      { id: "daily", cron_expression: "0 9 * * *", cron_human: "zzz raw decoy" },
    ],
    ascending: ["daily", "hourly", "missing"],
    descending: ["hourly", "daily", "missing"],
  },
  {
    label: "scheduled-report humanized cron",
    configKey: "admin:scheduled-reports",
    field: "cron_human",
    columnLabel: "schedule",
    rows: [
      { id: "hourly", cron_expression: "0 * * * *", cron_human: "aaa raw decoy" },
      { id: "missing" },
      { id: "daily", cron_expression: "0 9 * * *", cron_human: "zzz raw decoy" },
    ],
    ascending: ["daily", "hourly", "missing"],
    descending: ["hourly", "daily", "missing"],
  },
  {
    label: "scheduled-report next run",
    configKey: "admin:scheduled-reports",
    field: "next_run",
    columnLabel: "next run",
    rows: [
      { id: "next-day", cron_expression: "0 0 * * *" },
      { id: "missing", cron_expression: "not a cron" },
      { id: "next-hour", cron_expression: "0 1 * * *" },
      { id: "next-half-hour", cron_expression: "30 0 * * *" },
    ],
    ascending: ["next-half-hour", "next-hour", "next-day", "missing"],
    descending: ["next-day", "next-hour", "next-half-hour", "missing"],
  },
  {
    label: "audit severity rank",
    configKey: "admin:audit-logs",
    field: "severity",
    columnLabel: "severity",
    rows: [
      { id: "high", action: "read", status: "FAILED" },
      { id: "low", action: "read", status: "succeeded" },
      { id: "medium", action: "create_api_key", status: "succeeded" },
    ],
    ascending: ["low", "medium", "high"],
    descending: ["high", "medium", "low"],
  },
  {
    label: "calibration ECE delta",
    configKey: "admin:eval-calibrators",
    field: "ece_delta",
    columnLabel: "\u0394 ece",
    rows: [
      { id: "delta-010", ece_before: 0.2, ece_after: 0.1 },
      { id: "missing", ece_before: "invalid", ece_after: 0.1 },
      { id: "delta-008", ece_before: 0.2, ece_after: 0.12 },
    ],
    ascending: ["delta-008", "delta-010", "missing"],
    descending: ["delta-010", "delta-008", "missing"],
  },
  {
    label: "investigation linked-finding count",
    configKey: "vr:investigations",
    field: "linked_finding_ids",
    columnLabel: "findings",
    rows: [
      { id: "ten", linked_finding_ids: ["f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9", "f10"] },
      { id: "missing" },
      { id: "two", linked_finding_ids: ["f1", "f2"] },
      { id: "one", linked_finding_ids: ["f1"] },
    ],
    ascending: ["one", "two", "ten", "missing"],
    descending: ["ten", "two", "one", "missing"],
  },
  {
    label: "disclosure track display name",
    configKey: "vr:disclosures",
    field: "track_info",
    columnLabel: "track",
    rows: [
      { id: "charlie", track_info: { display_name: "Charlie" } },
      { id: "missing", track_info: null },
      { id: "alpha", track_info: { display_name: "Alpha" } },
      { id: "bravo", track_info: { display_name: "Bravo" } },
    ],
    ascending: ["alpha", "bravo", "charlie", "missing"],
    descending: ["charlie", "bravo", "alpha", "missing"],
  },
  {
    label: "VR workflow-state default",
    configKey: "vr:findings",
    field: "workflow_state",
    columnLabel: "state",
    rows: [
      { id: "new", workflow_state: null },
      { id: "verified", workflow_state: "verified" },
      { id: "investigating", workflow_state: "investigating" },
    ],
    ascending: ["investigating", "new", "verified"],
    descending: ["verified", "new", "investigating"],
  },
  {
    label: "malware workflow-state default",
    configKey: "malware:findings",
    field: "workflow_state",
    columnLabel: "state",
    rows: [
      { id: "new", workflow_state: null },
      { id: "verified", workflow_state: "verified" },
      { id: "investigating", workflow_state: "investigating" },
    ],
    ascending: ["investigating", "new", "verified"],
    descending: ["verified", "new", "investigating"],
  },
  {
    label: "investigation verdict badge",
    configKey: "vr:investigations",
    field: "primary_outcome_polarity",
    columnLabel: "verdict",
    rows: [
      { id: "no-finding", primary_outcome_polarity: "no_finding" },
      { id: "missing" },
      { id: "finding", primary_outcome_polarity: "finding" },
      { id: "inconclusive", primary_outcome_polarity: "inconclusive" },
    ],
    ascending: ["finding", "inconclusive", "no-finding", "missing"],
    descending: ["no-finding", "inconclusive", "finding", "missing"],
  },
  {
    label: "investigation outcome text",
    configKey: "vr:investigations",
    field: "primary_outcome_kind",
    columnLabel: "outcome",
    rows: [
      { id: "reproduction", primary_outcome_kind: "reproduction" },
      { id: "missing" },
      { id: "crash", primary_outcome_kind: "crash" },
    ],
    ascending: ["crash", "reproduction", "missing"],
    descending: ["reproduction", "crash", "missing"],
  },
];

function tableProps(overrides: Partial<RowTableProps> = {}): RowTableProps {
  return {
    rows: ROWS,
    columns: COLUMNS,
    numericFields: new Set(["score"]),
    idField: "id",
    sel: null,
    setSel: vi.fn(),
    selected: new Set(),
    toggleRow: vi.fn(),
    toggleAll: vi.fn(),
    bulkEnabled: false,
    ...overrides,
  };
}

function visibleRowIds(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLTableRowElement>("tr[data-row-id]"), (row) => row.dataset.rowId ?? "");
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("RowTable", () => {
  it("cycles ascending, descending, and cleared loaded-page sorting with stable ID ties", () => {
    const { container } = render(<RowTable {...tableProps()} />);
    const sortScore = screen.getByRole("button", { name: "Sort by Score" });
    const scoreHeader = sortScore.closest("th");

    fireEvent.click(sortScore);
    expect(visibleRowIds(container)).toEqual(["row-a", "row-b", "row-c"]);
    expect(scoreHeader?.getAttribute("aria-sort")).toBe("ascending");
    expect(container.querySelectorAll("[aria-sort='ascending'], [aria-sort='descending']")).toHaveLength(1);

    fireEvent.click(sortScore);
    expect(visibleRowIds(container)).toEqual(["row-b", "row-c", "row-a"]);
    expect(scoreHeader?.getAttribute("aria-sort")).toBe("descending");
    expect(container.querySelectorAll("[aria-sort='ascending'], [aria-sort='descending']")).toHaveLength(1);

    fireEvent.click(sortScore);
    expect(visibleRowIds(container)).toEqual(["row-b", "row-a", "row-c"]);
    expect(scoreHeader?.getAttribute("aria-sort")).toBe("none");
    expect(container.querySelectorAll("[aria-sort='ascending'], [aria-sort='descending']")).toHaveLength(0);
  });

  it("sorts timestamps chronologically and preserves explicit source offsets", () => {
    const first = "2026-01-01T00:30:00+02:00";
    const second = "2025-12-31T23:45:00Z";
    const props = tableProps({
      rows: [
        { id: "later", seen: second },
        { id: "earlier", seen: first },
      ],
      columns: [{ field: "seen", label: "Seen", kind: "time" }],
      numericFields: new Set(),
    });
    const { container } = render(<RowTable {...props} />);

    expect(screen.getByTitle(first)).toBeTruthy();
    expect(screen.getByTitle(second)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sort by Seen" }));
    expect(visibleRowIds(container)).toEqual(["earlier", "later"]);
  });

  it("activates rows by keyboard, moves focus, names selection controls, and selects by stable ID", () => {
    const onRowActivate = vi.fn();
    const selectedRow = { ...ROWS[0] };
    const { container } = render(<RowTable {...tableProps({ sel: selectedRow, selected: new Set(["row-b"]), bulkEnabled: true, onRowActivate })} />);
    const firstRow = container.querySelector<HTMLTableRowElement>('tr[data-row-id="row-b"]');
    const secondRow = container.querySelector<HTMLTableRowElement>('tr[data-row-id="row-a"]');
    if (!firstRow || !secondRow) throw new Error("Expected stable-ID data rows");

    expect(screen.getByRole("grid")).toBeTruthy();
    expect(firstRow.getAttribute("aria-selected")).toBe("true");
    expect(secondRow.getAttribute("aria-selected")).toBe("false");
    expect(screen.getByRole("checkbox", { name: "Select all rows on this page" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Select row row-b" }).getAttribute("aria-checked")).toBe("true");

    firstRow.focus();
    fireEvent.keyDown(firstRow, { key: "Enter" });
    fireEvent.keyDown(firstRow, { key: " " });
    expect(onRowActivate).toHaveBeenCalledTimes(2);
    expect(onRowActivate).toHaveBeenNthCalledWith(1, ROWS[0]);
    expect(onRowActivate).toHaveBeenNthCalledWith(2, ROWS[0]);

    fireEvent.keyDown(firstRow, { key: "ArrowDown" });
    expect(document.activeElement).toBe(secondRow);
    fireEvent.keyDown(secondRow, { key: "ArrowUp" });
    expect(document.activeElement).toBe(firstRow);
  });

  it.each(CONFIGURED_SORT_SCENARIOS)("sorts the real configured $label", (scenario) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const configuredColumns: RowTableProps["columns"] = PAGE_CONFIGS[scenario.configKey].columns;
    const column = configuredColumns.find((candidate) => candidate.field === scenario.field);
    if (!column) throw new Error(`Expected configured ${scenario.field} column`);

    const { container } = render(<RowTable {...tableProps({ rows: scenario.rows, columns: [column], numericFields: new Set() })} />);
    const sortButton = screen.getByRole("button", { name: `Sort by ${scenario.columnLabel}` });

    fireEvent.click(sortButton);
    expect(visibleRowIds(container)).toEqual(scenario.ascending);
    fireEvent.click(sortButton);
    expect(visibleRowIds(container)).toEqual(scenario.descending);
  });

  it("uses configured subsystem names as stable non-empty health row IDs", () => {
    const health = PAGE_CONFIGS["admin:health"];
    const rows = [{ name: "redis", status: "ok" }, { name: "postgres", status: "ok" }];
    const props = tableProps({ rows, columns: [{ field: "name", label: "Name" }], idField: health.idField });
    const { container, rerender } = render(<RowTable {...props} />);

    expect(health.idField).toBe("name");
    expect(visibleRowIds(container)).toEqual(["redis", "postgres"]);
    expect(visibleRowIds(container).every(Boolean)).toBe(true);

    rerender(<RowTable {...tableProps({ ...props, rows: [...rows].reverse() })} />);
    expect(visibleRowIds(container)).toEqual(["postgres", "redis"]);
  });

  it("keeps group sections and sorts rows within each section", () => {
    const { container } = render(
      <RowTable
        {...tableProps({
          rows: [
            { ...ROWS[0], team: "blue" },
            { ...ROWS[1], team: "blue" },
            { ...ROWS[2], team: "red" },
          ],
          groupBy: "team",
        })}
      />,
    );

    expect(screen.getByRole("rowheader", { name: "blue" })).toBeTruthy();
    expect(screen.getByRole("rowheader", { name: "red" })).toBeTruthy();
    expect(visibleRowIds(container)).toEqual(["row-b", "row-a", "row-c"]);
    fireEvent.click(screen.getByRole("button", { name: "Sort by Score" }));
    expect(visibleRowIds(container)).toEqual(["row-a", "row-b", "row-c"]);
  });

  it("exposes mixed page selection and dispatches selection actions", () => {
    const toggleRow = vi.fn();
    const toggleAll = vi.fn();
    render(<RowTable {...tableProps({ bulkEnabled: true, selected: new Set(["row-b"]), toggleRow, toggleAll })} />);

    const selectAll = screen.getByRole("checkbox", { name: "Select all rows on this page" });
    expect(selectAll.getAttribute("aria-checked")).toBe("mixed");

    fireEvent.click(selectAll);
    expect(toggleAll).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select row row-b" }));
    expect(toggleRow).toHaveBeenCalledWith(ROWS[0]);
  });

  it("renders the description and complete populated values with numeric alignment", () => {
    const longValue = Array.from(
      { length: 3 },
      () => "A populated finding whose complete value remains available even when the column is narrow.",
    ).join(" ");
    render(
      <RowTable
        {...tableProps({
          rows: [{ id: "row-long", name: longValue, score: 1234, seen: "2026-01-01T00:00:00Z" }],
          description: "Review confirmed findings and their evidence.",
        })}
      />,
    );

    expect(screen.getByText("Review confirmed findings and their evidence.")).toBeTruthy();
    const populated = screen.getByText(longValue);
    expect(populated.textContent).toBe(longValue);
    expect(populated.getAttribute("title")).toBe(longValue);
    const scoreCell = screen.getByText("1234").closest("td");
    expect(scoreCell?.getAttribute("style")).toContain("text-align: right");
    expect(screen.getByRole("button", { name: "Sort by Score" }).getAttribute("style")).toContain("text-align: right");
  });

  it.each([
    {
      label: "admin users",
      columns: [
        { field: "username", label: "Username" },
        { field: "email", label: "Email" },
        { field: "status", label: "Status", kind: "status" },
        { field: "team_id", label: "Team ID", kind: "identifier", priority: "low" },
        { field: "last_login_at", label: "Last login", kind: "time", priority: "low" },
        { field: "created_at", label: "Created", kind: "time", priority: "low" },
      ],
      lowPriority: ["team_id", "last_login_at", "created_at"],
      preserved: ["username", "status"],
    },
    {
      label: "admin API keys",
      columns: [
        { field: "key_prefix", label: "Prefix" },
        { field: "role", label: "Role" },
        { field: "label", label: "Label" },
        { field: "created_by", label: "Created by", priority: "low" },
        { field: "created_at", label: "Created", kind: "time", priority: "low" },
        { field: "revoked_at", label: "Revoked", kind: "time" },
      ],
      lowPriority: ["created_by", "created_at"],
      preserved: ["key_prefix", "revoked_at"],
    },
  ] satisfies Array<{ label: string; columns: RowTableProps["columns"]; lowPriority: string[]; preserved: string[] }>)(
    "pairs 1280px hiding metadata on $label headers and cells without hiding primary values",
    ({ columns, lowPriority, preserved }) => {
      const row = Object.fromEntries(columns.map((column) => [column.field, column.field === "status" ? "active" : `${column.field}-value`]));
      const { container } = render(<RowTable {...tableProps({ rows: [row], columns, numericFields: new Set() })} />);
      const headers = Array.from(container.querySelectorAll<HTMLElement>("thead th"));
      const cells = Array.from(container.querySelectorAll<HTMLElement>("tbody td"));

      for (const [index, column] of columns.entries()) {
        const expectedPriority = lowPriority.includes(column.field) ? "low" : undefined;
        expect(headers[index]?.dataset.columnPriority).toBe(expectedPriority);
        expect(cells[index]?.dataset.columnPriority).toBe(expectedPriority);
        expect(headers[index]?.classList.contains("data-table-column-low")).toBe(expectedPriority === "low");
        expect(cells[index]?.classList.contains("data-table-column-low")).toBe(expectedPriority === "low");
      }
      for (const field of preserved) {
        const index = columns.findIndex((column) => column.field === field);
        expect(headers[index]?.classList.contains("data-table-column-low")).toBe(false);
        expect(cells[index]?.classList.contains("data-table-column-low")).toBe(false);
      }
    },
  );

  it("preserves sticky headers, tabular numeric cells, and a non-scrolling inner table container", () => {
    const { container } = render(
      <div className="data-table-scroll">
        <RowTable {...tableProps({ rows: [ROWS[0]] })} />
      </div>,
    );

    const header = container.querySelector("thead");
    expect(header?.classList.contains("[&_th]:sticky")).toBe(true);
    expect(header?.classList.contains("[&_th]:top-0")).toBe(true);
    const scoreCell = screen.getByText("10").closest("td");
    expect(scoreCell?.dataset.numeric).toBe("true");
    expect(scoreCell?.style.fontVariantNumeric).toBe("tabular-nums");
    const tableContainer = container.querySelector('[data-slot="table-container"]');
    expect(tableContainer?.classList.contains("overflow-visible")).toBe(true);
    expect(tableContainer?.classList.contains("overflow-x-auto")).toBe(false);
  });

  it("keeps focusable detail rows named and selectable without treegrid-only expansion attributes", async () => {
    const { container } = render(<RowTable {...tableProps({ rows: ROWS.slice(0, 2) })} />);
    const rows = Array.from(container.querySelectorAll("tbody tr[data-row-id]"));
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.getAttribute("aria-expanded")).toBeNull();
      expect(row.getAttribute("aria-selected")).toBe("false");
      expect(row.getAttribute("tabindex")).toBe("0");
      expect(row.textContent?.trim().length).toBeGreaterThan(0);
    }
    await expectNoAxeViolations(container);
  });
});
