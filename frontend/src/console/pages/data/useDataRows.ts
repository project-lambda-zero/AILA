/** List-side state for DataPage: parent scope, validated restorable filters,
 * allowlisted sorting, pagination, and bounded row queries. */

import { useEffect, useMemo, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";

import { apiFetch, apiFetchEnvelope } from "../../../api/client";
import { fetchFieldOptions } from "../../../api/mutations";
import type { FieldOption } from "../../../api/mutations";
import { asRecord, readNum } from "../../../api/parse";
import {
  asList,
  asRange,
  deriveOptions,
  envelopeTotal,
  filterHasValue,
  matchFilter,
  serverFilterQuery,
  toRows,
} from "./rows";
import type { DataRow, FilterValue, PageColumn, PageFilter, PageListConfig, SortState } from "./types";

export const PAGE_SIZE = 50;
export const PAGE_SIZE_CHOICES = [25, 50, 100] as const;
/** Client-only collection scans are an explicit bounded fallback, never an
 * unbounded polling burst. Five 200-row pages are fetched four at a time. */
const FULL_PAGE = 200;
const FULL_SCAN_MAX_ROWS = 1000;
const FULL_SCAN_CONCURRENCY = 4;

export interface FilterOptions {
  options: FieldOption[];
  loading: boolean;
}

export interface DataRows {
  endpoint: string;
  activeScope: string;
  scopeParents: DataRow[];
  setScope: (id: string) => void;
  isLoading: boolean;
  isFetching: boolean;
  isPlaceholderData: boolean;
  isError: boolean;
  error: Error | null;
  allRows: DataRow[];
  rows: DataRow[];
  total: number;
  columns: PageColumn[];
  numericFields: Set<string>;
  page: number;
  pageSize: number;
  pageCount: number;
  setPage: Dispatch<SetStateAction<number>>;
  setPageSize: (size: number) => void;
  filterVals: Record<string, FilterValue>;
  setFilter: (name: string, value: string) => void;
  toggleFilter: (name: string, value: string) => void;
  setRangeFilter: (name: string, key: "lo" | "hi", value: string) => void;
  clearFilters: () => void;
  activeFilterCount: number;
  sort: SortState | null;
  cycleSort: (field: string) => void;
  sortScope: "server" | "client" | "disabled";
  scanTruncated: boolean;
  optionsFor: (f: PageFilter) => FilterOptions;
}

function initialFilters(filters: PageFilter[]): Record<string, FilterValue> {
  const init: Record<string, FilterValue> = {};
  for (const f of filters) {
    if (f.defaultValue != null && (f.type === "text" || f.type === "select" || f.type === "segmented")) {
      init[f.name] = f.defaultValue;
    }
  }
  return init;
}

interface StoredView {
  filters: Record<string, FilterValue>;
  sort: SortState | null;
  page: number;
  pageSize: number;
}

/** Validate the URL view against the declared control types and numeric
 * choices. Unknown filter names and malformed values never reach a request. */
function readStoredView(viewKey: string | undefined, config: PageListConfig): StoredView {
  const filters = config.filters ?? [];
  const fallback: StoredView = { filters: initialFilters(filters), sort: null, page: 1, pageSize: PAGE_SIZE };
  if (!viewKey || typeof window === "undefined") return fallback;
  const raw = new URLSearchParams(window.location.search).get(`dp_${viewKey}`);
  if (!raw) return fallback;
  try {
    const value = asRecord(JSON.parse(raw));
    if (!value) return fallback;
    const storedFilters = asRecord(value.filters);
    const validFilters = { ...fallback.filters };
    for (const filter of filters) {
      const candidate = storedFilters?.[filter.name];
      if (filter.type === "multi-select") {
        if (Array.isArray(candidate) && candidate.every((entry) => typeof entry === "string")) validFilters[filter.name] = candidate;
      } else if (filter.type === "date-range" || filter.type === "numeric-range") {
        const range = asRecord(candidate);
        if (range && typeof range.lo === "string" && typeof range.hi === "string") validFilters[filter.name] = { lo: range.lo, hi: range.hi };
      } else if (typeof candidate === "string") {
        validFilters[filter.name] = candidate;
      }
    }
    const sortRecord = asRecord(value.sort);
    const sortColumn = typeof sortRecord?.field === "string"
      ? config.columns.find((column) => column.field === sortRecord.field)
      : undefined;
    const sortAllowed = sortColumn !== undefined && (!config.serverSort
      || config.serverSort.fields.includes(sortColumn.serverSortField ?? sortColumn.field));
    const sort: SortState | null = sortAllowed && sortColumn && sortRecord
      && (sortRecord.direction === "ascending" || sortRecord.direction === "descending")
      ? { field: sortColumn.field, direction: sortRecord.direction }
      : null;
    const page = typeof value.page === "number" && Number.isInteger(value.page) && value.page > 0 ? value.page : 1;
    const pageSize = typeof value.pageSize === "number"
      && (PAGE_SIZE_CHOICES as readonly number[]).includes(value.pageSize) ? value.pageSize : PAGE_SIZE;
    return { filters: validFilters, sort, page, pageSize };
  } catch {
    return fallback;
  }
}

export function useDataRows(config: PageListConfig, viewKey?: string): DataRows {
  const filters = config.filters ?? [];
  const [initialView] = useState(() => readStoredView(viewKey, config));
  const scopeFrom = config.scopeFrom;
  const scopeQ = useQuery({
    queryKey: ["datapage-scope", scopeFrom?.endpoint ?? ""],
    queryFn: ({ signal }) => apiFetch<unknown>(scopeFrom?.endpoint ?? "", { signal }),
    enabled: Boolean(scopeFrom),
    retry: false,
  });
  const scopeIdField = scopeFrom?.idField ?? "id";
  const scopeParents = useMemo(
    () => (scopeFrom ? toRows(scopeQ.data, scopeFrom.endpoint.includes("items") ? "items" : undefined) : []),
    [scopeFrom, scopeQ.data],
  );
  const [scopeSel, setScopeSel] = useState("");
  const activeScope = scopeFrom ? scopeSel || String(scopeParents[0]?.[scopeIdField] ?? "") : "";
  const scopedEndpoint = !scopeFrom
    ? config.endpoint
    : !activeScope
      ? ""
      : config.endpoint.includes("{scope}")
        ? config.endpoint.replace("{scope}", encodeURIComponent(activeScope))
        : `${config.endpoint}?${scopeFrom.param ?? "id"}=${encodeURIComponent(activeScope)}`;
  const waitingForScope = Boolean(scopeFrom) && !scopedEndpoint && scopeQ.isLoading;

  const pagination = Boolean(config.pagination);
  const offsetParams = config.paginationParams === "offset";
  const [page, setPage] = useState<number>(initialView.page);
  const [pageSize, setPageSizeState] = useState<number>(initialView.pageSize);
  const [sort, setSort] = useState<SortState | null>(initialView.sort ?? config.defaultSort ?? null);
  const setScope = (id: string): void => {
    setScopeSel(id);
    setPage(1);
  };
  const setPageSize = (size: number): void => {
    if (!(PAGE_SIZE_CHOICES as readonly number[]).includes(size)) return;
    setPageSizeState(size);
    setPage(1);
  };

  const [filterVals, setFilterVals] = useState<Record<string, FilterValue>>(() => initialView.filters);
  const setFilter = (name: string, value: string): void => {
    setFilterVals((cur) => ({ ...cur, [name]: value }));
    setPage(1);
  };
  const toggleFilter = (name: string, value: string): void => {
    setFilterVals((cur) => {
      const set = new Set(asList(cur[name]));
      if (set.has(value)) set.delete(value);
      else set.add(value);
      return { ...cur, [name]: [...set] };
    });
    setPage(1);
  };
  const setRangeFilter = (name: string, key: "lo" | "hi", value: string): void => {
    setFilterVals((cur) => ({ ...cur, [name]: { ...asRange(cur[name]), [key]: value } }));
    setPage(1);
  };
  const clearFilters = (): void => {
    setFilterVals(initialFilters(filters));
    setPage(1);
  };
  const activeFilterCount = filters.filter((filter) => filterHasValue(filter, filterVals[filter.name])).length;
  const clientFilterActive = filters.some((f) => !f.server && filterHasValue(f, filterVals[f.name]));
  const fetchAllPages = Boolean(config.fetchAllPages) || (pagination && clientFilterActive);
  const serverPaged = pagination && !fetchAllPages;
  const sortScope = !serverPaged ? "client" : config.serverSort ? "server" : "disabled";
  const sortFieldAllowed = (field: string): boolean => Boolean(config.serverSort?.fields.includes(field)
    || config.columns.some((column) => column.field === field && column.serverSortField && config.serverSort?.fields.includes(column.serverSortField)));
  const cycleSort = (field: string): void => {
    if (sortScope === "disabled" || (sortScope === "server" && !sortFieldAllowed(field))) return;
    setSort((current) => {
      if (!current || current.field !== field) return { field, direction: "ascending" };
      return current.direction === "ascending" ? { field, direction: "descending" } : null;
    });
    setPage(1);
  };

  const [debouncedVals, setDebouncedVals] = useState<Record<string, FilterValue>>(() => initialView.filters);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedVals(filterVals), 250);
    return () => clearTimeout(timer);
  }, [filterVals]);
  const serverQS = useMemo(() => serverFilterQuery(filters, debouncedVals), [filters, debouncedVals]);
  const activeServerSort = sortScope === "server" && sort && sortFieldAllowed(sort.field) ? sort : null;
  const sortQS = activeServerSort
    ? `sort_by=${encodeURIComponent(config.columns.find((column) => column.field === activeServerSort.field)?.serverSortField ?? activeServerSort.field)}&order=${activeServerSort.direction === "ascending" ? "asc" : "desc"}`
    : "";
  const endpoint = [serverQS, sortQS].filter(Boolean).join("&");
  const resolvedEndpoint = endpoint && scopedEndpoint
    ? `${scopedEndpoint}${scopedEndpoint.includes("?") ? "&" : "?"}${endpoint}`
    : scopedEndpoint;

  // Restore validated operational views in copied URLs without disturbing the
  // shell's routing/workstream parameters.
  useEffect(() => {
    if (!viewKey || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const param = `dp_${viewKey}`;
    const hasView = activeFilterCount > 0 || sort !== null || page !== 1 || pageSize !== PAGE_SIZE;
    if (hasView) url.searchParams.set(param, JSON.stringify({ filters: filterVals, sort, page, pageSize }));
    else url.searchParams.delete(param);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, [viewKey, filterVals, activeFilterCount, sort, page, pageSize]);

  const optionFilters = useMemo(() => filters.filter((f) => f.optionsFrom), [filters]);
  const optionResults = useQueries({
    queries: optionFilters.map((f) => ({
      queryKey: ["filter-options", f.optionsFrom ?? "", f.optionsValueField ?? "", f.optionsLabelField ?? ""],
      queryFn: (): Promise<FieldOption[]> =>
        fetchFieldOptions({ endpoint: f.optionsFrom, valueField: f.optionsValueField, labelField: f.optionsLabelField }),
      staleTime: 30_000,
    })),
  });

  const itemsKey = config.itemsKey ?? "items";
  const fetchPage = serverPaged ? page : 1;
  const q = useQuery({
    queryKey: ["datapage", resolvedEndpoint, fetchPage, fetchAllPages ? "bounded-all" : "page", pageSize],
    queryFn: async ({ signal }) => {
      const pageUrl = (n: number, size: number): string => {
        const sep = resolvedEndpoint.includes("?") ? "&" : "?";
        return offsetParams
          ? `${resolvedEndpoint}${sep}offset=${(n - 1) * size}&limit=${size}`
          : `${resolvedEndpoint}${sep}page=${n}&page_size=${size}`;
      };
      const fetchJson = offsetParams ? apiFetchEnvelope<unknown> : apiFetch<unknown>;
      const first = await fetchJson(pageUrl(fetchPage, serverPaged ? pageSize : FULL_PAGE), { signal });
      if (!fetchAllPages) return first;
      const firstObj = asRecord(first);
      if (!firstObj) return first;
      const reportedTotal = envelopeTotal(first, FULL_PAGE, offsetParams);
      const availablePages = readNum(firstObj, "pages")
        ?? Math.max(1, Math.ceil((reportedTotal ?? 0) / FULL_PAGE));
      const pages = Math.min(availablePages, Math.ceil(FULL_SCAN_MAX_ROWS / FULL_PAGE));
      if (pages <= 1) return { ...firstObj, datapageScanTruncated: (reportedTotal ?? 0) > toRows(first, itemsKey).length };
      const rest: unknown[] = Array.from({ length: pages - 1 });
      let next = 0;
      const worker = async (): Promise<void> => {
        while (next < pages - 1) {
          const index = next;
          next += 1;
          rest[index] = await fetchJson(pageUrl(index + 2, FULL_PAGE), { signal });
        }
      };
      await Promise.all(Array.from({ length: Math.min(FULL_SCAN_CONCURRENCY, pages - 1) }, worker));
      const items = [first, ...rest].flatMap((payload) => toRows(payload, itemsKey)).slice(0, FULL_SCAN_MAX_ROWS);
      return { ...firstObj, [itemsKey]: items, datapageScanTruncated: availablePages > pages || (reportedTotal ?? 0) > items.length };
    },
    enabled: Boolean(resolvedEndpoint),
    retry: false,
    refetchInterval: fetchAllPages ? false : 15000,
    refetchOnWindowFocus: !fetchAllPages,
    placeholderData: keepPreviousData,
  });
  const allRows = useMemo(() => toRows(q.data, config.itemsKey), [q.data, config.itemsKey]);
  const scanTruncated = fetchAllPages && asRecord(q.data)?.datapageScanTruncated === true;

  const optionsFor = (f: PageFilter): FilterOptions => {
    if (f.options && f.options.length > 0) return { options: f.options, loading: false };
    if (f.optionsFrom) {
      const result = optionResults[optionFilters.indexOf(f)];
      return result ? { options: result.data ?? [], loading: result.isLoading } : { options: [], loading: true };
    }
    return { options: deriveOptions(allRows, f.name), loading: false };
  };

  const filteredRows = useMemo(() => {
    const active = filters.filter((f) => !f.server && filterHasValue(f, filterVals[f.name]));
    if (active.length === 0) return allRows;
    return allRows.filter((row) => active.every((f) => matchFilter(f, filterVals[f.name], row)));
  }, [allRows, filters, filterVals]);

  const { rows, total } = useMemo(() => {
    if (fetchAllPages) {
      return { rows: filteredRows.slice((page - 1) * pageSize, page * pageSize), total: filteredRows.length };
    }
    const envTotal = pagination ? envelopeTotal(q.data, pageSize, offsetParams) : null;
    return { rows: filteredRows, total: envTotal ?? filteredRows.length };
  }, [fetchAllPages, pagination, offsetParams, filteredRows, page, pageSize, q.data]);
  const pageCount = pagination ? Math.max(1, Math.ceil(total / pageSize)) : 1;

  useEffect(() => {
    if (!q.isSuccess || q.isFetching || q.isPlaceholderData || page <= pageCount) return;
    setPage(pageCount);
  }, [page, pageCount, q.dataUpdatedAt, q.isFetching, q.isPlaceholderData, q.isSuccess]);

  const columns = useMemo<PageColumn[]>(() => {
    if (config.columns.length) return config.columns;
    const first = rows[0];
    if (!first) return [];
    return Object.keys(first)
      .filter((key) => first[key] === null || typeof first[key] !== "object")
      .slice(0, 8)
      .map((key) => ({ field: key, label: key.replace(/_/g, " ") }));
  }, [config.columns, rows]);
  const numericFields = useMemo(() => {
    const out = new Set<string>();
    for (const column of columns) {
      if (column.numeric === true || column.kind === "cost") {
        out.add(column.field);
        continue;
      }
      let sawFiniteNumber = false;
      let allValuesNumeric = true;
      for (const row of allRows) {
        const value = row[column.field];
        if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) continue;
        if (typeof value === "number") {
          if (!Number.isFinite(value)) {
            allValuesNumeric = false;
            break;
          }
          sawFiniteNumber = true;
          continue;
        }
        if (typeof value === "string" && Number.isFinite(Number(value))) continue;
        allValuesNumeric = false;
        break;
      }
      if (allValuesNumeric && sawFiniteNumber) out.add(column.field);
    }
    return out;
  }, [allRows, columns]);

  return {
    endpoint: resolvedEndpoint,
    activeScope,
    scopeParents,
    setScope,
    isLoading: q.isLoading || (fetchAllPages && q.isPlaceholderData) || waitingForScope,
    isFetching: q.isFetching,
    isPlaceholderData: q.isPlaceholderData,
    isError: scopeQ.isError || q.isError,
    error: scopeQ.error ?? q.error,
    allRows,
    rows,
    total,
    columns,
    numericFields,
    page,
    pageSize,
    pageCount,
    setPage,
    setPageSize,
    filterVals,
    setFilter,
    toggleFilter,
    setRangeFilter,
    clearFilters,
    activeFilterCount,
    sort,
    cycleSort,
    sortScope,
    scanTruncated,
    optionsFor,
  };
}
