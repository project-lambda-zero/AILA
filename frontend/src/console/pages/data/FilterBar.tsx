/** The DataPage filter/toolbar bar: one stock control per configured filter
 * (text/select/multi-select/segmented/date-range/numeric-range), the bespoke
 * toolbar slot, and page-level action buttons. Pagination lives below the
 * table in DataPagination. */

import { useId } from "react";
import type { ChangeEvent, JSX, ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";

import type { FilterOptions } from "./useDataRows";
import { asList, asRange, asScalar } from "./rows";
import type { FilterValue, PageAction, PageFilter } from "./types";

export interface FilterBarProps {
  filters: PageFilter[];
  filterVals: Record<string, FilterValue>;
  setFilter: (name: string, value: string) => void;
  toggleFilter: (name: string, value: string) => void;
  setRangeFilter: (name: string, key: "lo" | "hi", value: string) => void;
  clearFilters: () => void;
  activeFilterCount: number;
  optionsFor: (f: PageFilter) => FilterOptions;
  toolbarExtra?: ReactNode;
  pageActions: PageAction[];
  onPageAction: (a: PageAction) => void;
  actionPending: boolean;
}

export function FilterBar(props: FilterBarProps): JSX.Element {
  const {
    filters, filterVals, setFilter, toggleFilter, setRangeFilter, clearFilters, activeFilterCount, optionsFor,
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
            <div className="data-filter-endpoint grid min-w-0 gap-1">
              <Label htmlFor={`${controlId}-from`}>From</Label>
              <Input
                id={`${controlId}-from`}
                type={inputType}
                aria-label={`${f.label} from`}
                value={r.lo}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setRangeFilter(f.name, "lo", event.target.value)}
              />
            </div>
            <span className="data-filter-range-separator self-end pb-2" aria-hidden="true">–</span>
            <div className="data-filter-endpoint grid min-w-0 gap-1">
              <Label htmlFor={`${controlId}-to`}>To</Label>
              <Input
                id={`${controlId}-to`}
                type={inputType}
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
          <ButtonGroup className="data-filter-options max-w-full flex-wrap" aria-label={`${f.label} options`}>
            {options.map((option) => {
              const on = cur === option.value;
              return (
                <Button
                  key={option.value}
                  type="button"
                  variant={on ? "default" : "outline"}
                  aria-pressed={on}
                  onClick={() => setFilter(f.name, on ? "" : option.value)}
                >
                  {option.label}
                </Button>
              );
            })}
          </ButtonGroup>
        </div>
      );
    }
    if (f.type === "multi-select") {
      const { options, loading } = optionsFor(f);
      const sel = asList(filterVals[f.name]);
      return (
        <div key={f.name} className="data-filter-range" role="group" aria-label={f.label}>
          <span className="data-filter-label">{f.label}</span>
          {loading ? <span className="data-filter-loading inline-flex min-h-8 items-center gap-2 text-sm text-muted-foreground" role="status"><Spinner aria-hidden="true" />Loading…</span> : null}
          <ButtonGroup className="data-filter-options max-w-full flex-wrap" aria-label={`${f.label} options`}>
            {options.map((option) => {
              const on = sel.includes(option.value);
              return (
                <Button
                  key={option.value}
                  type="button"
                  variant={on ? "default" : "outline"}
                  aria-pressed={on}
                  onClick={() => toggleFilter(f.name, option.value)}
                >
                  {option.label}
                </Button>
              );
            })}
          </ButtonGroup>
        </div>
      );
    }
    if (f.type === "select") {
      const { options, loading } = optionsFor(f);
      const allLabel = loading ? "Loading…" : `All ${f.label}`;
      return (
        <div key={f.name} className="data-filter-label data-filter-field grid min-w-0 gap-1">
          <Label htmlFor={controlId}>{f.label}</Label>
          <Select
            items={[{ value: "", label: allLabel }, ...options]}
            value={asScalar(filterVals[f.name])}
            onValueChange={(value: string | null) => setFilter(f.name, value ?? "")}
          >
            <SelectTrigger id={controlId} aria-label={f.label} className="data-filter-control w-full min-w-36">
              <SelectValue placeholder={allLabel} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="">{allLabel}</SelectItem>
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      );
    }
    return (
      <div key={f.name} className="data-filter-label data-filter-field grid min-w-0 gap-1">
        <Label htmlFor={controlId}>{f.label}</Label>
        <Input
          id={controlId}
          type="text"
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
      {activeFilterCount > 0 ? (
        <Button type="button" variant="ghost" size="sm" onClick={clearFilters} aria-label={`Clear all ${activeFilterCount} filters`}>
          Clear all filters ({activeFilterCount})
        </Button>
      ) : null}
      <span aria-hidden="true" className="flex-1" />
      {toolbarExtra}
      {pageActions.length > 0 ? (
        <ButtonGroup className="data-page-actions max-w-full flex-wrap" aria-label="Page actions">
          {pageActions.map((action) => (
            <Button
              key={action.label}
              type="button"
              variant={action.destructive ? "destructive" : "outline"}
              onClick={() => onPageAction(action)}
              disabled={actionPending}
            >
              {action.label}
            </Button>
          ))}
        </ButtonGroup>
      ) : null}
    </div>
  );
}
