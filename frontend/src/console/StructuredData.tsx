import { memo, useId, useMemo, useState } from "react";
import type { JSX } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

import { asRecord } from "../api/parse";
import { formatTimestamp } from "./pages/badges";
import { CopyButton } from "./pages/PromptViewer";

const MAX_DEPTH = 8;
const MAX_ITEMS = 50;
const MAX_FIELDS = 100;
const MAX_TABLE_COLUMNS = 12;
const DETAIL_MAX_DEPTH = 4;
const DETAIL_MAX_TABLE_ROWS = 40;
const DETAIL_MAX_TABLE_COLUMNS = 8;
const CODE_LOOK_MAX = 4000;

const FIELD_ACRONYMS: Record<string, string> = {
  api: "API", cve: "CVE", cwe: "CWE", ghsa: "GHSA", http: "HTTP", https: "HTTPS",
  id: "ID", ip: "IP", json: "JSON", osv: "OSV", poe: "POE", tls: "TLS", url: "URL", uuid: "UUID",
};
const MACHINE_ONLY_FIELDS: Record<string, true> = { dedup_key: true, fingerprint: true, idempotency_key: true, raw_fingerprint: true };
const PUBLIC_IDENTIFIER_KEY = /(?:^|_)(?:advisory|cve|cwe|ghsa|osv)(?:_|$)/;
const UUID_VALUE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const LONG_HASH_VALUE = /^(?:(?:md5|sha1|sha256|sha512):)?[0-9a-f]{32,}$/i;

export function structuredFieldLabel(key: string): string {
  const source = key.trim().replace(/^observation\s*:\s*/i, "");
  const words = source
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/[_.:\-/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!words) return "Not recorded";
  const label = words.split(" ").map((word) => FIELD_ACRONYMS[word.toLowerCase()] ?? word).join(" ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function isInternalStructuredField(key: string, value: unknown): boolean {
  const normalized = key.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (PUBLIC_IDENTIFIER_KEY.test(normalized)) return false;
  if (MACHINE_ONLY_FIELDS[normalized]) return true;
  const identifier = normalized === "id" || normalized === "uuid"
    || normalized.endsWith("_id") || normalized.endsWith("_uuid") || normalized.endsWith("_guid");
  return identifier && typeof value === "string"
    && (UUID_VALUE.test(value.trim()) || LONG_HASH_VALUE.test(value.trim()));
}

export function structuredEntries(record: Record<string, unknown>): [string, unknown][] {
  return Object.entries(record).filter(([key, value]) => !isInternalStructuredField(key, value));
}

function MissingValue({ children = "Not provided" }: { children?: string }): JSX.Element {
  return <span className="text-muted-foreground" title="No value">{children}</span>;
}

function LongText({ value, detail }: { value: string; detail: boolean }): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const textId = useId();
  const capped = value.length > CODE_LOOK_MAX;
  const shown = capped && !expanded ? `${value.slice(0, CODE_LOOK_MAX)}…` : value;
  return (
    <div className="min-w-0">
      <div
        id={textId}
        className={cn(
          "whitespace-pre-wrap break-words text-[13px] leading-relaxed text-foreground",
          detail && "max-h-80 overflow-auto rounded-md border border-border bg-muted/30 p-2 font-mono tabular-nums",
        )}
      >
        {shown}
      </div>
      {capped ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          aria-controls={textId}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Show less" : "Show full text"}
        </Button>
      ) : null}
    </div>
  );
}

function Scalar({ value, detail }: { value: unknown; detail: boolean }): JSX.Element {
  if (value === null || value === undefined) return <MissingValue />;
  if (value === "") return <MissingValue>Empty text</MissingValue>;
  if (typeof value === "boolean") {
    if (!detail) return <span>{value ? "Yes" : "No"}</span>;
    return (
      <Badge
        variant="outline"
        className={cn(
          "font-mono uppercase",
          value
            ? "border-[var(--status-ok)] text-[var(--status-ok)]"
            : "border-border text-muted-foreground",
        )}
      >
        {value ? "yes" : "no"}
      </Badge>
    );
  }
  if (typeof value === "string") {
    if (/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(value.trim())) {
      return <time dateTime={value}>{formatTimestamp(value)}</time>;
    }
    if (value.length > CODE_LOOK_MAX || /[\r\n]/.test(value)) return <LongText value={value} detail={detail} />;
    return <span className="whitespace-pre-wrap">{value}</span>;
  }
  if (typeof value === "number" || typeof value === "bigint") {
    if (detail && typeof value === "number" && !Number.isFinite(value)) return <MissingValue />;
    return <span className="block text-right font-mono tabular-nums">{String(value)}</span>;
  }
  return <span>{String(value)}</span>;
}

export function structuredSummary(value: unknown): string {
  const record = asRecord(value);
  if (record) {
    for (const key of ["title", "name", "summary", "message", "kind", "action"]) {
      const candidate = record[key];
      if (typeof candidate === "string" && candidate.trim()) {
        const head = candidate.trimStart();
        if (head.startsWith("{") || head.startsWith("[")) return "Structured content";
        return /^observation\s*:/i.test(candidate) ? structuredFieldLabel(candidate) : candidate;
      }
    }
    return `${structuredEntries(record).length} fields`;
  }
  if (Array.isArray(value)) return `${value.length} items`;
  return typeof value === "string" ? value : String(value ?? "None");
}

function unionKeys(rows: Record<string, unknown>[]): string[] {
  const seen = new Set<string>();
  const order: string[] = [];
  for (const row of rows) {
    for (const [key] of structuredEntries(row)) {
      if (seen.has(key)) continue;
      seen.add(key);
      order.push(key);
    }
  }
  return order;
}

function formatRaw(value: unknown): string {
  const ancestors: object[] = [];
  try {
    const text = JSON.stringify(
      value,
      function (this: unknown, _key, nested: unknown) {
        if (typeof nested === "bigint") return nested.toString();
        if (typeof nested !== "object" || nested === null) return nested;
        while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) ancestors.pop();
        if (ancestors.includes(nested)) return "[Circular]";
        ancestors.push(nested);
        return nested;
      },
      2,
    );
    return text ?? String(value);
  } catch {
    return "Unable to serialize this value.";
  }
}

function RawJsonDisclosure({ value }: { value: unknown }): JSX.Element {
  const [raw, setRaw] = useState<string | null>(null);
  return (
    <details
      className="mt-2 min-w-0"
      onToggle={(event) => {
        setRaw(event.currentTarget.open ? formatRaw(value) : null);
      }}
    >
      <summary className="cursor-pointer text-sm text-muted-foreground">Raw JSON</summary>
      {raw !== null ? (
        <div className="mt-1 min-w-0">
          <div className="mb-1 flex justify-end"><CopyButton text={raw} label="Copy JSON" /></div>
          <pre className="m-0 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/30 p-2 font-mono text-[13px] leading-relaxed text-foreground"><code>{raw}</code></pre>
        </div>
      ) : null}
    </details>
  );
}

function CollectionToggle({ id, visibleCount, count, step, noun, onChange }: {
  id: string;
  visibleCount: number;
  count: number;
  step: number;
  noun: string;
  onChange: (next: number) => void;
}): JSX.Element {
  const expanded = visibleCount >= count;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-expanded={expanded}
      aria-controls={id}
      onClick={() => onChange(expanded ? Math.min(step, count) : Math.min(count, visibleCount + step))}
    >
      {expanded ? `Show fewer ${noun}` : `Show next ${Math.min(step, count - visibleCount)} ${noun} (${count - visibleCount} remaining)`}
    </Button>
  );
}

function PrimitiveBadges({ values, label }: { values: unknown[]; label: string }): JSX.Element {
  const [visibleCount, setVisibleCount] = useState(MAX_ITEMS);
  const listId = useId();
  const shown = values.slice(0, visibleCount);
  return (
    <div className="min-w-0">
      <span id={listId} className="inline-flex max-w-full flex-wrap gap-1" aria-label={label}>
        {shown.map((item, index) => (
          <Badge key={index} variant="outline" className="h-auto whitespace-normal break-words bg-muted/30 font-normal">
            {item === null || item === undefined
              ? "Not provided"
              : item === ""
                ? "Empty text"
                : String(item)}
          </Badge>
        ))}
      </span>
      {values.length > MAX_ITEMS ? (
        <CollectionToggle id={listId} visibleCount={visibleCount} count={values.length} step={MAX_ITEMS} noun="items" onChange={setVisibleCount} />
      ) : null}
    </div>
  );
}

function StructuredList({ values, label, depth, detail }: {
  values: unknown[];
  label: string;
  depth: number;
  detail: boolean;
}): JSX.Element {
  const [visibleCount, setVisibleCount] = useState(MAX_ITEMS);
  const listId = useId();
  const shown = values.slice(0, visibleCount);
  const listDepth = detail ? depth + 1 : depth;
  return (
    <div className="min-w-0">
      <ol id={listId} aria-label={detail ? "Structured list" : label} className="m-0 flex flex-col gap-1.5 pl-5">
        {shown.map((item, index) => (
          <li key={index}>
            <StructuredData
              value={item}
              label={detail ? `Structured list item ${index + 1}` : `${label} item ${index + 1}`}
              depth={listDepth + 1}
              detail={false}
            />
          </li>
        ))}
      </ol>
      {values.length > MAX_ITEMS ? (
        <CollectionToggle id={listId} visibleCount={visibleCount} count={values.length} step={MAX_ITEMS} noun="items" onChange={setVisibleCount} />
      ) : null}
    </div>
  );
}

function RecordTable({ rows, nonObjectItems, label, depth, detail }: {
  rows: (Record<string, unknown> | null)[];
  nonObjectItems: number;
  label: string;
  depth: number;
  detail: boolean;
}): JSX.Element {
  const [visibleRowCount, setVisibleRowCount] = useState(detail ? DETAIL_MAX_TABLE_ROWS : MAX_ITEMS);
  const [visibleColumnCount, setVisibleColumnCount] = useState(detail ? DETAIL_MAX_TABLE_COLUMNS : MAX_TABLE_COLUMNS);
  const tableId = useId();
  const visibleRecords = useMemo(() => rows.map((item) => Object.fromEntries(structuredEntries(item ?? {}))), [rows]);
  const availableColumns = useMemo(() => unionKeys(visibleRecords), [visibleRecords]);
  const maxColumns = detail ? DETAIL_MAX_TABLE_COLUMNS : MAX_TABLE_COLUMNS;
  const maxRows = detail ? DETAIL_MAX_TABLE_ROWS : MAX_ITEMS;
  const columns = availableColumns.slice(0, visibleColumnCount);
  const shown = visibleRecords.slice(0, visibleRowCount);
  const tableLabel = detail ? "Structured records" : label;
  if (columns.length === 0) return <MissingValue>No fields</MissingValue>;

  const numericColumns = new Set(columns.filter((key) => visibleRecords.some((item) => {
    const cell = item[key];
    return typeof cell === "number" || typeof cell === "bigint";
  })));
  const table = (
    <Table id={tableId} aria-label={tableLabel} className="bg-card text-[13px] text-card-foreground">
      {visibleRecords.length > maxRows ? <TableCaption>Showing {shown.length} of {visibleRecords.length} rows</TableCaption> : null}
      <TableHeader>
        <TableRow>
          {columns.map((key) => (
            <TableHead
              key={key}
              scope="col"
              className={cn(
                "h-8 whitespace-normal break-words text-xs text-muted-foreground",
                numericColumns.has(key) && "text-right font-mono tabular-nums",
              )}
            >
              {structuredFieldLabel(key)}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {shown.map((item, index) => (
          <TableRow key={index}>
            {columns.map((key) => (
              <TableCell
                key={key}
                className={cn(
                  "max-w-70 align-top whitespace-normal break-words",
                  numericColumns.has(key) && "text-right font-mono whitespace-nowrap tabular-nums",
                )}
              >
                <StructuredData
                  value={item[key]}
                  label={detail ? "Structured value" : `${label} ${structuredFieldLabel(key).toLocaleLowerCase()}`}
                  depth={depth + 1}
                  detail={detail}
                />
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
  const omittedRows = visibleRecords.length - shown.length;
  const omittedColumns = availableColumns.length - columns.length;
  const notices = detail ? [
    `Showing ${shown.length} of ${rows.length} object rows and ${columns.length} of ${availableColumns.length} columns.`,
    omittedRows > 0 ? `${omittedRows} object row${omittedRows === 1 ? "" : "s"} omitted by the row limit.` : "",
    omittedColumns > 0 ? `${omittedColumns} column${omittedColumns === 1 ? "" : "s"} omitted by the column limit.` : "",
    nonObjectItems > 0 ? `${nonObjectItems} non-object item${nonObjectItems === 1 ? "" : "s"} omitted from the table.` : "",
  ].filter(Boolean).join(" ") : "";
  const controls = visibleRecords.length > maxRows || availableColumns.length > maxColumns ? (
    <div className="flex flex-wrap gap-1">
      {visibleRecords.length > maxRows ? (
        <CollectionToggle id={tableId} visibleCount={visibleRowCount} count={visibleRecords.length} step={maxRows} noun="rows" onChange={setVisibleRowCount} />
      ) : null}
      {availableColumns.length > maxColumns ? (
        <CollectionToggle id={tableId} visibleCount={visibleColumnCount} count={availableColumns.length} step={maxColumns} noun="fields" onChange={setVisibleColumnCount} />
      ) : null}
    </div>
  ) : null;

  if (!detail) {
    return (
      <div className="max-w-full min-w-0">
        <div className="overflow-auto rounded-md border border-border bg-card">{table}</div>
        {controls}
      </div>
    );
  }
  return (
    <div className="min-w-0">
      <div
        role="region"
        aria-label={tableLabel}
        tabIndex={0}
        className="max-w-full min-w-0 overflow-x-auto rounded-md border border-border bg-card"
      >
        <p className="m-0 border-b border-border px-3 py-2 text-xs leading-relaxed text-muted-foreground">{notices}</p>
        {table}
      </div>
      {controls}
    </div>
  );
}

function StructuredFields({ record, label, depth, detail }: {
  record: Record<string, unknown>;
  label: string;
  depth: number;
  detail: boolean;
}): JSX.Element {
  const [visibleCount, setVisibleCount] = useState(MAX_FIELDS);
  const fieldsId = useId();
  const allEntries = structuredEntries(record);
  const entries = allEntries.slice(0, visibleCount);
  if (allEntries.length === 0) return <MissingValue>No fields</MissingValue>;
  return (
    <div className="min-w-0">
      <dl
        id={fieldsId}
        aria-label={label}
        className={cn(
          "m-0 grid min-w-0 content-start gap-x-3 gap-y-1 font-sans text-[13px] leading-snug",
          detail
            ? "grid-cols-[minmax(120px,150px)_minmax(0,1fr)]"
            : "grid-cols-[minmax(110px,max-content)_minmax(0,1fr)]",
        )}
      >
        {entries.map(([key, item]) => {
          const nested = asRecord(item) !== null || Array.isArray(item);
          return (
            <div key={key} className="contents">
              <dt className={cn("break-words text-muted-foreground", detail && "text-xs tracking-wide")}>{structuredFieldLabel(key)}</dt>
              <dd
                className={cn(
                  "m-0 min-w-0 break-words text-foreground",
                  nested && "border-l border-border pl-2",
                  nested && detail && "rounded-r-md bg-muted/30 py-1.5 pr-2",
                )}
              >
                <StructuredData
                  value={item}
                  label={`${label} ${structuredFieldLabel(key).toLocaleLowerCase()}`}
                  depth={depth + 1}
                  detail={detail}
                />
              </dd>
            </div>
          );
        })}
      </dl>
      {allEntries.length > MAX_FIELDS ? (
        <CollectionToggle id={fieldsId} visibleCount={visibleCount} count={allEntries.length} step={MAX_FIELDS} noun="fields" onChange={setVisibleCount} />
      ) : null}
    </div>
  );
}

interface StructuredDataProps {
  value: unknown;
  label?: string;
  depth?: number;
  /** Detail panels retain their denser chips, row/column notices, and depth cap. */
  detail?: boolean;
}

const PARSED_JSON_CACHE = new Map<string, Record<string, unknown> | unknown[]>();
const PARSED_JSON_CACHE_LIMIT = 256;

function parseStructuredJson(value: string): unknown {
  const cached = PARSED_JSON_CACHE.get(value);
  if (cached) {
    // Refresh insertion order so a busy live feed does not evict visible rows.
    PARSED_JSON_CACHE.delete(value);
    PARSED_JSON_CACHE.set(value, cached);
    return cached;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (asRecord(parsed) !== null || Array.isArray(parsed)) {
      if (PARSED_JSON_CACHE.size >= PARSED_JSON_CACHE_LIMIT) {
        const oldest = PARSED_JSON_CACHE.keys().next().value;
        if (typeof oldest === "string") PARSED_JSON_CACHE.delete(oldest);
      }
      PARSED_JSON_CACHE.set(value, parsed as Record<string, unknown> | unknown[]);
      return parsed;
    }
  } catch {
    // Malformed JSON-like evidence remains readable source text.
  }
  return value;
}

function StructuredDataView({
  value,
  label = "Structured data",
  depth = 0,
  detail = false,
}: StructuredDataProps): JSX.Element {
  const maxDepth = detail ? DETAIL_MAX_DEPTH : MAX_DEPTH;
  let renderedValue = value;
  let jsonContainer = false;
  if (typeof value === "string") {
    const head = value.trimStart();
    if (head.startsWith("{") || head.startsWith("[")) {
      jsonContainer = true;
      renderedValue = parseStructuredJson(value);
    }
  }

  const record = asRecord(renderedValue);
  if (!record && !Array.isArray(renderedValue)) {
    if (depth >= maxDepth && jsonContainer) return <MissingValue>Structured text</MissingValue>;
    return <Scalar value={renderedValue} detail={detail} />;
  }
  if (depth >= maxDepth) {
    return (
      <span className="text-muted-foreground" title={detail ? "Additional detail is available" : undefined}>
        {structuredSummary(renderedValue)}
      </span>
    );
  }

  if (Array.isArray(renderedValue)) {
    if (renderedValue.length === 0) return <MissingValue>No items</MissingValue>;

    if (detail && renderedValue.every((item) => item === null || typeof item !== "object")) {
      return <PrimitiveBadges values={renderedValue} label={label} />;
    }

    const sourceRows = renderedValue;
    const sourceRecords = sourceRows.map(asRecord);
    const objectRows = detail
      ? sourceRecords.filter((item): item is Record<string, unknown> => item !== null)
      : sourceRecords;
    const nonObjectItems = detail ? renderedValue.length - objectRows.length : 0;
    if (objectRows.length > 0 && (detail || objectRows.length === sourceRows.length)) {
      return <RecordTable rows={objectRows} nonObjectItems={nonObjectItems} label={label} depth={depth} detail={detail} />;
    }

    if (detail && objectRows.length > 0) return <MissingValue>No fields</MissingValue>;
    return <StructuredList values={renderedValue} label={label} depth={depth} detail={detail} />;
  }

  return <StructuredFields record={record ?? {}} label={label} depth={depth} detail={detail} />;
}

export const StructuredData = memo(function StructuredData({
  value,
  label = "Structured data",
  depth = 0,
  detail = false,
}: StructuredDataProps): JSX.Element {
  const view = <StructuredDataView value={value} label={label} depth={depth} detail={detail} />;
  if (depth !== 0 || (!Array.isArray(value) && asRecord(value) === null)) return view;
  return (
    <div className="min-w-0">
      {view}
      <RawJsonDisclosure value={value} />
    </div>
  );
});

