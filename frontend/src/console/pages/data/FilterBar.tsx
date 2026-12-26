/** The DataPage filter/toolbar bar: one control per configured filter
 * (text/select/multi-select/segmented/date-range/numeric-range), the bespoke
 * toolbar slot, page-level action buttons, and the pagination chrome. */

import type { ChangeEvent, JSX, ReactNode } from "react";

import { css } from "../../css";
import type { FilterOptions } from "./useDataRows";
import { asList, asRange, asScalar, filterHasValue, sentenceCase } from "./rows";
import { actionBtn, FILTER_CTL } from "./styles";
import { PAGE_SIZE_OPTIONS } from "./useDataRows";
import type { FilterValue, PageAction, PageFilter } from "./types";

export interface FilterBarProps {
  filters: PageFilter[];
  filterVals: Record<string, FilterValue>;
  setFilter: (name: string, value: string) => void;
  toggleFilter: (name: string, value: string) => void;
  setRangeFilter: (name: string, key: "lo" | "hi", value: string) => void;
  clearFilters: () => void;
  optionsFor: (f: PageFilter) => FilterOptions;
  toolbarExtra?: ReactNode;
  pageActions: PageAction[];
  onPageAction: (a: PageAction) => void;
  actionPending: boolean;
  pagination: boolean;
  paginationLabel: string;
  page: number;
  pageCount: number;
  pageSize: number;
  setPageSize: (size: number) => void;
  total: number;
  visibleCount: number;
  setPage: (n: number) => void;
}

interface FilterChip {
  key: string;
  label: string;
  remove: () => void;
}

const filterField = css("display:flex;flex-direction:column;gap:4px;min-width:140px;flex:1 1 160px;max-width:100%;font-family:var(--font-sans);font-size:var(--text-body,14px);color:var(--text-muted);");
const filterGroup = css("display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap;min-width:0;border:0;margin:0;padding:0;font-family:var(--font-sans);font-size:var(--text-body,14px);color:var(--text-muted);");
const groupLabel = css("padding:0;margin:0 0 4px;font-size:var(--text-body,14px);line-height:var(--line-height-body,1.5);color:var(--text-muted);");
const filterButton = css("min-height:32px;padding:4px 10px;border:1px solid var(--border-soft);border-radius:2px;background:var(--surface-sunk);color:var(--text-muted);font-family:var(--font-sans);font-size:var(--text-body,14px);cursor:pointer;");

export function FilterBar(props: FilterBarProps): JSX.Element {
  const {
    filters, filterVals, setFilter, toggleFilter, setRangeFilter, clearFilters, optionsFor,
    toolbarExtra, pageActions, onPageAction, actionPending,
    pagination, paginationLabel, page, pageCount, pageSize, setPageSize, total, visibleCount, setPage,
  } = props;

  const renderFilter = (filter: PageFilter): JSX.Element => {
    const filterLabel = sentenceCase(filter.label);
    if (filter.type === "date-range" || filter.type === "numeric-range") {
      const range = asRange(filterVals[filter.name]);
      const inputType = filter.type === "date-range" ? "date" : "number";
      return (
        <fieldset key={filter.name} style={filterGroup}>
          <legend style={groupLabel}>{filterLabel}</legend>
          <label style={filterField}>
            <span>From</span>
            <input
              type={inputType}
              value={range.lo}
              onChange={(event: ChangeEvent<HTMLInputElement>) => setRangeFilter(filter.name, "lo", event.target.value)}
              style={css(FILTER_CTL + "min-height:36px;width:100%;")}
            />
          </label>
          <label style={filterField}>
            <span>To</span>
            <input
              type={inputType}
              value={range.hi}
              onChange={(event: ChangeEvent<HTMLInputElement>) => setRangeFilter(filter.name, "hi", event.target.value)}
              style={css(FILTER_CTL + "min-height:36px;width:100%;")}
            />
          </label>
        </fieldset>
      );
    }
    if (filter.type === "segmented") {
      const { options } = optionsFor(filter);
      const current = asScalar(filterVals[filter.name]);
      return (
        <fieldset key={filter.name} style={filterGroup}>
          <legend style={groupLabel}>{filterLabel}</legend>
          <div style={css("display:flex;gap:4px;flex-wrap:wrap;")}>
            {options.map((option) => {
              const on = current === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setFilter(filter.name, on ? "" : option.value)}
                  style={css(`min-height:36px;padding:4px 10px;border:1px solid ${on ? "var(--accent)" : "var(--border-soft)"};border-radius:2px;background:${on ? "color-mix(in srgb,var(--accent) 18%,transparent)" : "var(--surface-sunk)"};color:${on ? "var(--accent)" : "var(--text-muted)"};font-family:var(--font-sans);font-size:var(--text-body,14px);cursor:pointer;`)}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </fieldset>
      );
    }
    if (filter.type === "multi-select") {
      const { options, loading } = optionsFor(filter);
      const selected = asList(filterVals[filter.name]);
      return (
        <fieldset key={filter.name} style={filterGroup}>
          <legend style={groupLabel}>{filterLabel}</legend>
          {loading ? <span style={css("font-size:var(--text-meta,12px);color:var(--text-faint);")}>Loading options…</span> : null}
          <div style={css("display:flex;gap:4px;flex-wrap:wrap;")}>
            {options.map((option) => {
              const on = selected.includes(option.value);
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleFilter(filter.name, option.value)}
                  style={css(`min-height:36px;padding:4px 10px;border:1px solid ${on ? "var(--accent)" : "var(--border-soft)"};border-radius:2px;background:${on ? "color-mix(in srgb,var(--accent) 18%,transparent)" : "var(--surface-sunk)"};color:${on ? "var(--accent)" : "var(--text-muted)"};font-family:var(--font-sans);font-size:var(--text-body,14px);cursor:pointer;`)}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </fieldset>
      );
    }
    if (filter.type === "select") {
      const { options, loading } = optionsFor(filter);
      return (
        <label key={filter.name} style={filterField}>
          <span>{filterLabel}</span>
          <select
            value={asScalar(filterVals[filter.name])}
            onChange={(event: ChangeEvent<HTMLSelectElement>) => setFilter(filter.name, event.target.value)}
            style={css(FILTER_CTL + "min-height:36px;width:100%;cursor:pointer;")}
          >
            <option value="">{loading ? "Loading\u2026" : "All"}</option>
            {options.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
      );
    }
    return (
      <label key={filter.name} style={filterField}>
        <span>{filterLabel}</span>
        <input
          type="search"
          value={asScalar(filterVals[filter.name])}
          onChange={(event: ChangeEvent<HTMLInputElement>) => setFilter(filter.name, event.target.value)}
          placeholder="Contains…"
          style={css(FILTER_CTL + "min-height:36px;width:100%;")}
        />
      </label>
    );
  };

  const chips: FilterChip[] = filters.flatMap((filter): FilterChip[] => {
    const filterLabel = sentenceCase(filter.label);
    const value = filterVals[filter.name];
    if (!filterHasValue(filter, value)) return [];
    if (filter.type === "multi-select") {
      const options = optionsFor(filter).options;
      return asList(value).map((item) => ({
        key: `${filter.name}:${item}`,
        label: `${filterLabel}: ${options.find((option) => option.value === item)?.label ?? item}`,
        remove: () => toggleFilter(filter.name, item),
      }));
    }
    if (filter.type === "date-range" || filter.type === "numeric-range") {
      const range = asRange(value);
      return [{
        key: filter.name,
        label: `${filterLabel}: ${range.lo || "any"} \u2013 ${range.hi || "any"}`,
        remove: () => {
          setRangeFilter(filter.name, "lo", "");
          setRangeFilter(filter.name, "hi", "");
        },
      }];
    }
    const scalar = asScalar(value);
    const optionLabel = optionsFor(filter).options.find((option) => option.value === scalar)?.label ?? scalar;
    return [{ key: filter.name, label: `${filterLabel}: ${optionLabel}`, remove: () => setFilter(filter.name, "") }];
  });

  const start = total === 0 || visibleCount === 0 ? 0 : pagination ? (page - 1) * pageSize + 1 : 1;
  const end = total === 0 ? 0 : pagination ? Math.min(total, (page - 1) * pageSize + visibleCount) : visibleCount;

  return (
    <section aria-label="Record filters and pagination" style={css("flex:0 0 auto;display:flex;flex-direction:column;border-bottom:1px solid var(--border-soft);font-family:var(--font-sans);")}>
      {filters.length > 0 || toolbarExtra || pageActions.length > 0 ? (
      <div style={css("display:flex;align-items:flex-end;gap:12px;padding:12px;flex-wrap:wrap;")}>
        {filters.map(renderFilter)}
        {toolbarExtra ? <div style={css("display:flex;align-items:center;gap:8px;flex-wrap:wrap;")}>{toolbarExtra}</div> : null}
        {pageActions.length > 0 ? (
          <div role="group" aria-label="Page actions" style={css("display:flex;align-items:center;gap:8px;flex-wrap:wrap;")}>
            {pageActions.map((action) => (
              <button
                key={action.label}
                type="button"
                onClick={() => onPageAction(action)}
                disabled={actionPending}
                style={actionBtn(action, "6px 12px")}
              >
                {action.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      ) : null}
      {chips.length > 0 ? (
        <div style={css("display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:0 12px 12px;")}>
          <span style={css("font-size:var(--text-meta,12px);color:var(--text-faint);")}>Active filters</span>
          {chips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={chip.remove}
              aria-label={`Remove filter ${chip.label}`}
              style={css("min-height:32px;display:inline-flex;align-items:center;gap:8px;padding:4px 10px;border:1px solid var(--accent);border-radius:2px;background:color-mix(in srgb,var(--accent) 10%,transparent);color:var(--text-primary);font-size:var(--text-body,14px);cursor:pointer;overflow-wrap:anywhere;text-align:left;")}
            >
              <span>{chip.label}</span><span aria-hidden="true">×</span>
            </button>
          ))}
          <button type="button" onClick={clearFilters} style={filterButton}>Clear all</button>
        </div>
      ) : null}
      <div style={css("display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:8px 12px;border-top:1px solid var(--border-faint);")}>
        <span role="status" aria-live="polite" style={css("font-size:var(--text-body,14px);color:var(--text-muted);font-variant-numeric:tabular-nums;")}>
          {total === 0 ? "0 results" : `Showing ${start}\u2013${end} of ${total}`}
        </span>
        {pagination ? (
          <nav aria-label={paginationLabel} style={css("display:flex;align-items:center;gap:8px;flex-wrap:wrap;")}>
            <label style={css("display:flex;align-items:center;gap:8px;font-size:var(--text-body,14px);color:var(--text-muted);")}>
              <span>Rows per page</span>
              <select
                value={pageSize}
                onChange={(event: ChangeEvent<HTMLSelectElement>) => setPageSize(Number(event.target.value))}
                style={css(FILTER_CTL + "min-height:36px;cursor:pointer;")}
              >
                {PAGE_SIZE_OPTIONS.map((size) => <option key={size} value={size}>{size}</option>)}
              </select>
            </label>
            <button type="button" onClick={() => setPage(Math.max(1, page - 1))} disabled={page <= 1} style={filterButton}>
              Previous page
            </button>
            <span style={css("font-size:var(--text-body,14px);color:var(--text-muted);font-variant-numeric:tabular-nums;")}>
              Page {page} of {pageCount}
            </span>
            <button type="button" onClick={() => setPage(Math.min(pageCount, page + 1))} disabled={page >= pageCount} style={filterButton}>
              Next page
            </button>
          </nav>
        ) : null}
      </div>
    </section>
  );
}
