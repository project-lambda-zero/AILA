/** The DataPage filter/toolbar bar: one control per configured filter
 * (text/select/multi-select/segmented/date-range/numeric-range), the bespoke
 * toolbar slot, page-level action buttons, and the pagination chrome. */

import type { ChangeEvent, JSX, ReactNode } from "react";

import type { FilterOptions } from "./useDataRows";
import { asList, asRange, asScalar } from "./rows";
import type { FilterValue, PageAction, PageFilter } from "./types";

export interface FilterBarProps {
  filters: PageFilter[];
  filterVals: Record<string, FilterValue>;
  setFilter: (name: string, value: string) => void;
  toggleFilter: (name: string, value: string) => void;
  setRangeFilter: (name: string, key: "lo" | "hi", value: string) => void;
  optionsFor: (f: PageFilter) => FilterOptions;
  toolbarExtra?: ReactNode;
  pageActions: PageAction[];
  onPageAction: (a: PageAction) => void;
  actionPending: boolean;
  pagination: boolean;
  page: number;
  pageCount: number;
  total: number;
  setPage: (n: number) => void;
}

export function FilterBar(props: FilterBarProps): JSX.Element {
  const {
    filters, filterVals, setFilter, toggleFilter, setRangeFilter, optionsFor,
    toolbarExtra, pageActions, onPageAction, actionPending,
    pagination, page, pageCount, total, setPage,
  } = props;

  const renderFilter = (f: PageFilter): JSX.Element => {
    if (f.type === "date-range" || f.type === "numeric-range") {
      const r = asRange(filterVals[f.name]);
      const inputType = f.type === "date-range" ? "date" : "number";
      return (
        <div key={f.name} className="data-filter-range data-filter-range-stacked" role="group" aria-label={f.label}>
          <span className="data-filter-label">{f.label}</span>
          <div className="data-filter-range-endpoints">
            <label className="data-filter-label">
              <span>From</span>
              <input
                className="data-filter-control"
                type={inputType}
                aria-label={`${f.label} from`}
                value={r.lo}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setRangeFilter(f.name, "lo", event.target.value)}
              />
            </label>
            <span className="data-filter-range-separator" aria-hidden="true">{"\u2013"}</span>
            <label className="data-filter-label">
              <span>To</span>
              <input
                className="data-filter-control"
                type={inputType}
                aria-label={`${f.label} to`}
                value={r.hi}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setRangeFilter(f.name, "hi", event.target.value)}
              />
            </label>
          </div>
        </div>
      );
    }
    if (f.type === "segmented") {
      const { options } = optionsFor(f);
      const cur = asScalar(filterVals[f.name]);
      return (
        <div key={f.name} className="data-filter-range" role="group" aria-label={f.label}>
          <span className="data-filter-label">{f.label}</span>
          {options.map((option) => {
            const on = cur === option.value;
            return (
              <button
                key={option.value}
                type="button"
                className={`data-filter-control ${on ? "button-primary" : "button-ghost"}`}
                aria-pressed={on}
                onClick={() => setFilter(f.name, on ? "" : option.value)}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      );
    }
    if (f.type === "multi-select") {
      const { options, loading } = optionsFor(f);
      const sel = asList(filterVals[f.name]);
      return (
        <div key={f.name} className="data-filter-range" role="group" aria-label={f.label}>
          <span className="data-filter-label">{f.label}</span>
          {loading ? <span className="data-filter-label">Loading{"\u2026"}</span> : null}
          {options.map((option) => {
            const on = sel.includes(option.value);
            return (
              <button
                key={option.value}
                type="button"
                className={`data-filter-control ${on ? "button-primary" : "button-ghost"}`}
                aria-pressed={on}
                onClick={() => toggleFilter(f.name, option.value)}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      );
    }
    if (f.type === "select") {
      const { options, loading } = optionsFor(f);
      return (
        <label key={f.name} className="data-filter-label">
          <span>{f.label}</span>
          <select
            className="data-filter-control"
            aria-label={f.label}
            value={asScalar(filterVals[f.name])}
            onChange={(event: ChangeEvent<HTMLSelectElement>) => setFilter(f.name, event.target.value)}
          >
            <option value="">{loading ? "Loading\u2026" : `All ${f.label}`}</option>
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      );
    }
    return (
      <label key={f.name} className="data-filter-label">
        <span>{f.label}</span>
        <input
          className="data-filter-control"
          type="text"
          aria-label={f.label}
          value={asScalar(filterVals[f.name])}
          onChange={(event: ChangeEvent<HTMLInputElement>) => setFilter(f.name, event.target.value)}
          placeholder={f.label}
        />
      </label>
    );
  };

  return (
    <div className="data-filter-bar">
      {filters.length > 0 ? <span className="data-filter-label">Filter</span> : null}
      {filters.map(renderFilter)}
      <span aria-hidden="true" style={{ flex: 1 }} />
      {toolbarExtra}
      {pageActions.map((action) => (
        <button
          key={action.label}
          type="button"
          className={`data-filter-control ${action.destructive ? "button-danger" : "button-ghost"}`}
          onClick={() => onPageAction(action)}
          disabled={actionPending}
        >
          {action.label}
        </button>
      ))}
      {pagination ? (
        <span className="data-pagination">
          <button
            type="button"
            className="data-filter-control button-ghost"
            onClick={() => setPage(Math.max(1, page - 1))}
            disabled={page <= 1}
          >
            Previous
          </button>
          <span>
            Page {page} of {pageCount} {"\u00b7"} {total} {total === 1 ? "record" : "records"}
          </span>
          <button
            type="button"
            className="data-filter-control button-ghost"
            onClick={() => setPage(page + 1)}
            disabled={page >= pageCount}
          >
            Next
          </button>
        </span>
      ) : null}
    </div>
  );
}
