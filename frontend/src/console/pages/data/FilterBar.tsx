/** The DataPage filter/toolbar bar: one Carbon control per configured filter
 * (text/select/multi-select/segmented/date-range/numeric-range), the bespoke
 * toolbar slot, and page-level action buttons. Pagination lives below the
 * table in DataPagination. */

import { useId } from "react";
import type { ChangeEvent, JSX, ReactNode } from "react";

import { Button, ButtonSet, InlineLoading, Select, SelectItem, TextInput } from "@carbon/react";

import type { FilterOptions } from "./useDataRows";
import { asList, asRange, asScalar } from "./rows";
import type { FilterValue, PageAction, PageFilter } from "./types";
import "./CarbonTable.css";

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
}

export function FilterBar(props: FilterBarProps): JSX.Element {
  const {
    filters, filterVals, setFilter, toggleFilter, setRangeFilter, optionsFor,
    toolbarExtra, pageActions, onPageAction, actionPending,
  } = props;
  const idPrefix = useId();
  if (filters.length === 0 && !toolbarExtra && pageActions.length === 0) return <></>;

  const renderFilter = (f: PageFilter): JSX.Element => {
    const controlId = `${idPrefix}-${f.name}`;
    if (f.type === "date-range" || f.type === "numeric-range") {
      const r = asRange(filterVals[f.name]);
      const inputType = f.type === "date-range" ? "date" : "number";
      return (
        <div key={f.name} className="data-filter-range data-filter-range-stacked" role="group" aria-label={f.label}>
          <span className="data-filter-label">{f.label}</span>
          <div className="data-filter-range-endpoints">
            <div className="data-filter-endpoint">
              <TextInput
                id={`${controlId}-from`}
                type={inputType}
                size="md"
                labelText="From"
                aria-label={`${f.label} from`}
                value={r.lo}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setRangeFilter(f.name, "lo", event.target.value)}
              />
            </div>
            <span className="data-filter-range-separator" aria-hidden="true">{"\u2013"}</span>
            <div className="data-filter-endpoint">
              <TextInput
                id={`${controlId}-to`}
                type={inputType}
                size="md"
                labelText="To"
                aria-label={`${f.label} to`}
                value={r.hi}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setRangeFilter(f.name, "hi", event.target.value)}
              />
            </div>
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
          <ButtonSet className="data-filter-options">
            {options.map((option) => {
              const on = cur === option.value;
              return (
                <Button
                  key={option.value}
                  type="button"
                  size="md"
                  kind={on ? "primary" : "ghost"}
                  aria-pressed={on}
                  onClick={() => setFilter(f.name, on ? "" : option.value)}
                >
                  {option.label}
                </Button>
              );
            })}
          </ButtonSet>
        </div>
      );
    }
    if (f.type === "multi-select") {
      const { options, loading } = optionsFor(f);
      const sel = asList(filterVals[f.name]);
      return (
        <div key={f.name} className="data-filter-range" role="group" aria-label={f.label}>
          <span className="data-filter-label">{f.label}</span>
          {loading ? <InlineLoading className="data-filter-loading" status="active" description="Loading…" /> : null}
          <ButtonSet className="data-filter-options">
            {options.map((option) => {
              const on = sel.includes(option.value);
              return (
                <Button
                  key={option.value}
                  type="button"
                  size="md"
                  kind={on ? "primary" : "ghost"}
                  aria-pressed={on}
                  onClick={() => toggleFilter(f.name, option.value)}
                >
                  {option.label}
                </Button>
              );
            })}
          </ButtonSet>
        </div>
      );
    }
    if (f.type === "select") {
      const { options, loading } = optionsFor(f);
      return (
        <Select
          key={f.name}
          id={controlId}
          className="data-filter-label"
          size="md"
          labelText={f.label}
          aria-label={f.label}
          value={asScalar(filterVals[f.name])}
          onChange={(event: ChangeEvent<HTMLSelectElement>) => setFilter(f.name, event.target.value)}
        >
          <SelectItem value="" text={loading ? "Loading…" : `All ${f.label}`} />
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value} text={option.label} />
          ))}
        </Select>
      );
    }
    return (
      <div key={f.name} className="data-filter-label data-filter-field">
        <TextInput
          id={controlId}
          type="text"
          size="md"
          labelText={f.label}
          aria-label={f.label}
          value={asScalar(filterVals[f.name])}
          onChange={(event: ChangeEvent<HTMLInputElement>) => setFilter(f.name, event.target.value)}
          placeholder={f.label}
        />
      </div>
    );
  };

  return (
    <div className="data-filter-bar">
      {filters.length > 0 ? <span className="data-filter-label">Filter</span> : null}
      {filters.map(renderFilter)}
      <span aria-hidden="true" style={{ flex: 1 }} />
      {toolbarExtra}
      {pageActions.length > 0 ? (
        <div className="data-page-actions" role="group" aria-label="Page actions">
          {pageActions.map((action) => (
            <Button
              key={action.label}
              type="button"
              size="md"
              kind={action.destructive ? "danger--ghost" : "ghost"}
              onClick={() => onPageAction(action)}
              disabled={actionPending}
            >
              {action.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
