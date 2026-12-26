/** List-side state for DataPage: parent scope, filters (client and server),
 * pagination, and the fetched rows. */

import { useEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

import { useQueries, useQuery } from "@tanstack/react-query";

import { apiFetch, apiFetchEnvelope } from "../../../api/client";
import { fetchFieldOptions } from "../../../api/mutations";
import type { FieldOption } from "../../../api/mutations";
import { asRecord, readArray, readNum } from "../../../api/parse";
import {
  asList,
  asRange,
  deriveOptions,
  envelopeTotal,
  filterHasValue,
  matchFilter,
  rowIdentifier,
  serverFilterQuery,
  toRows,
} from "./rows";
import type { DataRow, FilterValue, PageColumn, PageFilter, PageListConfig, SortState } from "./types";

export const PAGE_SIZE = 25;
export const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
/** Backend maximum page size, used when fetching every page. */
const FULL_PAGE = 250;

export interface FilterOptions {
  options: FieldOption[];
  loading: boolean;
}

export interface DataRows {
  /** Resolved list endpoint (scope applied); empty while the scope loads. */
  endpoint: string;
  /** Selected parent scope id ("" when the config has no scope). */
  activeScope: string;
  scopeParents: DataRow[];
  setScope: (id: string) => void;
  isLoading: boolean;
  isFetching: boolean;
  isError: boolean;
  error: Error | null;
  dataUpdatedAt: number;
  refetch: () => Promise<unknown>;
  /** Every fetched row, before client-side filters. */
  allRows: DataRow[];
  /** The rows to render (filtered, and sliced when paging client-side). */
  rows: DataRow[];
  total: number;
  columns: PageColumn[];
  numericFields: Set<string>;
  page: number;
  pageCount: number;
  pageSize: number;
  setPageSize: (size: number) => void;
  setPage: Dispatch<SetStateAction<number>>;
  sort: SortState;
  toggleSort: (field: string) => void;
  orderNeedsRefresh: boolean;
  reapplySort: () => void;
  filterVals: Record<string, FilterValue>;
  clearFilters: () => void;
  setFilter: (name: string, value: string) => void;
  toggleFilter: (name: string, value: string) => void;
  setRangeFilter: (name: string, key: "lo" | "hi", value: string) => void;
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

function readPageSize(configKey: string): number {
  try {
    const stored = Number(window.localStorage.getItem(`aila:datapage:${configKey}:page-size`));
    return (PAGE_SIZE_OPTIONS as readonly number[]).includes(stored) ? stored : PAGE_SIZE;
  } catch {
    return PAGE_SIZE;
  }
}

function initialSort(config: PageListConfig, columns: PageColumn[]): SortState {
  const configured = config.defaultSort;
  if (configured && columns.some((column) => column.field === configured.field)) return configured;
  const timestamp = columns.find((column) => column.kind === "time");
  return { field: (timestamp ?? columns[0])?.field ?? "", direction: timestamp ? "descending" : "ascending" };
}

function emptySortValue(value: unknown): boolean {
  return value === null || value === undefined || value === "" || (typeof value === "number" && Number.isNaN(value));
}

function compareValues(a: unknown, b: unknown, column: PageColumn | undefined): number {
  if (column?.kind === "time") {
    const aTime = Date.parse(String(a));
    const bTime = Date.parse(String(b));
    if (Number.isFinite(aTime) && Number.isFinite(bTime)) return aTime - bTime;
  }
  if (column?.numeric || column?.kind === "cost" || (typeof a === "number" && typeof b === "number")) {
    const aNumber = Number(a);
    const bNumber = Number(b);
    if (Number.isFinite(aNumber) && Number.isFinite(bNumber)) return aNumber - bNumber;
  }
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

function sortedRows(rows: DataRow[], columns: PageColumn[], sort: SortState, idField: string): DataRow[] {
  const column = columns.find((candidate) => candidate.field === sort.field);
  if (!column) return [...rows];
  const sign = sort.direction === "descending" ? -1 : 1;
  return rows
    .map((row, index) => ({ row, index, value: column.sortValue ? column.sortValue(row) : row[column.field] }))
    .sort((a, b) => {
      const aEmpty = emptySortValue(a.value);
      const bEmpty = emptySortValue(b.value);
      if (aEmpty || bEmpty) {
        if (aEmpty && bEmpty) {
          const tie = rowIdentifier(a.row, idField).localeCompare(rowIdentifier(b.row, idField), undefined, { numeric: true });
          return tie || a.index - b.index;
        }
        return aEmpty ? 1 : -1;
      }
      const compared = compareValues(a.value, b.value, column);
      if (compared !== 0) return compared * sign;
      const tie = rowIdentifier(a.row, idField).localeCompare(rowIdentifier(b.row, idField), undefined, { numeric: true });
      return tie || a.index - b.index;
    })
    .map(({ row }) => row);
}

interface OrderCache {
  key: string;
  ids: string[];
}

/** Polls update cell content in place. Existing row positions only change when
 * the operator changes sort/filter/page or explicitly reapplies the sort. */
function useStableRowOrder(
  rows: DataRow[],
  columns: PageColumn[],
  sort: SortState,
  idField: string,
  resetKey: string,
): { rows: DataRow[]; orderNeedsRefresh: boolean; reapplySort: () => void } {
  const [revision, setRevision] = useState(0);
  const cache = useRef<OrderCache | null>(null);
  const result = useMemo(() => {
    const expectedRows = sortedRows(rows, columns, sort, idField);
    const expectedIds = expectedRows.map((row, index) => rowIdentifier(row, idField) || `__row_${index}`);
    const key = `${resetKey}|${sort.field}|${sort.direction}|${revision}`;
    if (!cache.current || cache.current.key !== key || (cache.current.ids.length === 0 && expectedIds.length > 0)) {
      cache.current = { key, ids: expectedIds };
      return { rows: expectedRows, orderNeedsRefresh: false };
    }

    const byId = new Map(rows.map((row, index) => [rowIdentifier(row, idField) || `__row_${index}`, row]));
    const used = new Set<string>();
    const stable: DataRow[] = [];
    for (const id of cache.current.ids) {
      const row = byId.get(id);
      if (row) {
        stable.push(row);
        used.add(id);
      }
    }
    for (const [id, row] of byId) {
      if (!used.has(id)) stable.push(row);
    }
    const actualIds = stable.map((row, index) => rowIdentifier(row, idField) || `__row_${index}`);
    const orderNeedsRefresh = actualIds.length !== expectedIds.length || actualIds.some((id, index) => id !== expectedIds[index]);
    return { rows: stable, orderNeedsRefresh };
  }, [rows, columns, sort, idField, resetKey, revision]);

  return { ...result, reapplySort: () => setRevision((current) => current + 1) };
}

export function useDataRows(config: PageListConfig, configKey: string): DataRows {
  const filters = config.filters ?? [];
  // Some list endpoints require a parent scope (e.g. /malware/families needs
  // ?workspace_id=). Resolve the first available parent id, then scope the URL.
  const scopeFrom = config.scopeFrom;
  const scopeQ = useQuery({
    queryKey: ["datapage-scope", scopeFrom?.endpoint ?? ""],
    queryFn: () => apiFetch<unknown>(scopeFrom?.endpoint ?? ""),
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

  // fetchAllPages pages through every page and merges the items arrays so
  // client-side filters + pagination see the full dataset. Server pagination
  // sends page/page_size (or offset/limit) and reads the envelope total.
  const fetchAllPages = Boolean(config.fetchAllPages);
  const pagination = Boolean(config.pagination);
  const offsetParams = config.paginationParams === "offset";
  const serverPaged = pagination && !fetchAllPages;
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSizeState] = useState<number>(() => readPageSize(configKey));
  const [sort, setSort] = useState<SortState>(() => initialSort(config, config.columns));
  const idField = config.idField ?? "id";

  useEffect(() => {
    setPageSizeState(readPageSize(configKey));
    setSort(initialSort(config, config.columns));
    setPage(1);
  }, [configKey, config]);

  useEffect(() => {
    try {
      window.localStorage.setItem(`aila:datapage:${configKey}:page-size`, String(pageSize));
    } catch {
      // Storage may be unavailable in private or embedded contexts.
    }
  }, [configKey, pageSize]);

  const updatePageSize = (size: number): void => {
    if (!(PAGE_SIZE_OPTIONS as readonly number[]).includes(size)) return;
    setPageSizeState(size);
    setPage(1);
  };

  const changeScope = (id: string): void => {
    setScopeSel(id);
    setPage(1);
  };

  // One active value per configured filter. Any change resets to page 1.
  const [filterVals, setFilterVals] = useState<Record<string, FilterValue>>(() => initialFilters(filters));
  useEffect(() => {
    setFilterVals(initialFilters(config.filters ?? []));
    setPage(1);
  }, [configKey, config.filters]);
  const clearFilters = (): void => {
    setFilterVals({});
    setPage(1);
  };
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
  const pageUrl = (endpoint: string, n: number, size: number): string => {
    const sep = endpoint.includes("?") ? "&" : "?";
    return offsetParams
      ? `${endpoint}${sep}offset=${(n - 1) * size}&limit=${size}`
      : `${endpoint}${sep}page=${n}&page_size=${size}`;
  };
  // Server-side filters go to the endpoint as query params so the backend
  // narrows the full dataset. Inputs are debounced ~250ms so a text search
  // issues one request per pause, not one per keystroke.
  const [debouncedVals, setDebouncedVals] = useState<Record<string, FilterValue>>({});
  useEffect(() => {
    const t = setTimeout(() => setDebouncedVals(filterVals), 250);
    return () => clearTimeout(t);
  }, [filterVals]);
  const serverQS = useMemo(() => serverFilterQuery(config.filters ?? [], debouncedVals), [config.filters, debouncedVals]);
  const endpoint =
    serverQS && scopedEndpoint ? `${scopedEndpoint}${scopedEndpoint.includes("?") ? "&" : "?"}${serverQS}` : scopedEndpoint;

  // Filters that source options from a live endpoint. `useQueries` takes the
  // variable-length list in one hook call, so it stays rule-of-hooks safe.
  const optionFilters = useMemo(() => (config.filters ?? []).filter((f) => f.optionsFrom), [config.filters]);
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
    queryKey: ["datapage", endpoint, fetchPage, pageSize],
    queryFn: async () => {
      const firstUrl = pageUrl(endpoint, fetchPage, serverPaged ? pageSize : FULL_PAGE);
      // Offset-paginated endpoints report the true total in a sibling `meta`
      // object; apiFetch unwraps to `data` and drops it, so read the full
      // envelope there and let toRows find rows under `data`.
      const first = await (serverPaged && offsetParams ? apiFetchEnvelope<unknown>(firstUrl) : apiFetch<unknown>(firstUrl));
      const firstObj = fetchAllPages ? asRecord(first) : null;
      const pages = firstObj ? readNum(firstObj, "pages") ?? 1 : 1;
      if (!firstObj || pages <= 1) return first;
      const rest = await Promise.all(
        Array.from({ length: pages - 1 }, (_, i) => apiFetch<unknown>(pageUrl(endpoint, i + 2, FULL_PAGE))),
      );
      const restObjs = rest.map((p) => asRecord(p) ?? {});
      const items = [firstObj, ...restObjs].flatMap((p) => readArray(p, itemsKey) ?? []);
      return { ...firstObj, ...restObjs.at(-1), [itemsKey]: items };
    },
    enabled: Boolean(endpoint),
    retry: false,
    refetchInterval: 15000,
  });
  const allRows = useMemo(() => toRows(q.data, config.itemsKey), [q.data, config.itemsKey]);

  // Options: static `options` win, then a live `optionsFrom` list, else the
  // distinct row values of the field (an honest zero-config enum filter).
  const optionsFor = (f: PageFilter): FilterOptions => {
    if (f.options && f.options.length > 0) return { options: f.options, loading: false };
    if (f.optionsFrom) {
      const r = optionResults[optionFilters.indexOf(f)];
      return r ? { options: r.data ?? [], loading: r.isLoading } : { options: [], loading: true };
    }
    return { options: deriveOptions(allRows, f.name), loading: false };
  };

  // A config with no explicit columns derives up to 8 scalar columns from the
  // first fetched row so the table still renders something real.
  const columns = useMemo<PageColumn[]>(() => {
    if (config.columns.length) return config.columns;
    const first = allRows[0];
    if (!first) return [];
    return Object.keys(first)
      .filter((key) => first[key] === null || typeof first[key] !== "object")
      .slice(0, 8)
      .map((field) => ({ field, label: field.replace(/_/g, " ") }));
  }, [config.columns, allRows]);

  const numericFields = useMemo(() => {
    const out = new Set<string>();
    for (const column of columns) {
      if (
        column.numeric === true ||
        column.kind === "cost" ||
        allRows.some((row) => {
          const value = row[column.field];
          return typeof value === "number" && Number.isFinite(value);
        })
      ) {
        out.add(column.field);
      }
    }
    return out;
  }, [columns, allRows]);

  const activeSort = columns.some((column) => column.field === sort.field) ? sort : initialSort(config, columns);
  const toggleSort = (field: string): void => {
    setSort({
      field,
      direction: activeSort.field === field && activeSort.direction === "ascending" ? "descending" : "ascending",
    });
  };

  const filteredRows = useMemo(() => {
    const active = (config.filters ?? []).filter((filter) => !filter.server && filterHasValue(filter, filterVals[filter.name]));
    if (active.length === 0) return allRows;
    return allRows.filter((row) => active.every((filter) => matchFilter(filter, filterVals[filter.name], row)));
  }, [allRows, config.filters, filterVals]);

  const orderResetKey = `${endpoint}|${fetchPage}|${pageSize}|${JSON.stringify(filterVals)}`;
  const ordered = useStableRowOrder(filteredRows, columns, activeSort, idField, orderResetKey);

  // fetchAllPages slices the client-side filtered and stably sorted set; server
  // pagination takes `total` from the envelope (or the fetched rows if absent).
  const { rows, total } = useMemo(() => {
    if (fetchAllPages) {
      return { rows: ordered.rows.slice((page - 1) * pageSize, page * pageSize), total: ordered.rows.length };
    }
    const envTotal = pagination ? envelopeTotal(q.data, pageSize, offsetParams) : null;
    return { rows: ordered.rows, total: envTotal ?? ordered.rows.length };
  }, [fetchAllPages, pagination, offsetParams, ordered.rows, page, pageSize, q.data]);
  const pageCount = pagination ? Math.max(1, Math.ceil(total / pageSize)) : 1;

  useEffect(() => {
    setPage((current) => Math.min(current, pageCount));
  }, [pageCount]);

  return {
    endpoint,
    activeScope,
    scopeParents,
    setScope: changeScope,
    isLoading: q.isLoading || waitingForScope,
    isFetching: q.isFetching || scopeQ.isFetching,
    isError: q.isError || scopeQ.isError,
    error: q.error ?? scopeQ.error,
    dataUpdatedAt: q.dataUpdatedAt,
    refetch: async () => {
      await Promise.all([scopeFrom ? scopeQ.refetch() : Promise.resolve(), q.refetch()]);
    },
    allRows,
    rows,
    total,
    columns,
    numericFields,
    page,
    pageCount,
    pageSize,
    setPageSize: updatePageSize,
    setPage,
    sort: activeSort,
    toggleSort,
    orderNeedsRefresh: ordered.orderNeedsRefresh,
    reapplySort: ordered.reapplySort,
    filterVals,
    clearFilters,
    setFilter,
    toggleFilter,
    setRangeFilter,
    optionsFor,
  };
}
