// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FilterBar } from "./FilterBar";
import type { FilterBarProps } from "./FilterBar";

function filterBarProps(overrides: Partial<FilterBarProps> = {}): FilterBarProps {
  return {
    filters: [
      { name: "created_at", label: "Created", type: "date-range" },
      { name: "score", label: "Score", type: "numeric-range" },
    ],
    filterVals: {
      created_at: { lo: "2026-01-01", hi: "2026-01-31" },
      score: { lo: "1", hi: "9" },
    },
    setFilter: vi.fn(),
    toggleFilter: vi.fn(),
    setRangeFilter: vi.fn(),
    clearFilters: vi.fn(),
    activeFilterCount: 0,
    optionsFor: () => ({ options: [], loading: false }),
    pageActions: [],
    onPageAction: vi.fn(),
    actionPending: false,
    ...overrides,
  };
}

afterEach(cleanup);

describe("FilterBar controls", () => {
  it("keeps each group label above an indivisible From/separator/To grid", () => {
    const setRangeFilter = vi.fn();
    render(<FilterBar {...filterBarProps({ setRangeFilter })} />);

    for (const label of ["Created", "Score"]) {
      const group = screen.getByRole("group", { name: label });
      const endpoints = group.querySelector(":scope > .data-filter-range-endpoints");
      expect(group.classList.contains("data-filter-range-stacked")).toBe(true);
      expect(group.firstElementChild?.textContent).toBe(label);
      expect(endpoints?.children).toHaveLength(3);

      const from = within(group).getByLabelText(`${label} from`);
      const to = within(group).getByLabelText(`${label} to`);
      expect(endpoints?.children[0]?.contains(from)).toBe(true);
      expect(endpoints?.children[2]?.contains(to)).toBe(true);
      expect(within(group).getByText("From")).toBeTruthy();
      expect(within(group).getByText("To")).toBeTruthy();
      expect(endpoints?.children[1]?.textContent).toBe("\u2013");
      expect(endpoints?.children[1]?.getAttribute("aria-hidden")).toBe("true");
    }

    fireEvent.change(screen.getByLabelText("Score from"), { target: { value: "3" } });
    expect(setRangeFilter).toHaveBeenCalledWith("score", "lo", "3");
  });

  it("preserves text, select, segmented, and multi-select behavior", async () => {
    const setFilter = vi.fn();
    const toggleFilter = vi.fn();
    render(
      <FilterBar
        {...filterBarProps({
          filters: [
            { name: "query", label: "Search", type: "text" },
            {
              name: "status", label: "Status", type: "select",
              options: [{ value: "active", label: "Active" }, { value: "closed", label: "Closed" }],
            },
            {
              name: "priority", label: "Priority", type: "segmented",
              options: [{ value: "high", label: "High" }, { value: "low", label: "Low" }],
            },
            {
              name: "tags", label: "Tags", type: "multi-select",
              options: [{ value: "one", label: "One" }, { value: "two", label: "Two" }],
            },
          ],
          filterVals: { query: "", status: "", priority: "", tags: ["one"] },
          setFilter,
          toggleFilter,
          optionsFor: (filter) => ({ options: filter.options ?? [], loading: false }),
        })}
      />,
    );

    const user = userEvent.setup();
    fireEvent.change(screen.getByRole("textbox", { name: "Search" }), { target: { value: "needle" } });
    expect(setFilter).toHaveBeenCalledWith("query", "needle");
    await user.click(screen.getByRole("combobox", { name: "Status" }));
    await user.click(await screen.findByRole("option", { name: "Active" }));
    expect(setFilter).toHaveBeenCalledWith("status", "active");
    fireEvent.click(screen.getByRole("button", { name: "High" }));
    expect(setFilter).toHaveBeenCalledWith("priority", "high");
    expect(screen.getByRole("button", { name: "One" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Two" }));
    expect(toggleFilter).toHaveBeenCalledWith("tags", "two");
  });

  it("clears every active category through one action", () => {
    const clearFilters = vi.fn();
    render(<FilterBar {...filterBarProps({ clearFilters, activeFilterCount: 2 })} />);
    fireEvent.click(screen.getByRole("button", { name: "Clear all 2 filters" }));
    expect(clearFilters).toHaveBeenCalledOnce();
  });

  it("renders page actions and toolbar extras without filters and disables pending actions", () => {
    const onPageAction = vi.fn();
    const action = { label: "Reprobe", method: "POST", endpoint: "/records/reprobe" } as const;
    const { rerender } = render(
      <FilterBar
        {...filterBarProps({
          filters: [],
          filterVals: {},
          pageActions: [action],
          onPageAction,
          toolbarExtra: <span>Toolbar extra</span>,
        })}
      />,
    );

    expect(screen.getByText("Toolbar extra")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reprobe" }));
    expect(onPageAction).toHaveBeenCalledWith(action);

    rerender(
      <FilterBar
        {...filterBarProps({
          filters: [], filterVals: {}, pageActions: [action], onPageAction, actionPending: true,
          toolbarExtra: <span>Toolbar extra</span>,
        })}
      />,
    );
    expect((screen.getByRole("button", { name: "Reprobe" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
