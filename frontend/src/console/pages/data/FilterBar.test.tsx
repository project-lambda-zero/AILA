// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
    optionsFor: () => ({ options: [], loading: false }),
    pageActions: [],
    onPageAction: vi.fn(),
    actionPending: false,
    pagination: false,
    page: 1,
    pageCount: 1,
    total: 0,
    setPage: vi.fn(),
    ...overrides,
  };
}

afterEach(cleanup);

describe("FilterBar range structure", () => {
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
      expect(from.closest("label")?.parentElement).toBe(endpoints);
      expect(to.closest("label")?.parentElement).toBe(endpoints);
      expect(from.closest("label")?.textContent).toContain("From");
      expect(to.closest("label")?.textContent).toContain("To");
      expect(endpoints?.children[1]?.textContent).toBe("\u2013");
      expect(endpoints?.children[1]?.getAttribute("aria-hidden")).toBe("true");
    }

    fireEvent.change(screen.getByLabelText("Score from"), { target: { value: "3" } });
    expect(setRangeFilter).toHaveBeenCalledWith("score", "lo", "3");
  });
});
